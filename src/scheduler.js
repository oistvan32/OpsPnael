// Runs every 20 s: starts/ends sales and fires countdown steps.
// All state lives in data/db.json, so restarts don't lose scheduled work.
const fs = require('fs');
const path = require('path');
const db = require('./db');
const rbx = require('./roblox');
const icon = require('./icon');
const mod = require('./moderation');

const U = () => db.current()?.universeId;
const TOPIC = 'LiveOps';
const STATE_STORE = 'LiveOps_State';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Shared live state the game reads ----------
function buildLiveState() {
  const s = db.load();
  const now = Date.now();
  const active = s.sales.filter((x) => x.status === 'active');
  const cd = s.countdown;
  return {
    updatedAt: new Date().toISOString(),
    sales: active.map((x) => ({ id: x.id, discount: x.discount, endsAt: x.endAt, productIds: x.productIds })),
    countdown:
      cd.enabled && cd.broadcastInGame && cd.targetAt && new Date(cd.targetAt).getTime() + 3600e3 > now
        ? { targetAt: cd.targetAt, title: mod.safeOr(cd.title, '') }
        : null,
  };
}

// Writes the state to a DataStore (so new servers pick it up) and pings running servers.
// DataStore keys can be written about once every 6 s, so pushes of the same game are queued with a gap.
const pushChains = new Map();
const PUSH_GAP_MS = 7000;
function pushState() {
  const gid = db.current()?.id || 'default';
  const run = (pushChains.get(gid) || Promise.resolve()).then(doPushState);
  pushChains.set(gid, run.catch(() => {}).then(() => sleep(PUSH_GAP_MS)));
  return run;
}
async function doPushState() {
  const st = buildLiveState();
  await rbx.dsSet(U(), STATE_STORE, 'state', st);
  await rbx.publishMessage(U(), TOPIC, { type: 'state' }).catch((e) => db.log('warn', `publish failed: ${e.message}`));
  return st;
}

// ---------- Sales ----------
async function startSale(sale) {
  const products = await rbx.listDevProducts(U());
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  sale.originalPrices = {};
  for (const pid of sale.productIds) {
    const p = byId[pid];
    if (!p || p.price == null) { db.log('warn', `Sale ${sale.id}: product ${pid} not found / no price`); continue; }
    sale.originalPrices[pid] = p.price;
    const newPrice = Math.max(1, Math.round(p.price * (1 - sale.discount / 100)));
    await rbx.setDevProductPrice(U(), pid, newPrice);
    db.log('sale', `${p.name}: R$${p.price} -> R$${newPrice}`);
    await sleep(400); // API limit is 3 req/s
  }
  sale.status = 'active';
  sale.startedAt = new Date().toISOString();
  db.save();
  await pushState();
  db.log('sale', `Sale ${sale.id} started (-${sale.discount}%)`);
}

async function endSale(sale, reason = 'ended') {
  for (const [pid, price] of Object.entries(sale.originalPrices || {})) {
    try {
      await rbx.setDevProductPrice(U(), pid, price);
      db.log('sale', `Restored product ${pid} to R$${price}`);
    } catch (e) {
      db.log('error', `Could not restore ${pid} to R$${price}: ${e.message}`);
      sale.restoreErrors = { ...(sale.restoreErrors || {}), [pid]: e.message };
    }
    await sleep(400);
  }
  sale.status = reason === 'cancelled' ? 'cancelled' : 'done';
  sale.endedAt = new Date().toISOString();
  db.save();
  await pushState();
  db.log('sale', `Sale ${sale.id} ${reason}`);
}

// ---------- Countdown ----------
function buildSteps(cd) {
  const target = new Date(cd.targetAt).getTime();
  const now = Date.now();
  const steps = [...new Set(cd.offsetsMinutes.map(Number))]
    .filter((m) => Number.isFinite(m) && m >= 0)
    .sort((a, b) => b - a)
    .map((m) => ({ kind: 'icon', minutes: m, label: icon.labelFor(m), at: new Date(target - m * 60e3).toISOString(), status: 'pending' }))
    .filter((s) => new Date(s.at).getTime() > now - 60e3 || s.minutes === 0);
  if (cd.restoreAfterMinutes > 0) {
    steps.push({ kind: 'restore', label: 'Restore original icon', at: new Date(target + cd.restoreAfterMinutes * 60e3).toISOString(), status: 'pending' });
  }
  return steps;
}

