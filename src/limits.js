// Tiny in-memory sliding-window rate limiter for the panel's own endpoints.
// Protects the games (and your Open Cloud quota) from spam, loops and mis-clicks.
//
//   app.post('/x', limit('announce', [{ max: 1, windowMs: 30e3 }, { max: 10, windowMs: 3600e3 }]), handler)
//   by: 'game' (default, shared by everyone who uses that game) | 'user' | 'both'
const db = require('./db');

const buckets = new Map(); // key -> [timestamps]

function take(key, rules) {
  const now = Date.now();
  const longest = Math.max(...rules.map((r) => r.windowMs));
  const arr = (buckets.get(key) || []).filter((t) => now - t < longest);
  let wait = 0;
  for (const r of rules) {
    const inWin = arr.filter((t) => now - t < r.windowMs);
    if (inWin.length >= r.max) wait = Math.max(wait, r.windowMs - (now - inWin[0]));
  }
  if (wait > 0) { buckets.set(key, arr); return wait; }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.length || now - v.at(-1) > 3600e3) buckets.delete(k);
  return 0;
}

const fmt = (ms) => { const s = Math.ceil(ms / 1000); return s >= 90 ? `${Math.ceil(s / 60)} min` : `${s} s`; };

function limit(name, rules, by = 'game') {
  return (req, res, next) => {
    const game = db.current()?.id || 'none';
    const keys = [];
    if (by === 'game' || by === 'both') keys.push(`${name}:g:${game}`);
    if (by === 'user' || by === 'both') keys.push(`${name}:u:${req.user?.id || req.ip}`);
    // check every bucket first, only then consume (take() consumes, so peek via a copy)
    for (const k of keys) {
      const wait = take(k, rules);
      if (wait) {
        res.set('Retry-After', String(Math.ceil(wait / 1000)));
        return res.status(429).json({ error: `Slow down – too many "${name}" requests. Try again in ${fmt(wait)}.` });
      }
    }
    next();
  };
}

// Raw check for code (not middleware): returns ms to wait, 0 if allowed (and consumes a slot).
const allow = (key, rules) => take(key, rules);

module.exports = { limit, allow };