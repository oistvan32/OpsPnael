require('dotenv').config();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const db = require('./src/db');
const rbx = require('./src/roblox');
const icon = require('./src/icon');
const scheduler = require('./src/scheduler');
const sharp = require('sharp');
const mod = require('./src/moderation');   // blacklist / content checks
const { limit } = require('./src/limits');  // rate limits

const PORT = Number(process.env.PORT || 3000);
// The game a request is for (see the x-game middleware below).
const U = () => db.current()?.universeId;
const P = () => db.current()?.placeId;
const gameKey = () => db.keyOf(db.current());
const gameCookie = () => db.cookieOf(db.current());
const GIFT_STORE = 'LiveOps_Gifts';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
const upload = multer({ limits: { fileSize: 8 * 1024 * 1024 } });

// ---------- Accounts: register / login / Roblox sign-in (see src/auth.js) ----------
// Everything below /api needs a logged-in user (req.user).
require('./src/auth').mount(app);
// Global safety net: max 300 API calls / minute per logged-in user.
app.use('/api', limit('api', [{ max: 300, windowMs: 60e3 }], 'user'));

// ---------- API key status (green / red dot next to the game name) ----------
// 'ok' = Roblox accepts the key, 'missing' = no key, 'invalid' = Roblox rejects it (401),
// 'limited' = the key works but lacks a permission (403), 'unknown' = Roblox could not be reached.
// One check per game every 5 minutes; a new key is checked right away (the key is part of the cache entry).
const KEY_CHECK_MS = 5 * 60e3;
const keyChecks = new Map(); // gameId -> { key, status, at }
const setKeyStatus = (g, status) => g && keyChecks.set(g.id, { key: db.keyOf(g), status, at: Date.now() });
async function keyStatus(g) {
  const key = db.keyOf(g);
  if (!key) return 'missing';
  const c = keyChecks.get(g.id);
  if (c && c.key === key && Date.now() - c.at < KEY_CHECK_MS) return c.status;
  let status = 'ok';
  try { await db.runAs(g, () => rbx.getUniverse(g.universeId)); }
  catch (e) { status = e.status === 401 ? 'invalid' : e.status === 403 ? 'limited' : 'unknown'; }
  if (status !== 'unknown') setKeyStatus(g, status);
  return status;
}

const h = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    // A 401/403 from ROBLOX means the game's API key is bad – not that the panel user is logged out.
    // Passing Roblox's 401 through made the browser jump back to the login screen, so the user could
    // never reach Settings → Connection to fix the key. Send 424 + a code the frontend recognises.
    // 401 = the key itself is bad (banner + "Change API key"); 403 = the key works but lacks one
    // permission – only that feature fails, so it is reported where it happened, without the banner.
    if (e instanceof rbx.RobloxError && (e.status === 401 || e.status === 403)) {
      console.warn(`[${db.current()?.name || 'game'}] ${e.message}`);
      if (e.status === 401) setKeyStatus(db.current(), 'invalid');
      const notAllowed = e.status === 403 && !e.missingScope && /NotAllowed/.test(e.message);
      return res.status(424).json(e.status === 403
        ? { error: e.message, code: notAllowed ? 'roblox_notallowed' : 'roblox_scope', permission: e.permission || null, area: /virtual-events/.test(e.message) ? 'events' : 'other' }
        : { error: e.message, code: 'roblox_key' });
    }
    console.error(e);
    res.status(e.status && e.status < 600 ? (e.status >= 500 ? 502 : e.status) : 500).json({ error: e.message });
  }
};

// ---------- Games (add / list / edit / remove) ----------
// uid = the user asking: games that belong to someone else (shared through a group) are marked `shared`.
const gameInfo = (g, uid) => {
  const shared = !!uid && g.ownerId !== uid;
  const gr = g.groupId ? db.groupById(g.groupId) : null;
  return {
    id: g.id, name: g.name, universeId: g.universeId, placeId: g.placeId, iconUrl: g.iconUrl || null,
    hasKey: !!db.keyOf(g), hasCookie: !!db.cookieOf(g),
    updateAt: g.countdown.enabled && g.countdown.targetAt && new Date(g.countdown.targetAt) > Date.now() ? g.countdown.targetAt : null,
    shared, groupId: gr?.id || null, groupName: gr?.name || null,
    ownerName: shared ? db.userById(g.ownerId)?.username || null : null,
  };
};
app.get('/api/games', (req, res) => res.json(db.gamesAccessibleTo(req.user.id).map((g) => gameInfo(g, req.user.id))));

app.post('/api/games', h(async (req, res) => {
  const b = req.body || {};
  const input = String(b.game || '').trim();
  let universeId = String(b.universeId || '').trim() || null;
  let placeId = String(b.placeId || '').trim() || null;
  // Accepts a roblox.com/games/<placeId>/… link, a Creator Hub …/experiences/<universeId>/… link, or a bare Place ID.
  const hub = input.match(/experiences\/(\d+)/i);
  if (hub && !universeId) universeId = hub[1];
  else if (!universeId) placeId = placeId || (input.match(/roblox\.com\/(?:[a-z-]+\/)?games\/(\d+)/i) || input.match(/^(\d+)$/))?.[1] || null;
  if (!universeId && placeId) universeId = await rbx.universeFromPlace(placeId);
  if (!universeId || !/^\d+$/.test(universeId)) return res.status(400).json({ error: 'Could not find that game. Paste the game link (roblox.com/games/…) or its Place ID.' });
  if (db.gamesFor(req.user.id).some((g) => g.universeId === universeId)) return res.status(409).json({ error: 'This game is already added.' });

  const stats = await rbx.gameStats(universeId);
  placeId = placeId || (stats.rootPlaceId ? String(stats.rootPlaceId) : null);
  if (!placeId) return res.status(400).json({ error: 'Could not detect the Place ID (is the game public?). Enter it under "Advanced".' });

  const apiKey = String(b.apiKey || '').trim() || undefined, cookie = String(b.cookie || '').trim() || undefined;
  let warning = null;
  const probe = { apiKey, ownerId: req.user.id }; // what this user's game would use as its key
  if (!db.keyOf(probe)) warning = 'No API key yet – add one in Settings → Connection before using this game.';
  else {
    try { await db.runAs(probe, () => rbx.getUniverse(universeId)); }
    catch (e) { if (e.status === 401 || e.status === 403) warning = 'Roblox did not accept the API key for this game. Check its permissions and that the game is selected in the key.'; }
  }
  const game = db.addGame({ universeId, placeId, name: stats.name, iconUrl: stats.iconUrl, apiKey, cookie, ownerId: req.user.id });
  db.runAs(game, () => db.log('games', `Game added: ${game.name} (universe ${universeId})`));
  res.json({ game: gameInfo(game, req.user.id), warning });
}));

