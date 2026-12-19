// Renders countdown icons ("24 HOURS", "45 MINS", "NOW!") on top of your own base image.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const db = require('./db');
const { DATA_DIR } = db;

// One base image per game.
const baseFile = () => db.baseFileFor(db.current()?.id || 'default');
const SIZE = 512;
// Your own hourglass (icons/WaitingIcon.png) drawn above the label. Missing file = no hourglass.
const WAIT_FILE = path.join(__dirname, '..', 'icons', 'WaitingIcon.png');
const WAIT_BOX = { top: 62, width: 190, height: 240 };
// Without a title the hourglass moves down and the time label up, so the gap between them stays even.
const NO_TITLE_SHIFT = { hourglass: 30, label: 16 };
let waitCache = null; // { mtime, layers }
async function waitingLayers(dy = 0) {
  let st;
  try { st = fs.statSync(WAIT_FILE); } catch { return []; }
  if (waitCache && waitCache.mtime === st.mtimeMs) return waitCache.layers.map((l) => ({ ...l, top: l.top + dy }));
  // trim the transparent border, fit into the box, then add a soft dark shadow so it reads on bright icons
  const img = await sharp(WAIT_FILE).trim().resize(WAIT_BOX.width, WAIT_BOX.height, { fit: 'inside' }).png().toBuffer();
  const { width, height } = await sharp(img).metadata();
  const left = Math.round((SIZE - width) / 2), top = WAIT_BOX.top + Math.round((WAIT_BOX.height - height) / 2);
  const pad = 16;
  const shadow = await sharp(img).extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .linear([0, 0, 0, 0.75], [0, 0, 0, 0]).blur(7).png().toBuffer();
  const layers = [{ input: shadow, left: left - pad, top: top - pad + 4 }, { input: img, left, top }];
  waitCache = { mtime: st.mtimeMs, layers };
  return layers.map((l) => ({ ...l, top: l.top + dy }));
}

function labelFor(minutesLeft) {
  if (minutesLeft <= 0) return 'NOW!';
  if (minutesLeft % 1440 === 0) return minutesLeft === 1440 ? '24 HOURS' : `${minutesLeft / 1440} DAYS`;
  if (minutesLeft >= 60 && minutesLeft % 60 === 0) return minutesLeft === 60 ? '1 HOUR' : `${minutesLeft / 60} HOURS`;
  return `${minutesLeft} MINS`;
}

// Text style of the countdown icon (colour + outline of the title and of the time label).
const DEFAULT_STYLE = {
  title: { enabled: true, color: '#ffd84a', stroke: true, strokeColor: '#000000', strokeWidth: 6 },
  label: { color: '#ffffff', stroke: true, strokeColor: '#000000', strokeWidth: 12 },
};
const MAX_STROKE = { title: 20, label: 30 };
const HEX = /^#[0-9a-f]{6}$/i;
function normalizeStyle(input) {
  const out = {};
  for (const part of ['title', 'label']) {
    const d = DEFAULT_STYLE[part], x = (input && typeof input === 'object' && input[part]) || {};
    const w = Math.round(Number(x.strokeWidth));
    out[part] = {
      ...(part === 'title' ? { enabled: typeof x.enabled === 'boolean' ? x.enabled : true } : {}),
      color: HEX.test(x.color) ? x.color.toLowerCase() : d.color,
      stroke: typeof x.stroke === 'boolean' ? x.stroke : d.stroke,
      strokeColor: HEX.test(x.strokeColor) ? x.strokeColor.toLowerCase() : d.strokeColor,
      strokeWidth: Number.isFinite(w) ? Math.min(MAX_STROKE[part], Math.max(1, w)) : d.strokeWidth,
    };
  }
  return out;
}
const strokeAttrs = (p) => (p.stroke ? `stroke="${p.strokeColor}" stroke-width="${p.strokeWidth}" stroke-linejoin="round" paint-order="stroke"` : '');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

