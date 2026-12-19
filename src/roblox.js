// Thin client for Roblox Open Cloud + a few public (no-auth) web APIs.
// Docs: https://create.roblox.com/docs/cloud/reference
const db = require('./db');
// The key of the game this code is running for (see db.runAs), else the server-wide default key.
const KEY = () => db.keyOf(db.current());

// For local testing you can set RBX_MOCK=http://localhost:4100 and every host is rewritten to
// http://localhost:4100/<hostname>/... so you can run against a fake server.
function url(host, path, query) {
  const base = process.env.RBX_MOCK ? `${process.env.RBX_MOCK}/${host}` : `https://${host}`;
  const u = new URL(base + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  return u.toString();
}

// Which API key permission (Creator Hub → Open Cloud → API Keys → Access permissions) a call needs.
function permissionFor(where) {
  const [method, path = ''] = String(where).split(' ');
  if (/\/data-stores\//.test(path)) {
    if (/:listRevisions$/.test(path)) return 'universe-datastores → "Versions: List" (universe-datastores.versions:list)';
    if (/\/entries\/[^/]+@/.test(path)) return 'universe-datastores → "Versions: Read" (universe-datastores.versions:read)';
    if (method === 'GET' && /\/entries$/.test(path)) return 'universe-datastores → "Entries: List" (universe-datastores.objects:list)';
    if (method === 'GET') return 'universe-datastores → "Entries: Read" (universe-datastores.objects:read)';
    if (method === 'PATCH') return 'universe-datastores → "Entries: Update" and "Entries: Create" (universe-datastores.objects:update / :create)';
    if (method === 'POST') return 'universe-datastores → "Entries: Create" (universe-datastores.objects:create)';
    if (method === 'DELETE') return 'universe-datastores → "Entries: Delete" (universe-datastores.objects:delete)';
  }
  if (/:publishMessage$/.test(path)) return 'universe-messaging-service → "Publish" (universe-messaging-service:publish)';
  if (/\/virtual-events\//.test(path)) return method === 'GET' ? 'universe.event:read' : 'universe.event:write';
  if (/\/developer-products\//.test(path)) return method === 'GET' ? 'developer-product → "Read" (developer-product:read)' : 'developer-product → "Write" (developer-product:write)';
  return null;
}

class RobloxError extends Error {
  constructor(status, body, where) {
    let msg = body;
    try {
      const j = JSON.parse(body);
      msg = j.message || j.errors?.[0]?.message || j.error || body;
    } catch {}
    const missingScope = status === 403 && /scope not authorized|not authorized|permission|insufficient/i.test(String(msg));
    const perm = missingScope ? permissionFor(where) : null;
    const hint = missingScope
      ? ` → The API key works, but it is missing a permission${perm ? `: ${perm}` : ''}. Open Creator Hub → Open Cloud → API Keys → this key → Access permissions, add it for this experience and save (no need to change the key in the panel).`
      : status === 403 && /NotAllowed/.test(String(body))
      ? ' → Roblox refused this action although the key is valid. Check: (1) the API system for this call lists THIS experience, (2) the key owner is allowed to manage events for the experience (if the experience belongs to a GROUP, create the key under that group in Creator Hub, or give the owner a role that can manage events), (3) the key owner account has 2-step verification on and the experience has no event-quota limit reached, (4) the key has no IP restriction that excludes this server.'
      : status === 401 ? ' → The API key is invalid or expired.' : '';
    super(`Roblox ${status} on ${where}: ${String(msg).slice(0, 300)}${hint}`);
    this.status = status;
    this.missingScope = missingScope;
    this.permission = perm;
  }
}

// ---------- Rate limiting towards Roblox ----------
// Open Cloud allows only a few requests per second / minute per key. Everything that uses a key goes
// through ONE queue per key (min. gap between requests) and a 429 answer is retried after Retry-After.
const MIN_GAP_MS = 350;                       // ~3 requests / second
const queues = new Map();                     // key -> promise chain
const lastAt = new Map();                     // key -> time of the last request
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function throttle(key) {
  const prev = queues.get(key) || Promise.resolve();
  const next = prev.then(async () => {
    const wait = (lastAt.get(key) || 0) + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastAt.set(key, Date.now());
  });
  queues.set(key, next.catch(() => {}));
  return next;
}
// MessagingService publish: stay well below Roblox's per-universe limit (default 30 / minute).
const publishTimes = new Map();
const PUBLISH_PER_MIN = Number(process.env.PUBLISH_PER_MIN || 30);
function checkPublishBudget(u) {
  const now = Date.now();
  const arr = (publishTimes.get(u) || []).filter((t) => now - t < 60e3);
  if (arr.length >= PUBLISH_PER_MIN) throw Object.assign(new Error('Too many live-server messages in the last minute, try again shortly'), { status: 429 });
  arr.push(now); publishTimes.set(u, arr);
}

async function call(method, host, path, { query, json, form, headers = {}, auth = 'key', contentType } = {}) {
  const h = { ...headers };
  if (auth === 'key') {
    if (!KEY()) throw new Error('No API key for this game – add one in Settings → Connection (or set ROBLOX_API_KEY in .env)');
    h['x-api-key'] = KEY();
  }
  let body;
  if (json !== undefined) {
    h['content-type'] = contentType || 'application/json';
    body = JSON.stringify(json);
  } else if (form) {
    body = form; // FormData – fetch sets the multipart boundary itself
  }
  let res, text;
  for (let attempt = 0; ; attempt++) {
    if (auth === 'key') await throttle(KEY());
    res = await fetch(url(host, path, query), { method, headers: h, body });
    text = await res.text();
    if (res.status === 429 && attempt < 3) {
      const ra = Number(res.headers.get('retry-after'));
      await sleep(Math.min(30e3, (Number.isFinite(ra) && ra > 0 ? ra : 5 * (attempt + 1)) * 1000));
      continue;
    }
    break;
  }
  if (!res.ok) throw new RobloxError(res.status, text, `${method} ${path}`);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

const API = 'apis.roblox.com';
const enc = encodeURIComponent;

// ---------- Universe / place ----------
const getUniverse = (u) => call('GET', API, `/cloud/v2/universes/${u}`);
const getPlace = (u, p) => call('GET', API, `/cloud/v2/universes/${u}/places/${p}`);
// Experience name/description come from the root place.
const updatePlace = (u, p, fields) =>
  call('PATCH', API, `/cloud/v2/universes/${u}/places/${p}`, {
    query: { updateMask: Object.keys(fields).join(',') },
    json: fields,
  });

// ---------- Live servers ----------
// message must be a string, max 1 KB.
const publishMessage = (u, topic, message) => {
  checkPublishBudget(u);
  return call('POST', API, `/cloud/v2/universes/${u}:publishMessage`, {
    json: { topic, message: typeof message === 'string' ? message : JSON.stringify(message) },
  });
};

const restartServers = (u, opts = {}) =>
  call('POST', API, `/cloud/v2/universes/${u}:restartServers`, { json: opts });

// ---------- Data stores (v2) ----------
const dsPath = (u, ds) => `/cloud/v2/universes/${u}/data-stores/${enc(ds)}/entries`;

async function dsGet(u, ds, key) {
  try {
    const r = await call('GET', API, `${dsPath(u, ds)}/${enc(key)}`);
    return r; // { value, etag, revisionId, ... }
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}
// Create-or-replace. PATCH replaces the WHOLE entry: `users` and `attributes` that are not sent are
// cleared, so pass them through (extra = { users, attributes } from dsGet) when overwriting game data.
// Open Cloud rejects JSON null inside a value ("Value cannot be null"). A Luau table cannot hold nil
// either, so dropping null object fields gives the game exactly the same table. (Array items are kept.)
function stripNulls(v) {
  if (Array.isArray(v)) return v.map(stripNulls);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) out[k] = stripNulls(x);
    return out;
  }
  return v;
}
const dsSet = (u, ds, key, value, extra = {}) => {
  if (value === null || value === undefined) throw Object.assign(new Error('Refusing to write an empty (null) value'), { status: 400 });
  const json = { value: stripNulls(value) };
  if (Array.isArray(extra.users)) json.users = extra.users;
  if (extra.attributes && typeof extra.attributes === 'object') json.attributes = extra.attributes;
  return call('PATCH', API, `${dsPath(u, ds)}/${enc(key)}`, { query: { allowMissing: true }, json });
};
// Version history (Roblox keeps old versions of every entry for 30 days).
async function dsListRevisions(u, ds, key, { pageSize = 25, pageToken } = {}) {
  let r;
  try {
    r = await call('GET', API, `${dsPath(u, ds)}/${enc(key)}:listRevisions`, { query: { maxPageSize: pageSize, pageToken } });
  } catch (e) {
    if (e.status === 404) return { revisions: [], nextPageToken: null, notFound: true }; // store or key does not exist
    throw e;
  }
  const list = r?.dataStoreEntries || r?.revisions || [];
  return {
    revisions: list.map((e) => ({ revisionId: e.revisionId, at: e.revisionCreateTime || e.createTime || null, state: e.state || null })),
    nextPageToken: r?.nextPageToken || null,
  };
}
const dsGetRevision = (u, ds, key, revisionId) => call('GET', API, `${dsPath(u, ds)}/${enc(key)}@${enc(revisionId)}`);
// Every standard data store of the experience (needs universe-datastores.control:list).
async function listDataStores(u) {
  const out = [];
  let pageToken;
  do {
    const r = await call('GET', API, `/cloud/v2/universes/${u}/data-stores`, { query: { maxPageSize: 100, pageToken } });
    for (const s of r?.dataStores || []) if (!s.state || s.state === 'ACTIVE') out.push(s.id || String(s.path || '').split('/').pop());
    pageToken = r?.nextPageToken || undefined;
  } while (pageToken && out.length < 500);
  return out.filter(Boolean);
}
// Create only (fails with 409/400 if the key exists).
const dsCreate = (u, ds, key, value) =>
  call('POST', API, dsPath(u, ds), { query: { id: key }, json: { value: stripNulls(value) } });
async function dsDelete(u, ds, key) {
  try { await call('DELETE', API, `${dsPath(u, ds)}/${enc(key)}`); } catch (e) { if (e.status !== 404) throw e; }
}
const dsList = (u, ds, { filter, pageSize = 100, pageToken } = {}) =>
  call('GET', API, dsPath(u, ds), { query: { filter, maxPageSize: pageSize, pageToken } });

// ---------- Developer products ----------
async function listDevProducts(u) {
  const out = [];
  let pageToken;
  do {
    const r = await call('GET', API, `/developer-products/v2/universes/${u}/developer-products/creator`, {
      query: { pageSize: 50, pageToken },
    });
    out.push(...(r?.developerProducts || []));
    pageToken = r?.nextPageToken || undefined;
  } while (pageToken);
  return out.map(normalizeProduct);
}

// The response shape has changed over time; be tolerant.
function normalizeProduct(p) {
  const price =
    p.priceInformation?.defaultPriceInRobux ??
    p.defaultPriceInRobux ??
    p.priceInRobux ??
    p.price ??
    null;
  return {
    id: String(p.productId ?? p.id ?? p.developerProductId),
    name: p.name ?? p.displayName ?? '(unnamed)',
    price: price === null ? null : Number(price),
    isForSale: p.isForSale ?? true,
    raw: p,
  };
}

async function setDevProductPrice(u, productId, price) {
  const form = new FormData();
  form.set('price', String(Math.max(1, Math.round(price))));
  return call('PATCH', API, `/developer-products/v2/universes/${u}/developer-products/${productId}`, { form });
}

// ---------- Experience events (Events & Updates, virtual-events v3) ----------
const EV = '/virtual-events/v3';
const listEvents = (u) =>
  call('GET', API, `${EV}/universes/${u}/game-events`, {
    query: { pageSize: 50, fields: 'id,title,subtitle,description,startTime,endTime,visibility' },
  });
// Roblox's own example posts plain JSON (application/json), so no special content type is needed.
const createEvent = (u, ev) => call('POST', API, `${EV}/universes/${u}/game-events`, { json: ev });
// Event thumbnail. The Open Cloud reference lists `thumbnails` on events but does not document the
// request shape yet, so this sends the image and then READS THE EVENT BACK to see if Roblox kept it.
async function setEventThumbnail(eventId, jpegBuffer) {
  await call('PATCH', API, `${EV}/game-events/${enc(eventId)}`, {
    json: { thumbnails: [{ image: jpegBuffer.toString('base64') }] },
  });
  const ev = await call('GET', API, `${EV}/game-events/${enc(eventId)}`, { query: { fields: 'id,thumbnails' } }).catch(() => null);
  return { applied: Array.isArray(ev?.thumbnails) && ev.thumbnails.length > 0 };
}
const deleteEvent = (eventId) => call('DELETE', API, `${EV}/game-events/${enc(eventId)}`);

// ---------- Public (no auth) ----------
async function gameStats(u) {
  const [games, votes, icon] = await Promise.all([
    call('GET', 'games.roblox.com', '/v1/games', { auth: 'none', query: { universeIds: u } }).catch(() => null),
    call('GET', 'games.roblox.com', '/v1/games/votes', { auth: 'none', query: { universeIds: u } }).catch(() => null),
    call('GET', 'thumbnails.roblox.com', '/v1/games/icons', {
      auth: 'none', query: { universeIds: u, size: '512x512', format: 'Png', isCircular: false },
    }).catch(() => null),
  ]);
  const g = games?.data?.[0] || {};
  const v = votes?.data?.[0] || {};
  const up = v.upVotes || 0, down = v.downVotes || 0;
  return {
    name: g.name || null,
    playing: g.playing ?? null,
    visits: g.visits ?? null,
    favorites: g.favoritedCount ?? null,
    maxPlayers: g.maxPlayers ?? null,
    updated: g.updated ?? null,
    creator: g.creator?.name ?? null,
    creatorType: g.creator?.type ?? null,
    genre: g.genre ?? null,
    likeRatio: up + down > 0 ? Math.round((up / (up + down)) * 100) : null,
    iconUrl: icon?.data?.[0]?.imageUrl || null,
    rootPlaceId: g.rootPlaceId ?? null,
  };
}

// Screenshots / thumbnails shown on the game page (first one is what most players see).
async function gameThumbnails(u) {
  const r = await call('GET', 'thumbnails.roblox.com', '/v1/games/multiget/thumbnails', {
    auth: 'none', query: { universeIds: u, countPerUniverse: 10, size: '768x432', format: 'Png', isCircular: false },
  }).catch(() => null);
  return (r?.data?.[0]?.thumbnails || []).filter((t) => t.state === 'Completed' && t.imageUrl).map((t) => t.imageUrl);
}

// Place ID -> Universe ID (public, no key needed).
async function universeFromPlace(placeId) {
  const r = await call('GET', API, `/universes/v1/places/${placeId}/universe`, { auth: 'none' }).catch(() => null);
  return r?.universeId ? String(r.universeId) : null;
}

async function findUser(q) {
  q = String(q).trim();
  let user = null;
  if (/^\d+$/.test(q)) {
    user = await call('GET', 'users.roblox.com', `/v1/users/${q}`, { auth: 'none' }).catch(() => null);
  }
  if (!user) {
    const r = await call('POST', 'users.roblox.com', '/v1/usernames/users', {
      auth: 'none', json: { usernames: [q], excludeBannedUsers: false },
    });
    user = r?.data?.[0] || null;
  }
  if (!user) return null;
  const th = await call('GET', 'thumbnails.roblox.com', '/v1/users/avatar-headshot', {
    auth: 'none', query: { userIds: user.id, size: '150x150', format: 'Png' },
  }).catch(() => null);
  return { id: String(user.id), name: user.name, displayName: user.displayName, avatar: th?.data?.[0]?.imageUrl || null };
}

// ---------- Game icon (UNOFFICIAL – cookie auth) ----------
// There is no Open Cloud endpoint for the experience icon yet, so this uses the same web endpoint
// Creator Hub uses. It needs ROBLOX_COOKIE and may break if Roblox changes it.
async function uploadGameIcon(u, pngBuffer) {
  const cookie = db.cookieOf(db.current());
  if (!cookie) throw new Error('No ROBLOSECURITY cookie for this game – cannot upload the game icon');
  const target = url('publish.roblox.com', `/v1/games/${u}/icon`);
  const mk = (csrf) => {
    const form = new FormData();
    form.set('request.files', new Blob([pngBuffer], { type: 'image/png' }), 'icon.png');
    return fetch(target, {
      method: 'POST',
      headers: { cookie: `.ROBLOSECURITY=${cookie}`, ...(csrf ? { 'x-csrf-token': csrf } : {}) },
      body: form,
    });
  };
  let res = await mk();
  if (res.status === 403 && res.headers.get('x-csrf-token')) res = await mk(res.headers.get('x-csrf-token'));
  const text = await res.text();
  if (!res.ok) throw new RobloxError(res.status, text, 'POST publish/v1/games/{id}/icon');
  return text ? JSON.parse(text) : null;
}

module.exports = {
  RobloxError,
  getUniverse, getPlace, updatePlace,
  publishMessage, restartServers,
  dsGet, dsSet, dsCreate, dsDelete, dsList, dsListRevisions, dsGetRevision, listDataStores,
  listDevProducts, setDevProductPrice,
  listEvents, createEvent, deleteEvent, setEventThumbnail,
  gameStats, gameThumbnails, universeFromPlace, findUser,
  uploadGameIcon,
};