app.put('/api/games/:id', h(async (req, res) => {
  const g = db.gamesFor(req.user.id).find((x) => x.id === req.params.id);
  if (!g) return res.status(404).json({ error: 'Game not found' });
  const b = req.body || {};
  if ('apiKey' in b) { const v = String(b.apiKey || '').trim(); if (v) g.apiKey = v; else delete g.apiKey; }
  if ('cookie' in b) { const v = String(b.cookie || '').trim(); if (v) g.cookie = v; else delete g.cookie; }
  if (/^\d+$/.test(String(b.placeId || ''))) g.placeId = String(b.placeId);
  db.save();
  db.runAs(g, () => db.log('games', 'Connection settings updated'));
  // Check the (new) key right away so the user knows whether it works before using a tab.
  let warning = null, status = 'missing';
  if (!db.keyOf(g)) warning = 'This game has no API key now – add one to use it.';
  else {
    status = 'ok';
    try { await db.runAs(g, () => rbx.getUniverse(g.universeId)); }
    catch (e) {
      status = e.status === 401 ? 'invalid' : e.status === 403 ? 'limited' : 'unknown';
      if (e.status === 401 || e.status === 403) warning = `Saved, but Roblox does not accept this key yet: ${e.message}`;
    }
    if (status !== 'unknown') setKeyStatus(g, status);
  }
  res.json({ ...gameInfo(g, req.user.id), keyStatus: status, warning });
}));

app.delete('/api/games/:id', h(async (req, res) => {
  const g = db.gamesFor(req.user.id).find((x) => x.id === req.params.id);
  if (!g) return res.status(404).json({ error: 'Game not found' });
  if (g.sales.some((s) => s.status === 'active')) return res.status(409).json({ error: 'A sale is running for this game – end it first so the prices get restored.' });
  db.removeGame(g.id);
  console.log(`[games] removed ${g.name}`);
  res.json({ ok: true });
}));


// ---------- Groups (share games with other panel users) ----------
// The group owner invites panel accounts; once they accept, they can use every game the owner put in the
// group. Only the owner can change the API key / cookie, remove the game, or manage the group.
const MAX_GROUPS = 10, MAX_MEMBERS = 25, MAX_INVITES = 20;
const person = (u) => (u ? { id: u.id, username: u.username, roblox: u.roblox ? { name: u.roblox.name, avatar: u.roblox.avatar || null } : null } : null);
function groupInfo(gr, uid) {
  const owner = gr.ownerId === uid;
  return {
    id: gr.id, name: gr.name, role: owner ? 'owner' : 'member', owner: person(db.userById(gr.ownerId)),
    members: gr.members.map(db.userById).filter(Boolean).map(person),
    invites: owner ? gr.invites.map((i) => ({ id: i.id, user: person(db.userById(i.userId)), at: i.at })).filter((i) => i.user) : [],
    games: db.games().filter((g) => g.groupId === gr.id).map((g) => ({ id: g.id, name: g.name, iconUrl: g.iconUrl || null })),
  };
}
const ownedGroup = (req, res) => {
  const gr = db.groupById(req.params.id);
  if (!gr || gr.ownerId !== req.user.id) { res.status(404).json({ error: 'Group not found' }); return null; }
  return gr;
};

app.get('/api/groups', (req, res) => res.json(db.groupsOf(req.user.id).map((g) => groupInfo(g, req.user.id))));

// Invitations waiting for the logged-in user.
app.get('/api/invites', (req, res) => res.json(db.groups().flatMap((gr) =>
  gr.invites.filter((i) => i.userId === req.user.id).map((i) => ({ id: i.id, groupName: gr.name, from: db.userById(gr.ownerId)?.username || '?' })))));

app.post('/api/groups', h(async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 40) return res.status(400).json({ error: 'Give the group a name (2–40 characters).' });
  mod.assertClean('Group name', name);
  if (db.groups().filter((g) => g.ownerId === req.user.id).length >= MAX_GROUPS) return res.status(409).json({ error: `You can own up to ${MAX_GROUPS} groups.` });
  const gr = db.addGroup({ name, ownerId: req.user.id });
  console.log(`[groups] ${req.user.username} created "${gr.name}"`);
  res.json(groupInfo(gr, req.user.id));
}));

app.delete('/api/groups/:id', h(async (req, res) => {
  const gr = ownedGroup(req, res); if (!gr) return;
  db.removeGroup(gr.id);
  res.json({ ok: true });
}));

app.post('/api/groups/:id/invites', h(async (req, res) => {
  const gr = ownedGroup(req, res); if (!gr) return;
  const q = String(req.body?.username || '').trim().replace(/^@/, '');
  if (!q) return res.status(400).json({ error: 'Enter the panel username or the Roblox name of the person.' });
  const target = db.userByName(q) || db.userByRobloxName(q);
  if (!target) return res.status(404).json({ error: 'No panel account with that name. They need to create an account (or link Roblox) first.' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'You are already in this group.' });
  if (gr.members.includes(target.id)) return res.status(409).json({ error: `${target.username} is already a member.` });
  if (gr.invites.some((i) => i.userId === target.id)) return res.status(409).json({ error: `${target.username} already has an invitation.` });
  if (gr.members.length + gr.invites.length >= MAX_MEMBERS || gr.invites.length >= MAX_INVITES) return res.status(409).json({ error: 'This group is full – remove someone or cancel an invitation first.' });
  gr.invites.push({ id: db.id(), userId: target.id, at: new Date().toISOString() });
  db.save();
  res.json(groupInfo(gr, req.user.id));
}));

app.delete('/api/groups/:id/invites/:iid', h(async (req, res) => {
  const gr = ownedGroup(req, res); if (!gr) return;
  gr.invites = gr.invites.filter((i) => i.id !== req.params.iid);
  db.save();
  res.json(groupInfo(gr, req.user.id));
}));

// The invited person answers.
const answerInvite = (accept) => h(async (req, res) => {
  for (const gr of db.groups()) {
    const inv = gr.invites.find((i) => i.id === req.params.iid && i.userId === req.user.id);
    if (!inv) continue;
    gr.invites = gr.invites.filter((i) => i !== inv);
    if (accept && !gr.members.includes(req.user.id) && gr.ownerId !== req.user.id) gr.members.push(req.user.id);
    db.save();
    return res.json({ ok: true, accepted: accept });
  }
  res.status(404).json({ error: 'This invitation is no longer valid.' });
});
app.post('/api/invites/:iid/accept', answerInvite(true));
app.post('/api/invites/:iid/decline', answerInvite(false));