const lastIcon = () => path.join(db.DATA_DIR, `last-icon-${db.current()?.id || 'default'}.png`);

async function runStep(cd, step) {
  if (step.kind === 'restore') {
    if (cd.uploadIcon) await rbx.uploadGameIcon(U(), await icon.baseImage());
    cd.enabled = false;
    step.status = 'done';
    db.save();
    if (cd.broadcastInGame) await pushState();
    db.log('countdown', 'Countdown finished, original icon restored');
    return;
  }
  // Never put an unchecked title on the game icon (it is uploaded to Roblox and moderated there).
  const png = await icon.render(step.label, mod.safeOr(cd.title, ''), cd.style);
  fs.writeFileSync(lastIcon(), png);
  if (cd.uploadIcon) {
    await rbx.uploadGameIcon(U(), png);
    db.log('countdown', `Icon uploaded: ${step.label}`);
  } else {
    db.log('countdown', `Step ${step.label} reached (icon upload disabled)`);
  }
  step.status = 'done';
  step.doneAt = new Date().toISOString();
  db.save();
  if (cd.broadcastInGame) await pushState().catch((e) => db.log('warn', e.message));
}

async function tickCountdown() {
  const cd = db.load().countdown;
  if (!cd.enabled || !cd.steps?.length) return;
  const now = Date.now();
  const due = cd.steps.filter((s) => s.status === 'pending' && new Date(s.at).getTime() <= now);
  if (!due.length) return;
  // If we were offline and several steps are overdue, only run the most recent one.
  const iconSteps = due.filter((s) => s.kind === 'icon');
  for (const s of iconSteps.slice(0, -1)) s.status = 'skipped';
  const toRun = [iconSteps.at(-1), due.find((s) => s.kind === 'restore')].filter(Boolean);
  for (const step of toRun) {
    try { await runStep(cd, step); } catch (e) {
      step.status = 'error';
      step.error = e.message;
      db.save();
      db.log('error', `Countdown step ${step.label}: ${e.message}`);
    }
  }
}

// ---------- Analytics sampling ----------
// Roblox has no official analytics API, so we record the public numbers ourselves every 5 minutes.
const SAMPLE_EVERY = 5 * 60e3;
const MAX_SAMPLES = 8640; // 30 days at 5 min
async function sampleAnalytics() {
  const a = db.load().analytics;
  const last = a.samples.at(-1);
  if (last && Date.now() - new Date(last.t).getTime() < SAMPLE_EVERY - 5e3) return;
  const st = await rbx.gameStats(U());
  if (st.playing == null) return; // API hiccup – skip this sample
  a.samples.push({ t: new Date().toISOString(), playing: st.playing, visits: st.visits, favorites: st.favorites, likeRatio: st.likeRatio });
  if (a.samples.length > MAX_SAMPLES) a.samples = a.samples.slice(-MAX_SAMPLES);
  db.save();
}

// ---------- Loop ----------
let running = false;
async function tickGame() {
  if (!U()) return;
  const s = db.load();
  const now = Date.now();
  for (const sale of s.sales) {
    try {
      if (sale.status === 'planned' && new Date(sale.startAt).getTime() <= now) {
        if (new Date(sale.endAt).getTime() <= now) { sale.status = 'missed'; db.save(); continue; }
        await startSale(sale);
      } else if (sale.status === 'active' && new Date(sale.endAt).getTime() <= now) {
        await endSale(sale);
      }
    } catch (e) {
      sale.lastError = e.message;
      db.save();
      db.log('error', `Sale ${sale.id}: ${e.message}`);
    }
  }
  await tickCountdown();
  await sampleAnalytics().catch((e) => console.error('[analytics]', e.message));
}

// Runs the checks for every game, each one "as" that game (its own API key, state and log).
async function tick() {
  if (running) return;
  running = true;
  try {
    for (const game of db.games()) {
      await db.runAs(game, tickGame).catch((e) => console.error(`[${game.name}]`, e.message));
    }
  } finally {
    running = false;
  }
}

function start() {
  setInterval(() => tick().catch((e) => console.error(e)), 20e3);
  setTimeout(() => tick().catch((e) => console.error(e)), 2e3);
}

module.exports = { start, tick, pushState, buildLiveState, buildSteps, endSale, runStep, TOPIC };