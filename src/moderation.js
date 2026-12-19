// Word blacklist + content checks for everything that can end up visible to players
// (announcements, gift notes, countdown title -> game icon, event / game page texts, names ...).
//
// Goal: nothing that could get your game moderated by Roblox leaves this panel.
//   * normalises the text first (case, accents, leetspeak, look-alike letters, zero-width chars,
//     "f u c k", "f.u.c.k", "fuuuck") so simple bypass tricks do not work
//   * blocks links, invite codes, e-mails, "free robux" style scam phrases
//   * extra words go into data/blacklist.txt (one per line, hot-reloaded, no restart needed)
//     - plain line           -> whole word match            (e.g. "scam")
//     - line starting with * -> match anywhere inside text  (e.g. "*nigg")
const fs = require('fs');
const path = require('path');
const db = require('./db');

// STRONG: matched anywhere, even glued inside other letters / with separators removed.
// Keep these long / unambiguous so normal words are not hit.
const STRONG = [
  'fuck', 'shit', 'bitch', 'cunt', 'whore', 'slut', 'nigg', 'faggot', 'rapist', 'nazi', 'hitler',
  'kurva', 'geci', 'picsa', 'buzi', 'kibaszott', 'faszom', 'seggfej', 'szopd',
  'roblosecurity', 'robuxgenerator', 'freerobux', 'freerobox', 'robuxfree', 'getrobux', 'giverobux',
  'discordgg', 'onlyfans', 'pornhub', 'xvideos',
];
// WORDS: matched only as whole words. (Normal game words like "robux", "cookie", "hack", "giveaway"
// are NOT here on purpose - add them to data/blacklist.txt if you want them blocked too.)
const WORDS = [
  'fag', 'dick', 'cock', 'pussy', 'porn', 'sex', 'nude', 'nudes', 'ass', 'tits', 'boobs', 'cum', 'kys', 'suicide', 'rape', 'retard', 'retarded',
  'fasz', 'szar', 'baszd', 'bazmeg', 'bazdmeg', 'anyad', 'csicska',
  'scam', 'scammer', 'dm me', 'add me', 'discord', 'telegram', 'whatsapp', 'snapchat', 'paypal', 'password',
];

// Phrases that are always scam-ish (checked on the squashed text, so spacing tricks do not help).
const SCAM_RE = /(free\s*(rob[uo]x|rbx|limiteds?|pets?|gems?)|rob[uo]x\s*(gen|generator|giveaway|hack)|verify\s*(your\s*)?(account|age)|log\s*in\s*to\s*claim|claim\s*(at|on|here)\b)/i;
const URL_RE = /((https?:\/\/|www\.)\S+|\b[a-z0-9-]{2,}\.(com|net|org|io|gg|xyz|ru|tk|ly|me|co|app|link|site|club|shop|store|info|hu)\b|discord\.gg|bit\.ly|tinyurl)/i;
const EMAIL_RE = /[a-z0-9._%+-]+\s*(@|\(at\)|\[at\])\s*[a-z0-9.-]+\s*(\.|\(dot\)|\[dot\])\s*[a-z]{2,}/i;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/; // control + bidi tricks

// look-alike letters (Cyrillic / Greek) and leetspeak
const HOMOGLYPH = { а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', α: 'a', ε: 'e', ι: 'i' };
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't', '(': 'c', '€': 'e', '£': 'l' };

function normalize(input) {
  let s = String(input ?? '').normalize('NFKD').toLowerCase();
  s = s.replace(/[\u0300-\u036f]/g, '');                 // accents (á->a, ő->o ...)
  s = s.replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, ''); // zero-width / soft hyphen
  s = [...s].map((c) => HOMOGLYPH[c] || LEET[c] || c).join('');
  const spaced = s.replace(/[^a-z0-9]+/g, ' ').trim();     // word view: "f.u.c.k" stays split, "fuck!" -> "fuck"
  const squashed = spaced.replace(/ /g, '');                // "f u c k" -> "fuck"
  const dedup = (x) => x.replace(/(.)\1+/g, '$1');         // "fuuuck" -> "fuck"
  return { spaced, squashed, spacedDedup: dedup(spaced), squashedDedup: dedup(squashed) };
}
const hasDouble = (w) => /(.)\1/.test(w);