// Owner removes a member, or a member leaves (their own id).
app.delete('/api/groups/:id/members/:uid', h(async (req, res) => {
  const gr = db.groupById(req.params.id);
  const isOwner = gr?.ownerId === req.user.id, isSelf = req.params.uid === req.user.id;
  if (!gr || !gr.members.includes(req.params.uid) || !(isOwner || isSelf)) return res.status(404).json({ error: 'Member not found' });
  gr.members = gr.members.filter((m) => m !== req.params.uid);
  db.save();
  res.json({ ok: true });
}));

// Owner puts one of their games into one of their groups (groupId: null = stop sharing).
app.put('/api/games/:id/group', h(async (req, res) => {
  const g = db.gamesFor(req.user.id).find((x) => x.id === req.params.id);
  if (!g) return res.status(404).json({ error: 'Game not found' });
  const gid = req.body?.groupId || null;
  if (gid) {
    const gr = db.groupById(gid);
    if (!gr || gr.ownerId !== req.user.id) return res.status(404).json({ error: 'Group not found' });
    g.groupId = gr.id;
  } else delete g.groupId;
  db.save();
  res.json(gameInfo(g, req.user.id));
}));

// Everything below works on one game: the one named in the x-game header (default: the first).
// That can be the user's own game or one shared with them through a group.
app.use('/api', (req, res, next) => {
  const list = db.gamesAccessibleTo(req.user.id);
  // <img src> cannot send headers, so previews pass the game as ?game=<id> instead.
  const wanted = req.headers['x-game'] || req.query.game;
  const game = list.find((g) => g.id === wanted) || list[0];
  if (!game) return res.status(409).json({ error: 'No game added yet', code: 'no_games' });
  req.game = game;
  db.runAs(game, next);
});
// multer reads the upload asynchronously, which can drop the "current game" context. Re-enter it after multer.
const inGame = (req, res, next) => db.runAs(req.game, next);

// ---------- Overview ----------
app.get('/api/overview', h(async (req, res) => {
  const s = db.load();
  const g = db.current();
  const [stats, kStatus] = await Promise.all([U() ? rbx.gameStats(U()) : null, keyStatus(g)]);
  if (stats?.name && (g.name !== stats.name || (stats.iconUrl && g.iconUrl !== stats.iconUrl))) { g.name = stats.name; g.iconUrl = stats.iconUrl || g.iconUrl; db.save(); }
  res.json({
    config: {
      gameId: g.id, universeId: U() || null, placeId: P() || null,
      hasKey: !!gameKey(), hasCookie: !!gameCookie(), keyStatus: kStatus,
    },
    stats,
    activeSales: s.sales.filter((x) => x.status === 'active').length,
    plannedSales: s.sales.filter((x) => x.status === 'planned').length,
    countdown: s.countdown.enabled ? { targetAt: s.countdown.targetAt, next: s.countdown.steps.find((x) => x.status === 'pending') || null } : null,
    giftsSent: s.gifts.length,
    log: s.log.slice(0, 12),
  });
}));

app.get('/api/log', (req, res) => res.json(db.load().log));

// ---------- Analytics (self-collected history of public stats) ----------
const RANGES = { '24h': 24 * 3600e3, '7d': 7 * 24 * 3600e3, '30d': 30 * 24 * 3600e3 };
app.get('/api/analytics', (req, res) => {
  const range = RANGES[req.query.range] ? req.query.range : '24h';
  const since = Date.now() - RANGES[range];
  const all = db.load().analytics.samples;
  const raw = all.filter((x) => new Date(x.t).getTime() >= since);

  // Downsample to <= 288 buckets: average CCU, peak CCU, last cumulative counters.
  const MAX = 288;
  const size = Math.max(1, Math.ceil(raw.length / MAX));
  const points = [];
  for (let i = 0; i < raw.length; i += size) {
    const b = raw.slice(i, i + size), last = b.at(-1);
    points.push({
      t: last.t,
      playing: Math.round(b.reduce((s, x) => s + x.playing, 0) / b.length),
      peak: Math.max(...b.map((x) => x.playing)),
      visits: last.visits, favorites: last.favorites, likeRatio: last.likeRatio,
    });
  }
  const peakS = raw.reduce((m, x) => (!m || x.playing > m.playing ? x : m), null);
  const first = raw[0], last = raw.at(-1);
  res.json({
    range, points, samples: raw.length, totalSamples: all.length, since: all[0]?.t || null,
    summary: raw.length ? {
      current: last.playing,
      avg: Math.round(raw.reduce((s, x) => s + x.playing, 0) / raw.length),
      peak: peakS.playing, peakAt: peakS.t,
      visitsGained: first.visits != null && last.visits != null ? last.visits - first.visits : null,
      favoritesGained: first.favorites != null && last.favorites != null ? last.favorites - first.favorites : null,
      likeRatio: last.likeRatio,
    } : null,
  });
});

// ---------- Game page ----------
app.get('/api/game-page', h(async (req, res) => {
  const [place, stats, thumbnails, events] = await Promise.all([
    rbx.getPlace(U(), P()), rbx.gameStats(U()), rbx.gameThumbnails(U()), rbx.listEvents(U()).catch(() => null),
  ]);
  // Quick pre-update checklist shown next to the preview.
  const checks = [];
  const name = place.displayName || stats.name || '', desc = place.description || '';
  if (thumbnails.length < 3) checks.push({ level: 'warn', title: `Only ${thumbnails.length} thumbnail${thumbnails.length === 1 ? '' : 's'}`, text: 'Games usually show 3 or more; the first one is the one most players see.' });
  if (stats.updated) {
    const days = Math.floor((Date.now() - new Date(stats.updated).getTime()) / 86400e3);
    checks.push({ level: 'info', title: days <= 0 ? 'Last update today' : `Last update ${days} day${days === 1 ? '' : 's'} ago` });
  }
  if (events) {
    const next = (events.gameEvents || []).filter((e) => new Date(e.endTime) > new Date()).sort((a, b) => new Date(a.startTime) - new Date(b.startTime))[0];
    checks.push(next ? { level: 'ok', title: `Event for the update: ${next.title}` }
      : { level: 'warn', title: 'No upcoming event', text: 'Create an event so players get a reminder in their calendar.' });
  }
  if (!/\[[^\]]+\]|update|\p{Extended_Pictographic}/iu.test(name)) checks.push({ level: 'info', title: 'Title has no update tag', text: 'Many games put [UPDATE] or an emoji in the title while the update is fresh.' });
  if (desc.length < 150) checks.push({ level: 'info', title: 'Short description', text: 'A longer description helps players and search.' });
  res.json({ displayName: place.displayName, description: place.description, stats, thumbnails, checks });
}));
app.put('/api/game-page', limit('game-page', [{ max: 5, windowMs: 10 * 60e3 }]), h(async (req, res) => {
  const fields = {};
  if (typeof req.body.displayName === 'string') mod.assertClean('Game title', req.body.displayName.slice(0, 50));
  if (typeof req.body.description === 'string') mod.assertClean('Game description', req.body.description.slice(0, 1000));
  if (typeof req.body.displayName === 'string') fields.displayName = req.body.displayName.slice(0, 50);
  if (typeof req.body.description === 'string') fields.description = req.body.description.slice(0, 1000);
  if (!Object.keys(fields).length) return res.status(400).json({ error: 'Nothing to update' });
  const r = await rbx.updatePlace(U(), P(), fields);
  db.log('game', `Game page updated (${Object.keys(fields).join(', ')})`);
  res.json(r);
}));

