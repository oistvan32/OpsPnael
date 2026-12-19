// Tiny JSON-file store with multi-game support. Good enough for one admin panel.
//
// data/db.json = { games: [ { id, name, universeId, placeId, ownerId, groupId?, apiKey?, cookie?, iconUrl?,
//                             settings, sales, countdown, gifts, analytics, log } ],
//                  users: [...], groups: [ { id, name, ownerId, members: [userId], invites: [{ id, userId, at }], createdAt } ] }
//
// Every request / scheduler run executes "as" one game (AsyncLocalStorage), so load() returns the
// state of the current game and the rest of the code does not have to pass a game around.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'db.json');

const GAME_DEFAULTS = {
  settings: {
    playerDataStore: 'PlayerData',
    playerKeyTemplate: 'Player_{userId}',
    giftCatalog: {
      Pet: ['Apollo', 'Shadow Fox', 'Golden Koi'],
      Egg: ['Basic Egg', 'Rare Egg', 'Mythic Egg'],
      Potion: ['Luck Potion', 'Speed Potion'],
      Currency: ['Coins', 'Gems'],
    },
    giftTiers: ['Normal', 'Golden', 'Rainbow'],
  },
  sales: [],
  countdown: {
    enabled: false,
    targetAt: null,
    offsetsMinutes: [1440, 720, 360, 180, 60, 45, 30, 15, 0],
    restoreAfterMinutes: 60,
    uploadIcon: false,
    broadcastInGame: true,
    title: 'UPDATE',
    steps: [],
  },
  gifts: [],
  analytics: { samples: [] },
  log: [],
};
const LEGACY_KEYS = ['settings', 'sales', 'countdown', 'gifts', 'analytics', 'log'];

const als = new AsyncLocalStorage();
let root = null;

const id = () => crypto.randomBytes(6).toString('hex');

function normalizeGame(g) {
  return {
    ...structuredClone(GAME_DEFAULTS),
    ...g,
    settings: { ...GAME_DEFAULTS.settings, ...(g.settings || {}) },
    countdown: { ...GAME_DEFAULTS.countdown, ...(g.countdown || {}) },
    analytics: { samples: [], ...(g.analytics || {}) },
  };
}

// Files that belong to a game (countdown base image).
const baseFileFor = (gameId) => path.join(DATA_DIR, `base-${gameId}.png`);
function adoptLegacyFiles(gameId) {
  const old = path.join(DATA_DIR, 'countdown-base.png');
  if (fs.existsSync(old) && !fs.existsSync(baseFileFor(gameId))) fs.renameSync(old, baseFileFor(gameId));
}

function init() {
  if (root) return root;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let raw = {};
  if (fs.existsSync(FILE)) raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));

  if (Array.isArray(raw.games)) {
    root = { ...raw, users: raw.users || [], games: raw.games.map(normalizeGame) };
  } else {
    // Old single-game file: keep its data and attach it to the first game that gets added.
    const legacy = LEGACY_KEYS.some((k) => raw[k]) ? Object.fromEntries(LEGACY_KEYS.filter((k) => raw[k]).map((k) => [k, raw[k]])) : null;
    root = { games: [], users: raw.users || [], ...(raw.secret ? { secret: raw.secret } : {}) };
    // Nothing is created automatically: games are added from the panel.
    // Data from an old single-game file waits in root.legacy and is attached to the first game you add.
    if (legacy) root.legacy = legacy;
  }
  if (!Array.isArray(root.groups)) root.groups = Array.isArray(raw.groups) ? raw.groups : [];
  for (const g of root.groups) { g.members = g.members || []; g.invites = g.invites || []; }
  save();
  return root;
}

function save() {
  if (!root) return;
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(root, null, 2));
  fs.renameSync(tmp, FILE);
}

const games = () => init().games;
const current = () => als.getStore() || null;
const runAs = (game, fn) => als.run(game, fn);
const DUMMY = normalizeGame({ id: 'none', name: '' });
// State (settings, sales, countdown, ...) of the game this code is running for.
const load = () => { init(); return current() || DUMMY; };

