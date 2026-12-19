// Accounts for the panel (put this file in src/auth.js):
//   * register / login with username + password (scrypt-hashed)
//   * "Continue with Roblox" (OAuth 2.0 + PKCE, scopes: openid profile)
//   * signed session cookie, per-IP rate limits
//
// .env (all optional):
//   ROBLOX_CLIENT_ID / ROBLOX_CLIENT_SECRET   OAuth app from Creator Hub -> OAuth 2.0 Apps
//   PUBLIC_URL            e.g. https://panel.example.com  (redirect URL = PUBLIC_URL + /auth/roblox/callback)
//   ALLOW_REGISTRATION    "false" closes sign-ups (the very first account is always allowed)
//   ADMIN_PASSWORD        if set, it is the "setup code" needed to create the very first (admin) account
//   SESSION_SECRET        signing secret for sessions (a random one is stored in db.json when empty)
const crypto = require('crypto');
const { promisify } = require('util');
const db = require('./db');
const rbx = require('./roblox');
const mod = require('./moderation');

const scrypt = promisify(crypto.scrypt);
const SESSION_SECONDS = 7 * 24 * 3600;
const SESSION_COOKIE = 'lo_session';
const OAUTH_COOKIE = 'lo_oauth';

const env = (k) => String(process.env[k] || '').trim();
const robloxEnabled = () => !!(env('ROBLOX_CLIENT_ID') && env('ROBLOX_CLIENT_SECRET'));
const registrationOpen = () => !/^(0|false|no|off)$/i.test(env('ALLOW_REGISTRATION') || 'true');
const setupCode = () => env('ADMIN_PASSWORD');
const noUsers = () => db.users().length === 0;

// The authorize page is opened by the browser (always the real site); token + userinfo are server calls
// and follow the same RBX_MOCK convention as roblox.js so they can be tested against a fake server.
const AUTHORIZE_URL = 'https://apis.roblox.com/oauth/v1/authorize';
const OAUTH_API = () => (process.env.RBX_MOCK ? `${process.env.RBX_MOCK}/apis.roblox.com` : 'https://apis.roblox.com') + '/oauth/v1';