// ---- custom list (data/blacklist.txt), reloaded when the file changes ----
const CUSTOM_FILE = path.join(db.DATA_DIR, 'blacklist.txt');
let custom = { mtime: 0, strong: [], words: [] };
function loadCustom() {
  try {
    const st = fs.statSync(CUSTOM_FILE);
    if (st.mtimeMs === custom.mtime) return custom;
    const lines = fs.readFileSync(CUSTOM_FILE, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    custom = {
      mtime: st.mtimeMs,
      strong: lines.filter((l) => l.startsWith('*')).map((l) => normalize(l.slice(1)).squashed).filter(Boolean),
      words: lines.filter((l) => !l.startsWith('*')).map((l) => normalize(l).spaced).filter(Boolean),
    };
  } catch { custom = { mtime: 0, strong: [], words: [] }; }
  return custom;
}

const STRONG_N = STRONG.map((w) => normalize(w).squashed);
const WORDS_N = WORDS.map((w) => normalize(w).spaced);

/**
 * check(text, { maxLength, allowEmpty }) -> { ok: true } | { ok: false, reason, hit }
 * `reason` is safe to show to the user (it never reveals the matched word).
 */
function check(text, opts = {}) {
  const raw = String(text ?? '');
  if (!raw.trim()) return opts.allowEmpty === false ? { ok: false, reason: 'is empty' } : { ok: true };
  if (opts.maxLength && raw.length > opts.maxLength) return { ok: false, reason: `is too long (max ${opts.maxLength})` };
  if (CONTROL_RE.test(raw)) return { ok: false, reason: 'contains invalid characters' };
  // too many symbols / emoji spam looks like a filter bypass
  const letters = (raw.match(/\p{L}|\p{N}/gu) || []).length;
  if (raw.length >= 12 && letters / raw.length < 0.4) return { ok: false, reason: 'contains too many symbols' };

  const n = normalize(raw);
  const c = loadCustom();
  const sp = ` ${n.spaced} `, spD = ` ${n.spacedDedup} `;

  // "dedup" view only for entries without doubled letters, so "ass" does not turn into the word "as"
  for (const w of [...STRONG_N, ...c.strong]) {
    if (w && (n.squashed.includes(w) || (!hasDouble(w) && n.squashedDedup.includes(w)))) return { ok: false, reason: 'contains a blocked word', hit: w };
  }
  for (const w of [...WORDS_N, ...c.words]) {
    if (w && (sp.includes(` ${w} `) || (!hasDouble(w) && spD.includes(` ${w} `)))) return { ok: false, reason: 'contains a blocked word', hit: w };
  }
  if (URL_RE.test(raw) || URL_RE.test(n.spaced.replace(/ dot /g, '.')) ) return { ok: false, reason: 'contains a link' };
  if (EMAIL_RE.test(raw)) return { ok: false, reason: 'contains an e-mail address' };
  if (SCAM_RE.test(n.spaced) || SCAM_RE.test(raw)) return { ok: false, reason: 'looks like a scam message' };
  return { ok: true };
}

/** Throws an Error with .status = 400 (the express handler `h` turns it into a 400 JSON error). */
function assertClean(label, text, opts = {}) {
  const r = check(text, opts);
  if (r.ok) return String(text ?? '');
  try { db.log('blocked', `${label} rejected (${r.reason}): ${String(text).slice(0, 80)}`); } catch {}
  throw Object.assign(new Error(`${label} ${r.reason}.`), { status: 400 });
}

/** For text already stored (old data): returns the text, or `fallback` when it is not clean. */
const safeOr = (text, fallback = '') => (check(text).ok ? String(text ?? '') : fallback);

module.exports = { check, assertClean, safeOr, normalize };