// ---------- Servers ----------
// 1 announcement / 30 s and 10 / hour per game (MessagingService + player annoyance protection).
app.post('/api/servers/announce', limit('announce', [{ max: 1, windowMs: 30e3 }, { max: 10, windowMs: 3600e3 }]), h(async (req, res) => {
  const text = String(req.body.text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!text) return res.status(400).json({ error: 'Empty message' });
  mod.assertClean('Announcement', text);
  await rbx.publishMessage(U(), scheduler.TOPIC, { type: 'announce', text });
  db.log('servers', `Announcement: ${text}`);
  res.json({ ok: true });
}));
app.post('/api/servers/restart', limit('restart', [{ max: 3, windowMs: 10 * 60e3 }]), h(async (req, res) => {
  const bleed = Number(req.body.bleedOffMinutes || 0);
  const opts = { closeAllVersions: !!req.body.closeAllVersions };
  if (bleed > 0) { opts.bleedOffServers = true; opts.bleedOffDurationMinutes = Math.min(60, Math.max(1, bleed)); }
  await rbx.restartServers(U(), opts);
  db.log('servers', `Servers restart requested ${JSON.stringify(opts)}`);
  res.json({ ok: true });
}));
app.post('/api/servers/push-state', limit('push-state', [{ max: 6, windowMs: 60e3 }]), h(async (req, res) => res.json(await scheduler.pushState())));

// ---------- Developer products & sales ----------
app.get('/api/products', h(async (req, res) => {
  const products = await rbx.listDevProducts(U());
  // While a sale is running, show the original (pre-discount) price too.
  const active = db.load().sales.filter((s) => s.status === 'active');
  res.json(products.map(({ raw, ...p }) => {
    const sale = active.find((s) => s.originalPrices?.[p.id] != null);
    return { ...p, originalPrice: sale ? sale.originalPrices[p.id] : null };
  }));
}));
app.get('/api/sales', (req, res) => res.json(db.load().sales.slice().reverse()));
app.post('/api/sales', limit('sales', [{ max: 10, windowMs: 3600e3 }]), h(async (req, res) => {
  const { productIds, discount, startAt, endAt, note } = req.body;
  mod.assertClean('Sale note', String(note || '').slice(0, 200));
  const d = Number(discount);
  if (!Array.isArray(productIds) || !productIds.length) return res.status(400).json({ error: 'Pick at least one product' });
  if (!(d > 0 && d < 100)) return res.status(400).json({ error: 'Discount must be 1–99 %' });
  const s = new Date(startAt), e = new Date(endAt);
  if (isNaN(s) || isNaN(e) || e <= s) return res.status(400).json({ error: 'Invalid start/end time' });
  const st = db.load();
  const busy = new Set(st.sales.filter((x) => ['planned', 'active'].includes(x.status)).flatMap((x) =>
    new Date(x.startAt) < e && new Date(x.endAt) > s ? x.productIds : []));
  const clash = productIds.filter((p) => busy.has(String(p)));
  if (clash.length) return res.status(409).json({ error: `Products already in an overlapping sale: ${clash.join(', ')}` });
  const sale = {
    id: db.id(), productIds: productIds.map(String), discount: d,
    startAt: s.toISOString(), endAt: e.toISOString(), note: String(note || ''),
    status: 'planned', createdAt: new Date().toISOString(),
  };
  st.sales.push(sale);
  db.save();
  db.log('sale', `Sale planned: -${d}% on ${productIds.length} product(s), ${sale.startAt} → ${sale.endAt}`);
  scheduler.tick().catch(() => {});
  res.json(sale);
}));
app.delete('/api/sales/:id', h(async (req, res) => {
  const sale = db.load().sales.find((x) => x.id === req.params.id);
  if (!sale) return res.status(404).json({ error: 'Not found' });
  if (sale.status === 'active') await scheduler.endSale(sale, 'cancelled');
  else if (sale.status === 'planned') { sale.status = 'cancelled'; db.save(); db.log('sale', `Sale ${sale.id} cancelled`); }
  res.json(sale);
}));