// ---------- signed tokens + cookies ----------
const secret = () => env('SESSION_SECRET') || db.secret();
const hmac = (v) => crypto.createHmac('sha256', secret()).update(v).digest('base64url');
function signToken(payload, ttlSeconds) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlSeconds * 1000 })).toString('base64url');
  return `${body}.${hmac(body)}`;
}
function readToken(t) {
  if (!t || typeof t !== 'string') return null;
  const [body, sig] = t.split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(hmac(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
function cookieOf(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}
const isHttps = (req) => req.secure || req.headers['x-forwarded-proto'] === 'https';
// Lax (not Strict) so the cookie also comes back when Roblox redirects the browser to our callback.
function setCookie(req, res, name, value, maxAge) {
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`);
}
const startSession = (req, res, user) => setCookie(req, res, SESSION_COOKIE, signToken({ u: user.id }, SESSION_SECONDS), SESSION_SECONDS);
const endSession = (req, res) => setCookie(req, res, SESSION_COOKIE, '', 0);
const userFromReq = (req) => { const p = readToken(cookieOf(req, SESSION_COOKIE)); return p ? db.userById(p.u) : null; };

// ---------- passwords ----------
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `s1:${salt.toString('hex')}:${key.toString('hex')}`;
}
async function checkPassword(pw, stored) {
  const [v, s, k] = String(stored || '').split(':');
  if (v !== 's1' || !s || !k) return false;
  const key = await scrypt(pw, Buffer.from(s, 'hex'), 64);
  const real = Buffer.from(k, 'hex');
  return key.length === real.length && crypto.timingSafeEqual(key, real);
}
const DUMMY_HASH = hashPassword('not-a-real-password'); // so unknown usernames cost the same time as wrong passwords

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
function validateNew(username, password) {
  if (!USERNAME_RE.test(username)) return 'Username must be 3–20 characters: letters, numbers or _';
  if (!mod.check(username).ok) return 'That username is not allowed';
  if (password.length < 8) return 'Password must be at least 8 characters';
  if (password.length > 200) return 'Password is too long';
  return null;
}
const sameText = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};
function freeUsername(base) {
  let name = String(base || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 20);
  if (!mod.check(name).ok) name = 'player';
  if (name.length < 3) name = (name + 'user').slice(0, 20);
  let out = name, n = 1;
  while (db.userByName(out)) { const suf = String(++n); out = name.slice(0, 20 - suf.length) + suf; }
  return out;
}

const publicUser = (u) => ({
  id: u.id, username: u.username, role: u.role, hasPassword: !!u.passHash,
  roblox: u.roblox ? { id: u.roblox.id, name: u.roblox.name, displayName: u.roblox.displayName || null, avatar: u.roblox.avatar || null } : null,
});

// ---------- rate limit (per IP, in memory) ----------
const hits = new Map();
const WINDOW = 15 * 60e3;
function blocked(req, bucket, max = 10) {
  const e = hits.get(`${bucket}:${req.ip}`);
  return !!e && Date.now() - e.t <= WINDOW && e.n >= max;
}
function hit(req, bucket) {
  const k = `${bucket}:${req.ip}`;
  let e = hits.get(k);
  if (!e || Date.now() - e.t > WINDOW) e = { n: 0, t: Date.now() };
  e.n++; hits.set(k, e);
  if (hits.size > 5000) for (const [key, v] of hits) if (Date.now() - v.t > WINDOW) hits.delete(key);
}
const clearHits = (req, bucket) => hits.delete(`${bucket}:${req.ip}`);

const publicBase = (req) => env('PUBLIC_URL').replace(/\/+$/, '') || `${isHttps(req) ? 'https' : 'http'}://${req.headers.host}`;
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { console.error('[auth]', e); res.status(500).json({ error: 'Something went wrong' }); }
};

function mount(app) {
  // ----- public -----
  app.get('/api/auth/config', (req, res) => res.json({
    firstUser: noUsers(),
    registration: noUsers() || registrationOpen(),
    needsSetupCode: noUsers() && !!setupCode(),
    roblox: robloxEnabled(),
    robloxNeedsAccount: noUsers() && !!setupCode(), // first (admin) account must be created with the setup code
  }));

  app.post('/api/register', wrap(async (req, res) => {
    if (blocked(req, 'register')) return res.status(429).json({ error: 'Too many attempts, wait 15 minutes' });
    hit(req, 'register');
    const b = req.body || {};
    const username = String(b.username || '').trim(), password = String(b.password || '');
    if (!noUsers() && !registrationOpen()) return res.status(403).json({ error: 'Registration is closed on this server' });
    if (noUsers() && setupCode() && !sameText(b.setupCode || '', setupCode())) return res.status(403).json({ error: 'Wrong setup code' });
    const bad = validateNew(username, password);
    if (bad) return res.status(400).json({ error: bad });
    const passHash = await hashPassword(password);
    if (db.userByName(username)) return res.status(409).json({ error: 'That username is taken' });
    const user = db.addUser({ username, passHash });
    startSession(req, res, user);
    console.log(`[auth] account created: ${user.username} (${user.role})`);
    res.json({ user: publicUser(user) });
  }));

  app.post('/api/login', wrap(async (req, res) => {
    if (blocked(req, 'login')) return res.status(429).json({ error: 'Too many attempts, wait 15 minutes' });
    const b = req.body || {};
    const user = db.userByName(String(b.username || '').trim());
    const password = String(b.password || '').slice(0, 200);
    let ok = false;
    if (user && user.passHash) ok = await checkPassword(password, user.passHash);
    else await checkPassword(password, await DUMMY_HASH);
    if (!ok) {
      hit(req, 'login');
      return res.status(401).json({ error: 'Wrong username or password. Accounts created with Roblox must use “Continue with Roblox”.' });
    }
    clearHits(req, 'login');
    startSession(req, res, user);
    res.json({ user: publicUser(user) });
  }));

  app.post('/api/logout', (req, res) => { endSession(req, res); res.json({ ok: true }); });

  // ----- Sign in with Roblox -----
  const back = (req, res, error, ok) => {
    setCookie(req, res, OAUTH_COOKIE, '', 0);
    const q = error ? `?auth_error=${encodeURIComponent(error)}` : ok ? `?auth_ok=${ok}` : '';
    res.redirect('/' + q);
  };

  app.get('/auth/roblox', (req, res) => {
    if (!robloxEnabled()) return back(req, res, 'Roblox sign-in is not set up on this server yet.');
    const me = userFromReq(req);
    const mode = req.query.mode === 'link' ? 'link' : 'login';
    if (mode === 'link' && !me) return back(req, res, 'Log in first, then link your Roblox account.');
    if (mode === 'login' && noUsers() && setupCode()) return back(req, res, 'Create the first account with the setup code, then link Roblox.');
    const state = crypto.randomBytes(16).toString('hex');
    const verifier = crypto.randomBytes(32).toString('base64url');
    setCookie(req, res, OAUTH_COOKIE, signToken({ state, verifier, mode, uid: me?.id || null }, 600), 600);
    const q = new URLSearchParams({
      client_id: env('ROBLOX_CLIENT_ID'),
      redirect_uri: `${publicBase(req)}/auth/roblox/callback`,
      scope: 'openid profile',
      response_type: 'code',
      state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    res.redirect(`${AUTHORIZE_URL}?${q}`);
  });

  app.get('/auth/roblox/callback', async (req, res) => {
    try {
      if (!robloxEnabled()) return back(req, res, 'Roblox sign-in is not set up on this server yet.');
      if (req.query.error) return back(req, res, 'Roblox sign-in was cancelled.');
      const st = readToken(cookieOf(req, OAUTH_COOKIE));
      const state = String(req.query.state || ''), code = String(req.query.code || '');
      if (!st || !code || !state || !sameText(st.state, state)) return back(req, res, 'Sign-in expired. Please try again.');

      const tokRes = await fetch(`${OAUTH_API()}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code, code_verifier: st.verifier,
          client_id: env('ROBLOX_CLIENT_ID'), client_secret: env('ROBLOX_CLIENT_SECRET'),
          redirect_uri: `${publicBase(req)}/auth/roblox/callback`,
        }),
      });
      const tok = await tokRes.json().catch(() => ({}));
      if (!tokRes.ok || !tok.access_token) {
        console.error('[auth] Roblox token exchange failed:', tokRes.status, tok.error_description || tok.error || '');
        return back(req, res, 'Roblox did not accept the sign-in. Check that the redirect URL in your OAuth app matches PUBLIC_URL.');
      }
      const infoRes = await fetch(`${OAUTH_API()}/userinfo`, { headers: { authorization: `Bearer ${tok.access_token}` } });
      const info = await infoRes.json().catch(() => ({}));
      if (!infoRes.ok || !info.sub) return back(req, res, 'Could not read your Roblox profile.');

      const robloxId = String(info.sub);
      const pub = await rbx.findUser(robloxId).catch(() => null); // real username + avatar from the public API
      const profile = {
        id: robloxId,
        name: pub?.name || info.preferred_username || info.nickname || info.name || `user${robloxId}`,
        displayName: pub?.displayName || info.nickname || info.name || null,
        avatar: pub?.avatar || info.picture || null,
      };
      const existing = db.userByRoblox(robloxId);

      if (st.mode === 'link') {
        const me = userFromReq(req);
        if (!me || me.id !== st.uid) return back(req, res, 'Please log in and try again.');
        if (existing && existing.id !== me.id) return back(req, res, 'That Roblox account is already linked to another user.');
        me.roblox = profile; db.save();
        return back(req, res, null, 'linked');
      }
      if (existing) {
        existing.roblox = profile; db.save();
        startSession(req, res, existing);
        return back(req, res);
      }
      // Brand-new account created through Roblox.
      if (noUsers() ? !!setupCode() : !registrationOpen()) {
        return back(req, res, noUsers() ? 'Create the first account with the setup code, then link Roblox.' : 'Registration is closed on this server.');
      }
      const user = db.addUser({ username: freeUsername(profile.name), passHash: null, roblox: profile });
      startSession(req, res, user);
      console.log(`[auth] account created via Roblox: ${user.username} (${user.role})`);
      back(req, res);
    } catch (e) {
      console.error('[auth] Roblox callback', e);
      back(req, res, 'Roblox sign-in failed. Please try again.');
    }
  });

  // ----- everything below /api needs a logged-in user -----
  app.use('/api', (req, res, next) => {
    const user = userFromReq(req);
    if (!user) return res.status(401).json({ error: 'Not logged in' });
    req.user = user;
    next();
  });
  app.get('/api/me', (req, res) => res.json({ user: publicUser(req.user), robloxEnabled: robloxEnabled() }));
}

module.exports = { mount };