// overlaySvg(null)          -> only the dark gradient at the bottom
// overlaySvg(label, title)  -> only the texts (drawn above the hourglass)
const showTitle = (title, style) => !!String(title || '').trim() && style.title.enabled !== false;
// Texts never touch the icon's edges: they shrink until they (outline included) fit inside the margin.
const TEXT_MARGIN = 40;                       // px free space left and right
const MAX_TEXT_W = SIZE - 2 * TEXT_MARGIN;
const labelBaseSize = (label) => (label.length <= 5 ? 110 : label.length <= 8 ? 88 : 70);
const FONT = 'Arial Black, Arial, Helvetica, sans-serif';
const fitCache = new Map();
// Renders the text alone, measures its real width (fonts differ per machine) and scales the size down if needed.
async function fitSize(text, size, p) {
  const key = `${text}|${size}|${p.stroke ? p.strokeWidth : 0}`;
  if (fitCache.has(key)) return fitCache.get(key);
  const W = 2400, H = Math.ceil(size * 2);
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><text x="${W / 2}" y="${Math.round(H * 0.7)}" text-anchor="middle" font-family="${FONT}" font-weight="900" font-size="${size}" fill="#fff" ${p.stroke ? `stroke="#fff" stroke-width="${p.strokeWidth}" stroke-linejoin="round"` : ''}>${esc(text)}</text></svg>`;
  let out = size;
  try {
    const { info } = await sharp(Buffer.from(svg)).trim().toBuffer({ resolveWithObject: true });
    if (info.width > MAX_TEXT_W) out = Math.max(20, Math.floor(size * MAX_TEXT_W / info.width));
  } catch {}
  if (fitCache.size > 300) fitCache.clear();
  fitCache.set(key, out);
  return out;
}

function overlaySvg(label, title, style = DEFAULT_STYLE, sizes = {}) {
  const big = label ? (sizes.label || labelBaseSize(label)) : 0;
  const body = !label
    ? `<defs>
      <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0.35" stop-color="#000" stop-opacity="0"/>
        <stop offset="1" stop-color="#000" stop-opacity="0.75"/>
      </linearGradient>
    </defs>
    <rect width="${SIZE}" height="${SIZE}" fill="url(#g)"/>`
    : `${showTitle(title, style) ? `<text x="50%" y="${SIZE - 150}" text-anchor="middle" font-family="Arial Black, Arial, Helvetica, sans-serif"
      font-weight="900" font-size="${sizes.title || 34}" fill="${style.title.color}" ${strokeAttrs(style.title)}>${esc(title)}</text>` : ''}
    <text x="50%" y="${SIZE - 48 - (showTitle(title, style) ? 0 : NO_TITLE_SHIFT.label)}" text-anchor="middle" font-family="Arial Black, Arial, Helvetica, sans-serif"
      font-weight="900" font-size="${big}" fill="${style.label.color}" ${strokeAttrs(style.label)}>${esc(label)}</text>`;
  return Buffer.from(`<svg width="${SIZE}" height="${SIZE}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`);
}

async function baseImage() {
  if (fs.existsSync(baseFile())) return sharp(baseFile()).resize(SIZE, SIZE, { fit: 'cover' }).png().toBuffer();
  // Fallback: plain gradient so previews work before a base image is uploaded.
  return sharp({
    create: { width: SIZE, height: SIZE, channels: 4, background: { r: 40, g: 110, b: 220, alpha: 1 } },
  }).png().toBuffer();
}

async function render(label, title, style) {
  const base = await baseImage();
  const st = normalizeStyle(style);
const hourglass = await waitingLayers(showTitle(title, st) ? 0 : NO_TITLE_SHIFT.hourglass);
  // gradient first, hourglass on top of it, then the texts (so the label is never covered)
  const shade = await sharp(base).composite([{ input: overlaySvg(null) }]).png().toBuffer();
  const sizes = {
    label: await fitSize(label, labelBaseSize(label), st.label),
    title: showTitle(title, st) ? await fitSize(title, 34, st.title) : 34,
  };
  return sharp(shade).composite([...hourglass, { input: overlaySvg(label, title, st, sizes) }]).png().toBuffer();
}

async function saveBase(buffer) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  await sharp(buffer).resize(SIZE, SIZE, { fit: 'cover' }).png().toFile(baseFile());
}

const hasBase = () => fs.existsSync(baseFile());

module.exports = { render, labelFor, saveBase, baseImage, hasBase, normalizeStyle, DEFAULT_STYLE };