// ---------- Countdown icon ----------
app.get('/api/countdown', (req, res) => res.json({ ...db.load().countdown, style: icon.normalizeStyle(db.load().countdown.style), defaultStyle: icon.DEFAULT_STYLE, hasBase: icon.hasBase(), hasCookie: !!gameCookie() }));
app.put('/api/countdown', limit('countdown', [{ max: 20, windowMs: 10 * 60e3 }]), h(async (req, res) => {
  const cd = db.load().countdown;
  const b = req.body;
  mod.assertClean('Countdown title', String(b.title || '').slice(0, 24));  // ends up on the game icon + in-game banner
  if (b.enabled && !b.targetAt) return res.status(400).json({ error: 'Set the update time first' });
  if (b.uploadIcon && !gameCookie()) return res.status(400).json({ error: 'Icon upload needs a ROBLOSECURITY cookie – add it in Settings → Connection' });
  Object.assign(cd, {
    enabled: !!b.enabled,
    targetAt: b.targetAt ? new Date(b.targetAt).toISOString() : null,
    title: String(b.title || '').slice(0, 24),
    offsetsMinutes: (Array.isArray(b.offsetsMinutes) ? b.offsetsMinutes : String(b.offsetsMinutes || '').split(','))
      .map((x) => Number(String(x).trim())).filter((x) => Number.isFinite(x) && x >= 0),
    restoreAfterMinutes: Math.max(0, Number(b.restoreAfterMinutes || 0)),
    uploadIcon: !!b.uploadIcon,
    broadcastInGame: !!b.broadcastInGame,
    ...(b.style ? { style: icon.normalizeStyle(b.style) } : {}),
  });
  cd.steps = cd.enabled ? scheduler.buildSteps(cd) : [];
  db.save();
  db.log('countdown', cd.enabled ? `Countdown armed for ${cd.targetAt} (${cd.steps.length} steps)` : 'Countdown disabled');
  if (cd.broadcastInGame) scheduler.pushState().catch((e) => db.log('warn', e.message));
  scheduler.tick().catch(() => {});
  res.json(cd);
}));
// Text colours / outlines of the icon. Saved on its own so it applies right away (also to an armed countdown).
app.put('/api/countdown/style', limit('countdown-style', [{ max: 60, windowMs: 60e3 }], 'user'), h(async (req, res) => {
  const cd = db.load().countdown;
  cd.style = icon.normalizeStyle(req.body?.style);
  db.save();
  res.json(cd.style);
}));
app.post('/api/countdown/base', limit('base-image', [{ max: 10, windowMs: 10 * 60e3 }]), upload.single('image'), inGame, h(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image' });
  await icon.saveBase(req.file.buffer);
  db.log('countdown', 'Base icon image updated');
  res.json({ ok: true });
}));
app.get('/api/countdown/base.png', h(async (req, res) => res.set('Cache-Control', 'no-store').type('png').send(await icon.baseImage())));
// ?style=<json> = unsaved style from the editor; without it the saved style is used.
const previewStyle = (req) => {
  if (req.query.style) { try { return JSON.parse(String(req.query.style).slice(0, 1000)); } catch {} }
  return db.load().countdown.style;
};
app.get('/api/countdown/preview.png', limit('preview', [{ max: 60, windowMs: 60e3 }], 'user'), h(async (req, res) => {
  const label = String(req.query.label || '12 HOURS').slice(0, 16);
  mod.assertClean('Preview title', String(req.query.title || '').slice(0, 24));
  mod.assertClean('Preview label', label);
  res.set('Cache-Control', 'no-store').type('png').send(await icon.render(label, String(req.query.title || '').slice(0, 24), previewStyle(req)));
}));
app.post('/api/countdown/steps/:i/run', limit('step-run', [{ max: 10, windowMs: 10 * 60e3 }]), h(async (req, res) => {
  const cd = db.load().countdown;
  const step = cd.steps[Number(req.params.i)];
  if (!step) return res.status(404).json({ error: 'No such step' });
  await scheduler.runStep(cd, step);
  res.json(step);
}));

// ---------- Experience events ----------
app.get('/api/events', h(async (req, res) => res.json((await rbx.listEvents(U()))?.gameEvents || [])));
app.post('/api/events', limit('events', [{ max: 10, windowMs: 3600e3 }]), h(async (req, res) => {
  const { title, subtitle, description, startTime, endTime } = req.body;
  if (!title || !startTime || !endTime) return res.status(400).json({ error: 'Title, start and end are required' });
  if (!String(subtitle || '').trim()) return res.status(400).json({ error: 'Subtitle is required (Roblox does not accept an event without one)' });
  mod.assertClean('Event title', String(title).slice(0, 50));
  mod.assertClean('Event subtitle', String(subtitle || '').slice(0, 50));
  mod.assertClean('Event description', String(description || '').slice(0, 1000));
  const ev = await rbx.createEvent(U(), {
    title: String(title).slice(0, 50),
    subtitle: String(subtitle).trim().slice(0, 50),
    description: String(description || '').slice(0, 1000),
    startTime: new Date(startTime).toISOString(),
    endTime: new Date(endTime).toISOString(),
    visibility: 'public',
  });
  db.log('events', `Event created: ${title}`);
  res.json(ev);
}));
// Event thumbnail (16:9). Called by the panel right after the event was created.
app.post('/api/events/:id/thumbnail', limit('event-thumb', [{ max: 10, windowMs: 3600e3 }]), upload.single('image'), inGame, h(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ error: 'Bad event id' });
  if (!req.file) return res.status(400).json({ error: 'No image' });
  let jpeg;
  try { jpeg = await sharp(req.file.buffer).resize(1920, 1080, { fit: 'cover' }).jpeg({ quality: 85 }).toBuffer(); }
  catch { return res.status(400).json({ error: 'That file is not a valid image' }); }
  const r = await rbx.setEventThumbnail(req.params.id, jpeg);
  db.log('events', `Thumbnail ${r.applied ? 'set' : 'NOT applied'} for event ${req.params.id}`);
  res.json(r);
}));
app.delete('/api/events/:id', h(async (req, res) => {
  await rbx.deleteEvent(req.params.id);
  db.log('events', `Event ${req.params.id} cancelled`);
  res.json({ ok: true });
}));

// ---------- Players ----------
app.get('/api/users/lookup', h(async (req, res) => {
  const u = await rbx.findUser(req.query.q || '');
  if (!u) return res.status(404).json({ error: 'Player not found' });
  res.json(u);
}));