// ---------- Accounts ----------
// root.users = [ { id, username, passHash|null, roblox: {id,name,displayName,avatar}|null, role: 'admin'|'user', createdAt } ]
// The first account becomes the admin and adopts every game that has no owner yet.
const users = () => init().users;
const userById = (uid) => users().find((u) => u.id === uid) || null;
const userByName = (name) => { const n = String(name).toLowerCase(); return users().find((u) => u.username.toLowerCase() === n) || null; };
const userByRoblox = (rid) => users().find((u) => u.roblox && u.roblox.id === String(rid)) || null;
const userByRobloxName = (name) => { const n = String(name).toLowerCase(); return users().find((u) => u.roblox && String(u.roblox.name).toLowerCase() === n) || null; };
function addUser({ username, passHash, roblox }) {
  init();
  const first = root.users.length === 0;
  const u = { id: id(), username, passHash: passHash || null, roblox: roblox || null, role: first ? 'admin' : 'user', createdAt: new Date().toISOString() };
  root.users.push(u);
  if (first) for (const g of root.games) if (!g.ownerId) g.ownerId = u.id;
  save();
  return u;
}
// Games this user OWNS (can edit the connection, delete, share).
const gamesFor = (uid) => init().games.filter((g) => g.ownerId === uid);

// ---------- Groups ----------
// A group has one owner and any number of members. The owner puts some of their games into the group;
// every member can then use those games in the panel (the API key / cookie stay hidden and owner-only).
const groups = () => init().groups;
const groupById = (gid) => groups().find((g) => g.id === gid) || null;
const groupsOf = (uid) => groups().filter((g) => g.ownerId === uid || g.members.includes(uid));
function addGroup({ name, ownerId }) {
  init();
  const g = { id: id(), name, ownerId, members: [], invites: [], createdAt: new Date().toISOString() };
  root.groups.push(g);
  save();
  return g;
}
function removeGroup(gid) {
  init();
  root.groups = root.groups.filter((g) => g.id !== gid);
  for (const g of root.games) if (g.groupId === gid) delete g.groupId;
  save();
}
// Games this user can USE: their own first, then the ones shared with them through a group.
const gamesAccessibleTo = (uid) => [
  ...gamesFor(uid),
  ...init().games.filter((g) => g.ownerId !== uid && g.groupId && groupById(g.groupId)?.members.includes(uid)),
];
// Secret used to sign sessions when SESSION_SECRET is not set (kept in db.json so logins survive restarts).
function secret() {
  init();
  if (!root.secret) { root.secret = crypto.randomBytes(32).toString('hex'); save(); }
  return root.secret;
}
// The server-wide key / cookie from .env may only be used by the admin's games (or games with no owner yet).
const isAdminGame = (g) => !g?.ownerId || userById(g.ownerId)?.role === 'admin';
const keyOf = (g) => g?.apiKey || (isAdminGame(g) ? process.env.ROBLOX_API_KEY : undefined) || undefined;
const cookieOf = (g) => g?.cookie || (isAdminGame(g) ? process.env.ROBLOX_COOKIE : undefined) || undefined;

function addGame({ universeId, placeId, name, iconUrl, apiKey, cookie, ownerId }) {
  init();
  const owner = ownerId ? userById(ownerId) : null;
  const useLegacy = root.legacy && (!owner || owner.role === 'admin');
  const extra = useLegacy ? root.legacy : {};
  const g = normalizeGame({
    id: id(), name: name || `Game ${universeId}`, universeId: String(universeId), placeId: String(placeId || ''),
    iconUrl: iconUrl || null, ...(ownerId ? { ownerId } : {}), ...(apiKey ? { apiKey } : {}), ...(cookie ? { cookie } : {}), ...extra,
  });
  if (useLegacy) { adoptLegacyFiles(g.id); delete root.legacy; }
  root.games.push(g);
  save();
  return g;
}

function removeGame(gameId) {
  init();
  root.games = root.games.filter((g) => g.id !== gameId);
  try { fs.unlinkSync(baseFileFor(gameId)); } catch {}
  save();
}

function log(kind, message, extra) {
  const s = load();
  s.log.unshift({ at: new Date().toISOString(), kind, message, ...(extra ? { extra } : {}) });
  s.log = s.log.slice(0, 500);
  save();
  console.log(`[${s.name ? s.name + ' · ' : ''}${kind}] ${message}`);
}

module.exports = {
  init, load, save, id, log, DATA_DIR, games, current, runAs, addGame, removeGame, baseFileFor,
  users, userById, userByName, userByRoblox, userByRobloxName, addUser, gamesFor, gamesAccessibleTo,
  groups, groupById, groupsOf, addGroup, removeGroup, secret, isAdminGame, keyOf, cookieOf,
};