// ---------- Player data ----------
// Saving an edit NEVER overwrites the game's data while a server has the player loaded:
//   1. the edit is queued in LiveOps_PlayerEdits/<userId> (with the store + key to write) and servers are pinged
//   2. the server that has the player KICKS them, waits until the game saved + released their data, then
//      writes the edit into the data store (LiveOpsBridge). Rejoining in that window gets them kicked again.
//   3. nobody claims it within EDIT_FALLBACK_MS = the player is offline → the panel writes it itself.
const EDIT_STORE = 'LiveOps_PlayerEdits';
const EDIT_FALLBACK_MS = 15e3;
const playerKey = (userId) => db.load().settings.playerKeyTemplate.replaceAll('{userId}', String(userId));
const kindOf = (v) => (v === null || v === undefined ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const art = (k) => (/^[aeiou]/.test(k) ? `an ${k}` : `a ${k}`);
const isProfileWrapper = (v) => kindOf(v) === 'object' && 'Data' in v && 'MetaData' in v; // ProfileService / ProfileStore
const nowSec = () => Math.floor(Date.now() / 1000);
const userIdParam = (req, res) => {
  const id = String(req.params.userId || '');
  if (!/^\d+$/.test(id)) { res.status(400).json({ error: 'Bad user id' }); return null; }
  return id;
};
async function editEntry(userId) { return (await rbx.dsGet(U(), EDIT_STORE, userId))?.value || null; }
async function pendingEdit(userId) {
  const v = await editEntry(userId);
  return v && !v.appliedAt ? v : null; // applied edits stay as a marker, they are not pending
}
const editInfo = (e) => e && {
  editId: e.editId, value: e.value, at: e.at, by: e.by, state: e.appliedAt ? 'applied' : e.state || 'waiting',
  claimedBy: e.claimedBy || null, lastError: e.lastError || null, tries: e.tries || 0,
  appliedAt: e.appliedAt ? new Date((typeof e.appliedAt === 'number' ? e.appliedAt * 1000 : e.appliedAt)).toISOString() : null,
  appliedBy: e.appliedBy || null,
};
// The new value for the game's entry: ProfileService entries keep their own MetaData, only .Data changes.
const mergedValue = (current, editValue) => (isProfileWrapper(current)
  ? { ...current, Data: isProfileWrapper(editValue) ? editValue.Data : editValue }
  : editValue);

// Safety net: the panel writes the edit itself when no game server finished it –
//   * nobody claimed it (player offline), or
//   * a server claimed it but never finished (e.g. it shut down right after kicking its last player).
// Checked a few times after saving; stops once it is written or the game gave up (error after max tries).
const EDIT_CHECKS_MS = [EDIT_FALLBACK_MS, 45e3, 90e3, 180e3];
const EDIT_SERVER_GRACE_S = 40; // a server that claimed the edit gets this long to write it
async function panelWriteEdit(userId, editId) {
  let written = false;
  try {
    const ed = await editEntry(userId);
    if (!ed || ed.editId !== editId || ed.appliedAt) return 'stop';
    if (ed.state === 'error' && (ed.tries || 0) >= 3) return 'stop';           // game gave up – admin uses Retry
    if (ed.claimedBy && nowSec() - (ed.claimedAt || 0) < EDIT_SERVER_GRACE_S) return 'wait'; // a server is on it
    const cur = await rbx.dsGet(U(), ed.store, ed.key);
    if (cur && isProfileWrapper(cur.value) && cur.value.MetaData?.ActiveSession) {
      await rbx.dsSet(U(), EDIT_STORE, userId, { ...ed, state: 'waiting', lastError: 'The player\'s data is still loaded by a game server – retrying shortly.' });
      return 'wait';
    }
    await rbx.dsSet(U(), EDIT_STORE, userId, { ...ed, claimedBy: 'panel', claimedAt: nowSec(), state: 'writing' });
    await rbx.dsSet(U(), ed.store, ed.key, mergedValue(cur?.value, ed.value), { users: cur?.users, attributes: cur?.attributes });
    written = true;
    db.log('playerdata', `Edit for user ${userId} written to ${ed.store}/${ed.key} by the panel${ed.claimedBy ? ' (the game server did not finish it)' : ' (player was offline)'}`);
    const after = await editEntry(userId);
    if (after?.editId === editId) {
      await rbx.dsSet(U(), EDIT_STORE, userId, { ...after, claimedBy: null, claimedAt: null, state: 'applied', appliedAt: nowSec(), appliedBy: 'panel', lastError: null });
    }
    return 'stop';
  } catch (e) {
    if (written) {
      db.log('warn', `Edit for user ${userId} was written, but marking it as done failed: ${e.message}`);
      const ed = await editEntry(userId).catch(() => null);
      if (ed?.editId === editId) await rbx.dsSet(U(), EDIT_STORE, userId, { ...ed, claimedBy: null, claimedAt: null, state: 'applied', appliedAt: nowSec(), appliedBy: 'panel' }).catch(() => {});
      return 'stop';
    }
    db.log('error', `Writing the edit for user ${userId} failed (player data NOT changed): ${e.message}`);
    const ed = await editEntry(userId).catch(() => null);
    if (ed?.editId === editId && !ed.appliedAt) await rbx.dsSet(U(), EDIT_STORE, userId, { ...ed, claimedBy: null, claimedAt: null, state: 'error', lastError: e.message }).catch(() => {});
    return 'wait';
  }
}
async function editFallback(game, userId, editId) {
  let last = 0;
  for (const at of EDIT_CHECKS_MS) {
    await new Promise((r) => setTimeout(r, at - last)); last = at;
    const r = await db.runAs(game, () => panelWriteEdit(userId, editId)).catch(() => 'wait');
    if (r === 'stop') return;
  }
}

app.get('/api/playerdata/:userId', h(async (req, res) => {
  const userId = userIdParam(req, res); if (!userId) return;
  const { playerDataStore } = db.load().settings;
  const key = playerKey(userId);
  const [entry, edit] = await Promise.all([rbx.dsGet(U(), playerDataStore, key), editEntry(userId)]);
  res.json({
    userId, store: playerDataStore, key, exists: !!entry,
    value: entry?.value ?? null, revisionId: entry?.revisionId ?? null, updatedAt: entry?.revisionCreateTime || entry?.createTime || null,
    pending: edit && !edit.appliedAt ? editInfo(edit) : null,
    lastEdit: edit && edit.appliedAt ? editInfo(edit) : null,
  });
}));

// Finds where the game really keeps this player's data: lists every data store of the experience and
// tries the usual key formats (Player_123, 123, player_123, …). Returns the hits; the panel can then
// save that store + key format into Settings.
const KEY_FORMATS = ['{userId}', 'Player_{userId}', 'player_{userId}', 'Player{userId}', 'player{userId}', 'user_{userId}',
  'User_{userId}', 'Data_{userId}', '{userId}_data', 'PlayerData_{userId}', 'Profile_{userId}', 'plr_{userId}'];
app.get('/api/playerdata/:userId/discover', limit('discover', [{ max: 3, windowMs: 60e3 }], 'user'), h(async (req, res) => {
  const userId = userIdParam(req, res); if (!userId) return;
  const stores = (await rbx.listDataStores(U())).filter((s) => !/^LiveOps_/.test(s));
  const current = db.load().settings.playerKeyTemplate;
  const formats = [current, ...KEY_FORMATS.filter((f) => f !== current)];
  const hits = [], errors = [];
  let calls = 0;
  const MAX_CALLS = 120; // ~40 s at the Open Cloud rate limit
  outer: for (const store of stores) {
    for (const fmt of formats) {
      if (++calls > MAX_CALLS) break outer;
      const key = fmt.replaceAll('{userId}', userId);
      try {
        const e = await rbx.dsGet(U(), store, key);
        if (e) {
          const v = e.value;
          hits.push({ store, key, template: fmt, updatedAt: e.revisionCreateTime || e.createTime || null,
            preview: JSON.stringify(v)?.slice(0, 160) || '', profileStore: isProfileWrapper(v) });
          break; // one key format per store is enough
        }
      } catch (err) { errors.push(`${store}/${key}: ${err.message}`); break; }
    }
  }
  res.json({ stores, hits, searchedAll: calls <= MAX_CALLS, errors: errors.slice(0, 5) });
}));

app.get('/api/playerdata/:userId/revisions', h(async (req, res) => {
  const userId = userIdParam(req, res); if (!userId) return;
  const { playerDataStore } = db.load().settings;
  res.json(await rbx.dsListRevisions(U(), playerDataStore, playerKey(userId), { pageToken: req.query.pageToken || undefined }));
}));
app.get('/api/playerdata/:userId/revisions/:rev', h(async (req, res) => {
  const userId = userIdParam(req, res); if (!userId) return;
  const { playerDataStore } = db.load().settings;
  const e = await rbx.dsGetRevision(U(), playerDataStore, playerKey(userId), req.params.rev);
  res.json({ revisionId: req.params.rev, value: e?.value ?? null, at: e?.revisionCreateTime || e?.createTime || null });
}));

// body: { value, revisionId (what the editor was loaded from), pendingEditId?, force? }
app.put('/api/playerdata/:userId', limit('playerdata', [{ max: 30, windowMs: 60e3 }]), h(async (req, res) => {
  const userId = userIdParam(req, res); if (!userId) return;
  const b = req.body || {};
  if (!('value' in b)) return res.status(400).json({ error: 'Missing value' });
  const { playerDataStore } = db.load().settings;
  const key = playerKey(userId);
  const [entry, pending] = await Promise.all([rbx.dsGet(U(), playerDataStore, key), pendingEdit(userId)]);

  // No saved entry at store/key = the panel is looking in the wrong place (wrong data store name or key
  // format in Settings). Writing there would not touch the real data, so refuse.
  if (!entry) return res.status(409).json({ error: `No saved data at ${playerDataStore}/${key}, so there is nothing to edit. The data store name or key format in Settings is probably wrong – use "Find data".`, code: 'no_entry' });
  if (pending?.claimedBy && nowSec() - (pending.claimedAt || 0) < EDIT_SERVER_GRACE_S)
    return res.status(409).json({ error: 'The previous edit for this player is being written right now. Wait ~20 seconds and load the player again.' });
  if ((pending?.editId ?? null) !== (b.pendingEditId ?? null))
    return res.status(409).json({ error: 'The pending edit for this player changed. Load the player again.' });
  // The game saved since the editor was loaded (normal while the player is online, autosave). The edit
  // replaces their data, so progress made since loading is lost – the admin has to confirm that.
  if ((entry.revisionId ?? null) !== (b.revisionId ?? null) && !b.force)
    return res.status(409).json({ error: 'The game saved this player\'s data after you loaded it (they are probably online). Saving replaces it with your version – progress since you loaded is lost.', code: 'stale' });

  // Shape checks – these are exactly the edits that make a game treat the player as brand new.
  const v = b.value;
  if (kindOf(v) === 'null') return res.status(400).json({ error: 'Refusing to save empty (null) data – that would reset the player.' });
  if (kindOf(entry.value) !== kindOf(v))
    return res.status(400).json({ error: `The saved data is ${art(kindOf(entry.value))}, the editor contains ${art(kindOf(v))}. Keep the same shape.` });
  if (isProfileWrapper(entry.value) && !isProfileWrapper(v))
    return res.status(400).json({ error: 'This player uses ProfileService/ProfileStore – keep the "Data" and "MetaData" fields, only edit inside "Data".' });
  if (kindOf(v) === 'object') {
    const missing = Object.keys(entry.value).filter((k) => !(k in v));
    if (missing.length && !b.allowRemovedKeys)
      return res.status(400).json({ error: `These top-level fields would be removed: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? '…' : ''}. Put them back (or set them to their empty value).`, code: 'removed_keys', missing });
  }

  const by = req.user.username;
  const edit = { editId: db.id(), userId, store: playerDataStore, key, value: v, baseRevisionId: entry.revisionId ?? null, at: new Date().toISOString(), by, state: 'waiting' };
  await rbx.dsSet(U(), EDIT_STORE, userId, edit); // replaces an older pending edit (the editor was loaded from it)
  await rbx.publishMessage(U(), scheduler.TOPIC, { type: 'playerData', userId: Number(userId) })
    .catch((e) => db.log('warn', `playerData ping failed: ${e.message}`));
  db.log('playerdata', `${by} saved data for ${playerDataStore}/${key} (online → kick + write, offline → written in ${EDIT_FALLBACK_MS / 1000}s)`);
  editFallback(req.game, userId, edit.editId).catch(() => {});
  res.json({ ok: true, editId: edit.editId, fallbackSeconds: EDIT_FALLBACK_MS / 1000 });
}));

// Retry an edit the game gave up on (it stops kicking after 3 failed tries). Starts the counter again.
app.post('/api/playerdata/:userId/retry', limit('playerdata', [{ max: 30, windowMs: 60e3 }]), h(async (req, res) => {
  const userId = userIdParam(req, res); if (!userId) return;
  const p = await pendingEdit(userId);
  if (!p) return res.status(404).json({ error: 'No pending edit' });
  if (p.claimedBy && nowSec() - (p.claimedAt || 0) < EDIT_SERVER_GRACE_S) return res.status(409).json({ error: 'This edit is being written right now.' });
  await rbx.dsSet(U(), EDIT_STORE, userId, { ...p, claimedBy: null, claimedAt: null, tries: 0, state: 'waiting', lastError: null });
  await rbx.publishMessage(U(), scheduler.TOPIC, { type: 'playerData', userId: Number(userId) }).catch(() => {});
  editFallback(req.game, userId, p.editId).catch(() => {});
  db.log('playerdata', `${req.user.username} retried the edit for user ${userId}`);
  res.json({ ok: true });
}));

app.delete('/api/playerdata/:userId/pending', h(async (req, res) => {
  const userId = userIdParam(req, res); if (!userId) return;
  const p = await pendingEdit(userId);
  if (!p) return res.status(404).json({ error: 'No pending edit' });
  if (p.claimedBy && nowSec() - (p.claimedAt || 0) < EDIT_SERVER_GRACE_S) return res.status(409).json({ error: 'This edit is being written right now.' });
  await rbx.dsDelete(U(), EDIT_STORE, userId);
  db.log('playerdata', `${req.user.username} cancelled the pending edit for user ${userId}`);
  res.json({ ok: true });
}));

// ---------- Gifts ----------
// Each gift is its own DataStore entry "<userId>_<giftId>" in LiveOps_Gifts.
// The ping names the key, so an online player's server reads it directly; on join the game lists keys
// with prefix "<userId>_". The game deletes the entry once Handlers.GiveGift returned true; when it
// fails it writes lastError/attempts into the entry, which the panel shows.
app.get('/api/gifts', (req, res) => res.json(db.load().gifts.slice(0, 200)));
const MAX_PENDING_GIFTS = 25; // waiting gifts per player (every one is a DataStore key the game must list on join)
app.post('/api/gifts', limit('gifts', [{ max: 20, windowMs: 60e3 }, { max: 300, windowMs: 3600e3 }]), h(async (req, res) => {
  const { userId, username, type, item, tier, amount, note } = req.body;
  if (!/^\d+$/.test(String(userId || ''))) return res.status(400).json({ error: 'Look up a player first' });
  if (!type || !item) return res.status(400).json({ error: 'Pick a gift type and item' });
  // Only items from the catalog (Settings) can be sent - nothing free-typed ends up in the game.
  const { giftCatalog, giftTiers } = db.load().settings;
  if (!Array.isArray(giftCatalog?.[type]) || !giftCatalog[type].includes(String(item))) return res.status(400).json({ error: 'That item is not in the gift catalog (Settings).' });
  if (tier && !giftTiers.includes(String(tier))) return res.status(400).json({ error: 'Unknown tier' });
  mod.assertClean('Gift message', String(note || '').slice(0, 120));
  const pending = db.load().gifts.filter((g) => g.userId === String(userId) && !['delivered', 'revoked'].includes(g.status)).length;
  if (pending >= MAX_PENDING_GIFTS) return res.status(429).json({ error: `This player already has ${pending} undelivered gifts. Wait until they join and receive them.` });
  const n = Math.min(1000000, Math.max(1, Math.floor(Number(amount) || 1)));
  const gift = {
    id: db.id(), userId: String(userId), username: String(username || ''),
    type: String(type), item: String(item), tier: String(tier || ''), amount: n,
    note: String(note || '').slice(0, 120), sentAt: new Date().toISOString(),
  };
  const key = `${gift.userId}_${gift.id}`;
  await rbx.dsCreate(U(), GIFT_STORE, key, {
    giftId: gift.id, type: gift.type, item: gift.item, tier: gift.tier, amount: gift.amount, note: gift.note, sentAt: gift.sentAt,
  });
  await rbx.publishMessage(U(), scheduler.TOPIC, { type: 'gift', userId: Number(gift.userId), key }).catch((e) => db.log('warn', e.message));
  const st = db.load();
  st.gifts.unshift({ ...gift, status: 'waiting' });
  st.gifts = st.gifts.slice(0, 1000);
  db.save();
  db.log('gift', `Gift ${gift.amount}x ${gift.tier} ${gift.item} (${gift.type}) → ${gift.username || gift.userId}`);
  res.json(gift);
}));
// Reads the gift's entry: gone = delivered, lastError = the game tried and could not give it.
async function refreshGift(g) {
  const entry = await rbx.dsGet(U(), GIFT_STORE, `${g.userId}_${g.id}`);
  const v = entry?.value;
  if (!entry) { g.status = 'delivered'; g.error = null; }
  else if (v?.claimedBy) g.status = 'delivering';
  else if (v?.lastError) { g.status = 'failed'; g.error = String(v.lastError); g.attempts = v.attempts || 1; }
  else g.status = 'waiting';
  return g;
}
app.post('/api/gifts/:id/refresh', h(async (req, res) => {
  const g = db.load().gifts.find((x) => x.id === req.params.id);
  if (!g) return res.status(404).json({ error: 'Not found' });
  await refreshGift(g);
  db.save();
  res.json(g);
}));
// Refresh every open gift at once (Gifts tab opened / after sending).
app.post('/api/gifts/refresh', limit('gift-refresh', [{ max: 15, windowMs: 60e3 }], 'user'), h(async (req, res) => {
  const open = db.load().gifts.filter((g) => !['delivered', 'revoked'].includes(g.status)).slice(0, 15);
  for (const g of open) await refreshGift(g).catch(() => {});
  db.save();
  res.json(db.load().gifts.slice(0, 200));
}));
app.delete('/api/gifts/:id', h(async (req, res) => {
  const g = db.load().gifts.find((x) => x.id === req.params.id);
  if (!g) return res.status(404).json({ error: 'Not found' });
  await rbx.dsDelete(U(), GIFT_STORE, `${g.userId}_${g.id}`);
  g.status = 'revoked';
  db.save();
  db.log('gift', `Gift ${g.id} revoked`);
  res.json(g);
}));

// ---------- Settings ----------
app.get('/api/settings', (req, res) => res.json(db.load().settings));
app.put('/api/settings', limit('settings', [{ max: 30, windowMs: 10 * 60e3 }], 'user'), h(async (req, res) => {
  const s = db.load().settings;
  const b = req.body;
  if (typeof b.playerDataStore === 'string' && b.playerDataStore.trim()) s.playerDataStore = b.playerDataStore.trim();
  if (typeof b.playerKeyTemplate === 'string' && b.playerKeyTemplate.includes('{userId}')) s.playerKeyTemplate = b.playerKeyTemplate.trim();
  if (b.giftCatalog && typeof b.giftCatalog === 'object') {
    for (const [k, list] of Object.entries(b.giftCatalog)) {
      mod.assertClean('Gift type', k, { maxLength: 40 });
      if (!Array.isArray(list)) return res.status(400).json({ error: 'Catalog entries must be lists' });
      for (const it of list) mod.assertClean('Gift item', it, { maxLength: 60 });
    }
    s.giftCatalog = b.giftCatalog;
  }
  if (Array.isArray(b.giftTiers)) {
    for (const x of b.giftTiers) mod.assertClean('Gift tier', x, { maxLength: 30 });
    s.giftTiers = b.giftTiers.map(String);
  }
  db.save();
  db.log('settings', 'Settings updated');
  res.json(s);
}));

// ---------- Static ----------
app.use('/icons', express.static(path.join(__dirname, 'icons'), { maxAge: '1d' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

db.init();
scheduler.start();
app.listen(PORT, () => {
  console.log(`LiveOps panel on http://localhost:${PORT} – ${db.games().length} game(s)`);
  if (!db.users().length) console.log('No account yet – open the panel and create one (the first account becomes the admin).');
});