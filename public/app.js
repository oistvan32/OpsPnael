// LiveOps Panel – frontend (vanilla JS, no build step)
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const num = (n) => (n == null ? '—' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n));
const toLocalInput = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
const fromLocalInput = (v) => (v ? new Date(v).toISOString() : null);
function rel(iso) {
  const ms = new Date(iso) - Date.now(), a = Math.abs(ms);
  const t = a < 3600e3 ? `${Math.round(a / 60e3)} min` : a < 86400e3 ? `${(a / 3600e3).toFixed(1)} h` : `${(a / 86400e3).toFixed(1)} d`;
  return ms >= 0 ? `in ${t}` : `${t} ago`;
}

let gameId = null; try { gameId = localStorage.getItem('lo_game'); } catch {}
async function api(method, path, body, isForm) {
  const opt = { method, headers: {} };
  if (gameId) opt.headers['x-game'] = gameId;
  if (body !== undefined) {
    if (isForm) opt.body = body;
    else { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  }
  const r = await fetch(path, opt);
  const data = await r.json().catch(() => ({}));
  // Only the panel's own "Not logged in" means the session is gone; Roblox key errors come as code 'roblox_key'.
  if (r.status === 401 && data.code !== 'roblox_key' && !['/api/login', '/api/register'].includes(path)) { showLogin(); throw new Error('Please log in'); }
  if (data.code === 'roblox_key') { showKeyBanner(); throw new Error('The API key of this game is not valid – fix it in Settings → Connection.'); }
  if (data.code === 'roblox_notallowed') { showAccessHelp(data); throw Object.assign(new Error('Roblox refused this action – see the guide that just opened.'), { handled: true }); }
  if (data.code === 'roblox_scope') throw new Error(data.permission
    ? `The API key is missing a permission: ${data.permission}. Add it in Creator Hub → Open Cloud → API Keys.`
    : data.error);
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
// Friendly guide shown instead of Roblox's long "NotAllowed" 403 text.
function showAccessHelp(data) {
  document.getElementById('accessHelp')?.remove();
  const g = (typeof games !== 'undefined' && games.find((x) => x.id === gameId)) || null;
  const uid = g?.universeId;
  const isEvents = data.area === 'events';
  const steps = [
    ['Is the game owned by a group?', 'Create the API key under that group (Creator Hub → the group → Credentials), not on your personal account.'],
    ['Check the key\u2019s permissions', isEvents ? `Under Access permissions add the “Events” API system (universe.event Read + Write) and select this experience${uid ? ` (Universe ${uid})` : ''}.` : (data.permission ? `Add this permission: ${data.permission}, for this experience.` : 'Make sure the API system for this action lists this experience.')],
    ['Check the key owner\u2019s account', 'The account that created the key needs 2-step verification and a role that may manage events / the experience.'],
    ...(isEvents ? [['Event limit reached?', 'Delete old or test events in Creator Hub, then try again.']] : []),
    ['IP restriction on the key?', 'Remove it (or add this server\u2019s IP) under the key\u2019s Security section.'],
  ];
  const el = document.createElement('div');
  el.id = 'accessHelp'; el.className = 'modal'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
  el.innerHTML = `<div class="modal-card cf-card ah-card">
    <div class="cf-icon neutral"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></div>
    <h2 class="h2">Roblox didn\u2019t allow this</h2>
    <p class="muted cf-lead">Your API key is valid, but Roblox refused ${isEvents ? 'to create the event' : 'this action'}. That is decided on Roblox\u2019s side \u2013 check these, usually the first two:</p>
    <ol class="ah-steps">${steps.map(([t, d]) => `<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}</ol>
    <details class="ah-det"><summary>Technical details</summary><pre>${esc(data.error || '')}</pre></details>
    <div class="row cf-actions"><button type="button" class="btn ghost" data-ah="close">Close</button>
      ${uid ? `<a class="btn ghost" target="_blank" rel="noopener" href="https://create.roblox.com/dashboard/creations/experiences/${esc(uid)}/overview">Open experience</a>` : ''}
      <a class="btn primary" target="_blank" rel="noopener" href="https://create.roblox.com/dashboard/credentials">Open Creator Hub</a></div>
  </div>`;
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  el.addEventListener('mousedown', (e) => { if (e.target === el) close(); });
  el.querySelector('[data-ah=close]').onclick = close;
  document.addEventListener('keydown', onKey);
  document.body.appendChild(el);
}
// Banner shown while the selected game's API key is rejected by Roblox, with a shortcut to the fix.
function showKeyBanner() {
  const b = document.getElementById('keyBanner'); if (!b) return;
  const shared = games.find((x) => x.id === gameId)?.shared;
  b.innerHTML = shared
    ? '<span>Roblox rejected the API key of this game. Only the owner of the game can change it.</span>'
    : '<span>Roblox rejected the API key of this game (invalid, expired or missing a permission).</span><button class="btn primary small" id="keyBannerFix">Change API key</button>';
  b.classList.remove('hidden');
  setKeyDot('invalid');
  const fix = document.getElementById('keyBannerFix');
  if (fix) fix.onclick = () => { openTab('settings'); setTimeout(() => $('#cnKey')?.focus(), 50); };
}
const hideKeyBanner = () => document.getElementById('keyBanner')?.classList.add('hidden');
// Dot next to the game name: green = API key connected, red = missing / rejected, amber = missing a permission.
const KEY_DOT = {
  ok: ['ok', 'API key connected'],
  missing: ['bad', 'No API key – add one in Settings → Connection'],
  invalid: ['bad', 'Roblox rejected the API key – fix it in Settings → Connection'],
  limited: ['warn', 'API key works, but is missing a permission'],
  unknown: ['ok', 'API key set (Roblox could not be reached to check it)'],
};
function setKeyDot(status) {
  const d = document.getElementById('keyDot'); if (!d) return;
  const [cls, title] = KEY_DOT[status] || KEY_DOT.missing;
  d.className = `key-dot ${cls}`; d.title = title; d.setAttribute('aria-label', title);
}

let toastT;
function toast(msg, kind = 'ok') {
  const t = $('#toast');
  t.textContent = msg; t.className = `toast show ${kind}`;
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = 'toast'), 4000);
}
// Wrap a button handler: disable while running, toast errors.
function busy(btn, fn) {
  btn.addEventListener('click', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try { await fn(); } catch (err) { if (!err.handled) toast(err.message, 'bad'); } finally { btn.disabled = false; }
  });
}

// ---------------- Auth (register / sign in / Roblox) ----------------
let me = null, robloxOn = false, authCfg = {}, authMode = 'login';
// Messages Roblox sign-in leaves in the URL (?auth_error=… / ?auth_ok=linked)
const urlp = new URLSearchParams(location.search);
let pendingAuthError = urlp.get('auth_error'), pendingAuthOk = urlp.get('auth_ok');
if (pendingAuthError || pendingAuthOk) history.replaceState(null, '', location.pathname);

const authErr = (m) => { $('#loginErr').textContent = m || ''; };
function setAuthMode(mode) {
  authMode = mode;
  document.querySelectorAll('#authTabs button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#loginForm').classList.toggle('hidden', mode !== 'login');
  $('#registerForm').classList.toggle('hidden', mode !== 'register');
  $('#authLead').textContent = mode === 'login' ? 'Sign in to manage your experience.'
    : authCfg.firstUser ? 'Create the first account – it becomes the admin.' : 'Create an account to manage your own games.';
  authErr('');
  (mode === 'login' ? $('#liUser') : $('#rgUser')).focus();
}
async function showLogin() {
  $('#app').classList.add('hidden'); $('#login').classList.remove('hidden');
  try { authCfg = await (await fetch('/api/auth/config')).json(); } catch { authCfg = {}; }
  $('#authTabs').classList.toggle('hidden', !authCfg.registration);
  $('#rgCode').classList.toggle('hidden', !authCfg.needsSetupCode);
  $('#rgCode').required = !!authCfg.needsSetupCode;
  const rbOk = !!authCfg.roblox && !authCfg.robloxNeedsAccount;
  $('#robloxBtn').classList.toggle('disabled', !rbOk);
  $('#robloxBtn').setAttribute('aria-disabled', String(!rbOk));
  $('#robloxHint').classList.toggle('hidden', rbOk);
  $('#robloxHint').textContent = !authCfg.roblox
    ? 'Roblox sign-in is not set up on this server yet (needs ROBLOX_CLIENT_ID and ROBLOX_CLIENT_SECRET).'
    : 'Create the first account with the setup code, then link Roblox from the sidebar.';
  setAuthMode(authCfg.firstUser ? 'register' : (authCfg.registration ? authMode : 'login'));
  if (pendingAuthError) { authErr(pendingAuthError); pendingAuthError = null; }
}
document.querySelectorAll('#authTabs button').forEach((b) => b.addEventListener('click', () => setAuthMode(b.dataset.mode)));
$('#robloxBtn').addEventListener('click', (e) => { if ($('#robloxBtn').classList.contains('disabled')) e.preventDefault(); });

async function submitAuth(e, path, body) {
  e.preventDefault(); authErr('');
  const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
  try { await api('POST', path, body); location.reload(); } // reload = start clean as the new user
  catch (err) { authErr(err.message); btn.disabled = false; }
}
$('#loginForm').addEventListener('submit', (e) => submitAuth(e, '/api/login', { username: $('#liUser').value, password: $('#liPw').value }));
$('#registerForm').addEventListener('submit', (e) => {
  if ($('#rgPw').value !== $('#rgPw2').value) { e.preventDefault(); return authErr('Passwords do not match'); }
  submitAuth(e, '/api/register', { username: $('#rgUser').value, password: $('#rgPw').value, setupCode: $('#rgCode').value });
});
$('#logout').addEventListener('click', async () => { try { await api('POST', '/api/logout'); } catch {} location.reload(); });
$('#linkRoblox').addEventListener('click', () => { location.href = '/auth/roblox?mode=link'; });

function renderMe() {
  if (!me) return;
  document.body.classList.toggle('is-admin', me.role === 'admin');
  const rb = me.roblox;
  $('#meName').textContent = me.username;
  $('#meSub').textContent = rb ? `Roblox · @${rb.name}` : 'No Roblox account linked';
  $('#meAv').innerHTML = rb?.avatar ? `<img src="${esc(rb.avatar)}" alt="">` : esc(me.username.slice(0, 1).toUpperCase());
  $('#linkRoblox').classList.toggle('hidden', !!rb || !robloxOn);
}

// ---------------- Confirm dialog ----------------
// confirmDialog({ title, lead, game, items:[{kind:'del'|'keep', text}], confirmLabel, danger, icon:'trash'|'restart'|'warn'|'undo', onConfirm })
// Resolves true once onConfirm() succeeded, false when cancelled. If onConfirm throws, the error is
// shown inside the dialog and it stays open so the user can retry or cancel.
const CF_ICONS = {
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  restart: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>',
  warn: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
};
function confirmDialog({ title, lead = '', game, items = [], confirmLabel = 'Confirm', danger = true, icon = 'trash', onConfirm }) {
  return new Promise((resolve) => {
    const m = $('#confirmModal'), ok = $('#cfOk'), cancel = $('#cfCancel');
    $('#cfTitle').textContent = title;
    $('#cfLead').textContent = lead;
    $('#cfLead').classList.toggle('hidden', !lead);
    $('#cfErr').textContent = '';
    $('#cfIcon').classList.toggle('neutral', !danger);
    $('#cfIcon').innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${CF_ICONS[icon] || CF_ICONS.trash}</svg>`;
    ok.className = `btn ${danger ? 'danger' : 'primary'}`;
    ok.textContent = confirmLabel; ok.disabled = false; cancel.disabled = false;
    const gEl = $('#cfGame');
    gEl.classList.toggle('hidden', !game);
    if (game) gEl.innerHTML = `${game.iconUrl ? `<img src="${esc(game.iconUrl)}" alt="">` : '<img alt="">'}
      <div style="min-width:0"><div class="n">${esc(game.name)}</div><div class="st">Universe ${esc(game.universeId)}</div></div>`;
    $('#cfList').innerHTML = items.map((i) => `<li class="${i.kind === 'keep' ? 'keep' : 'del'}">${esc(i.text)}</li>`).join('');

    let working = false;
    const close = (result) => {
      m.classList.add('hidden');
      document.removeEventListener('keydown', onKey);
      ok.onclick = cancel.onclick = m.onmousedown = null;
      resolve(result);
    };
    const onKey = (e) => { if (e.key === 'Escape' && !working) close(false); };
    document.addEventListener('keydown', onKey);
    cancel.onclick = () => { if (!working) close(false); };
    m.onmousedown = (e) => { if (e.target === m && !working) close(false); };
    ok.onclick = async () => {
      if (working) return;
      working = true; ok.disabled = cancel.disabled = true; ok.textContent = 'Working…'; $('#cfErr').textContent = '';
      try { if (onConfirm) await onConfirm(); close(true); }
      catch (e) { working = false; ok.disabled = cancel.disabled = false; ok.textContent = confirmLabel; $('#cfErr').textContent = e.message || 'Something went wrong'; }
    };
    m.classList.remove('hidden');
    cancel.focus(); // safe default: Enter does not delete anything
  });
}

// Removing a game (used by the sidebar ✕ and by Settings → Connection)
async function askRemoveGame(g) {
  if (!g) return;
  const ok = await confirmDialog({
    title: 'Remove this game?',
    lead: 'It will disappear from the panel. This cannot be undone.',
    game: g,
    items: [
      { kind: 'del', text: 'Countdown and its scheduled steps' },
      { kind: 'del', text: 'Sales, gift history and analytics stored here' },
      { kind: 'del', text: 'The API key / cookie saved for this game' },
      { kind: 'keep', text: 'The game itself on Roblox is not touched' },
    ],
    confirmLabel: 'Remove game',
    onConfirm: () => api('DELETE', `/api/games/${g.id}`),
  });
  if (!ok) return;
  if (g.id === gameId) {
    try { localStorage.removeItem('lo_game'); localStorage.setItem('lo_tab', 'overview'); } catch {}
    location.reload();
  } else {
    toast(`Removed ${g.name}`);
    await loadGames();
  }
}

// ---------------- Games (sidebar + add dialog) ----------------
let games = [];
function renderGameList() {
  $('#gameList').innerHTML = games.map((g) => {
    const up = g.updateAt && new Date(g.updateAt) > Date.now();
    return `<div class="game-mini pick ${g.id === gameId ? 'active' : ''}" data-g="${esc(g.id)}">
      ${g.iconUrl ? `<img src="${esc(g.iconUrl)}" alt="">` : '<img alt="">'}
      <div class="grow"><div class="n">${esc(g.name)}</div><div class="st"><i class="dot ${up ? 'on' : ''}"></i>${up ? 'Update in ' + leftShort(g.updateAt) : 'No update planned'}</div>
        ${g.shared ? `<div class="st shared-by" title="${esc(`Shared via “${g.groupName || 'a group'}”`)}">Shared by ${esc(g.ownerName || 'another user')}</div>` : ''}</div>
      ${g.shared ? '' : `<button class="game-x" data-del="${esc(g.id)}" title="Remove this game from the panel">✕</button>`}</div>`;
  }).join('');
  document.querySelectorAll('[data-del]').forEach((el) => el.addEventListener('click', (ev) => {
    ev.stopPropagation();
    askRemoveGame(games.find((x) => x.id === el.dataset.del));
  }));
  document.querySelectorAll('[data-g]').forEach((el) => el.addEventListener('click', () => {
    if (el.dataset.g === gameId) return;
    try { localStorage.setItem('lo_game', el.dataset.g); } catch {}
    location.reload(); // simplest way to reset every tab to the other game
  }));
}
async function loadGames() {
  games = await api('GET', '/api/games');
  if (!games.some((g) => g.id === gameId)) { gameId = games[0]?.id || null; try { gameId ? localStorage.setItem('lo_game', gameId) : localStorage.removeItem('lo_game'); } catch {} }
  renderGameList();
}
function openAddGame(first) {
  $('#addGameForm').reset(); $('#agErr').textContent = '';
  $('#agTitle').textContent = first ? 'Add your first game' : 'Add a game';
  $('#agCancel').classList.toggle('hidden', !!first);
  $('#agInvites').classList.toggle('hidden', !first);
  $('#addGameModal').classList.remove('hidden'); $('#agGame').focus();
}
$('#addGameBtn').addEventListener('click', () => openAddGame(false));
$('#agCancel').addEventListener('click', () => $('#addGameModal').classList.add('hidden'));
$('#addGameForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#agSubmit'); btn.disabled = true; $('#agErr').textContent = '';
  try {
    const r = await api('POST', '/api/games', {
      game: $('#agGame').value, apiKey: $('#agKey').value, universeId: $('#agUniverse').value, placeId: $('#agPlace').value, cookie: $('#agCookie').value,
    });
    try { localStorage.setItem('lo_game', r.game.id); localStorage.setItem('lo_tab', r.warning ? 'settings' : 'overview'); if (r.warning) sessionStorage.setItem('lo_warn', r.warning); } catch {}
    location.reload();
  } catch (err) { $('#agErr').textContent = err.message; btn.disabled = false; }
});

// ---------------- Tabs ----------------
const loaders = {};
function openTab(name) {
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
  document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== name));
  try { localStorage.setItem('lo_tab', name); } catch {}
  loaders[name]?.().catch((e) => toast(e.message, 'bad'));
}
document.querySelectorAll('#nav a').forEach((a) => a.addEventListener('click', () => openTab(a.dataset.tab)));

// ---------------- Header / overview ----------------
let settings = null, lastStats = null;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
const TZ_CITY = TZ.split('/').pop().replace(/_/g, ' ');
function leftShort(iso) {
  const m = Math.round((new Date(iso) - Date.now()) / 60e3);
  if (m <= 0) return 'now';
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h${m % 60 ? ' ' + (m % 60) + 'm' : ''}`;
  return `${Math.floor(m / 1440)}d${Math.floor((m % 1440) / 60) ? ' ' + Math.floor((m % 1440) / 60) + 'h' : ''}`;
}
function renderHeader(stats, cfg, cd) {
  const s = stats || {}; lastStats = s;
  const icon = s.iconUrl ? `<img src="${esc(s.iconUrl)}" alt="">` : '<img alt="">';
  $('#topHeader').innerHTML = `${icon}
    <div><h1><span>${esc(s.name || 'Your experience')}</span><i id="keyDot" role="img"></i></h1>
      <div class="meta">${s.creatorType === 'Group' ? '<span>Group game</span>' : s.creator ? `<span>by ${esc(s.creator)}</span>` : ''}
      <span><b>${num(s.playing)}</b> playing</span><span><b>${s.likeRatio ?? '—'}%</b> liked</span>
      <span><b>${num(s.visits)}</b> visits</span><span class="cloud">Running in the cloud</span>
      ${cfg.hasKey ? '' : '<span class="tag bad">API key missing</span>'}</div></div>`;
  setKeyDot(cfg.keyStatus || (cfg.hasKey ? 'ok' : 'missing'));
}
const logHtml = (rows) => rows.map((l) =>
  `<div class="logline"><span class="muted">${fmt(l.at)}</span><span class="k">${esc(l.kind)}</span><span>${esc(l.message)}</span></div>`).join('') || '<p class="muted">Nothing yet.</p>';

loaders.overview = async () => {
  const o = await api('GET', '/api/overview');
  renderHeader(o.stats, o.config, o.countdown);
  const cd = o.countdown;
  $('#ovCards').innerHTML = [
    ['Playing now', num(o.stats?.playing)],
    ['Liked', o.stats?.likeRatio != null ? o.stats.likeRatio + '%' : '—'],
    ['Visits', num(o.stats?.visits)],
    ['Active sales', o.activeSales + (o.plannedSales ? ` <span class="tag info">+${o.plannedSales} planned</span>` : '')],
    ['Countdown', cd ? `${cd.next ? esc(cd.next.label) + ' <span class="small muted">' + rel(cd.next.at) + '</span>' : 'running'}` : 'off'],
    ['Gifts sent', o.giftsSent],
  ].map(([l, v]) => `<div class="card"><div class="stat-l">${l}</div><div class="stat">${v}</div></div>`).join('');
  $('#ovLog').innerHTML = logHtml(o.log);
};

// ---------------- Analytics ----------------
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const hhmm = (iso, long) => new Date(iso).toLocaleString(undefined, long ? { dateStyle: 'medium', timeStyle: 'short' } : { hour: '2-digit', minute: '2-digit' });
const dayLbl = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// Minimal canvas chart: kind = 'line' | 'bar'. pts = [{ t, v }]
function drawChart(canvas, pts, { kind = 'line', color = cssVar('--accent2'), range = '24h', unit = '' } = {}) {
  const wrap = canvas.parentElement;
  wrap.querySelector('.chart-tip')?.remove();
  const dpr = window.devicePixelRatio || 1;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  g.font = '11.5px system-ui, sans-serif';
  if (pts.length < 2) {
    g.fillStyle = cssVar('--muted'); g.textAlign = 'center';
    g.fillText('Collecting data… check back in a few minutes.', W / 2, H / 2);
    canvas.onmousemove = canvas.onmouseleave = null;
    return;
  }
  const L = 44, R = 10, T = 10, B = 24, w = W - L - R, h = H - T - B;
  let max = Math.max(...pts.map((p) => p.v)), min = kind === 'bar' ? 0 : Math.min(...pts.map((p) => p.v));
  if (max === min) { max += 1; if (kind !== 'bar') min = Math.max(0, min - 1); }
  const pad = (max - min) * 0.08; max += pad; if (kind !== 'bar') min = Math.max(0, min - pad);
  const t0 = new Date(pts[0].t).getTime(), t1 = new Date(pts.at(-1).t).getTime();
  const X = (i) => L + (kind === 'bar' ? ((i + 0.5) / pts.length) * w : ((new Date(pts[i].t).getTime() - t0) / (t1 - t0 || 1)) * w);
  const Y = (v) => T + h - ((v - min) / (max - min)) * h;

  // grid + y labels
  g.strokeStyle = cssVar('--line'); g.fillStyle = cssVar('--muted'); g.lineWidth = 1; g.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const v = min + ((max - min) * i) / 4, y = Y(v);
    g.beginPath(); g.moveTo(L, y); g.lineTo(W - R, y); g.stroke();
    g.fillText(num(Math.round(v)), L - 6, y + 4);
  }
  // x labels
  g.textAlign = 'center';
  for (let i = 0; i <= 4; i++) {
    const idx = Math.round(((pts.length - 1) * i) / 4);
    g.fillText(range === '24h' ? hhmm(pts[idx].t) : dayLbl(pts[idx].t), Math.min(W - 24, Math.max(L + 14, X(idx))), H - 6);
  }
  if (kind === 'bar') {
    const bw = Math.max(1, (w / pts.length) * 0.75);
    g.fillStyle = color;
    pts.forEach((p, i) => { const y = Y(p.v); g.fillRect(X(i) - bw / 2, y, bw, T + h - y); });
  } else {
    const grad = g.createLinearGradient(0, T, 0, T + h);
    grad.addColorStop(0, color + '55'); grad.addColorStop(1, color + '00');
    g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(i), Y(p.v)) : g.moveTo(X(i), Y(p.v))));
    g.lineTo(X(pts.length - 1), T + h); g.lineTo(X(0), T + h); g.closePath(); g.fillStyle = grad; g.fill();
    g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(i), Y(p.v)) : g.moveTo(X(i), Y(p.v))));
    g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
  }

  // hover tooltip
  const tip = document.createElement('div'); tip.className = 'chart-tip'; tip.style.display = 'none'; wrap.appendChild(tip);
  canvas.onmousemove = (e) => {
    const x = e.clientX - canvas.getBoundingClientRect().left;
    let best = 0, bd = Infinity;
    pts.forEach((p, i) => { const d = Math.abs(X(i) - x); if (d < bd) { bd = d; best = i; } });
    const p = pts[best];
    tip.style.display = 'block'; tip.style.left = X(best) + 'px'; tip.style.top = Math.max(24, Y(p.v)) + 'px';
    tip.innerHTML = `<b>${num(p.v)}${unit}</b> <span class="muted">${hhmm(p.t, true)}</span>`;
  };
  canvas.onmouseleave = () => { tip.style.display = 'none'; };
}

let anRange = '24h', anData = null;
function renderAnalytics() {
  const d = anData; if (!d) return;
  const s = d.summary;
  $('#anCards').innerHTML = s ? [
    ['Online now', num(s.current)],
    ['Average', num(s.avg)],
    ['Peak', `${num(s.peak)}<span class="small muted">${hhmm(s.peakAt, true)}</span>`],
    ['New visits', s.visitsGained == null ? '—' : '+' + num(s.visitsGained)],
    ['New favorites', s.favoritesGained == null ? '—' : (s.favoritesGained >= 0 ? '+' : '') + num(s.favoritesGained)],
    ['Liked', s.likeRatio != null ? s.likeRatio + '%' : '—'],
  ].map(([l, v]) => `<div class="card"><div class="stat-l">${l}</div><div class="stat">${v}</div></div>`).join('')
    : '<div class="card"><p class="muted" style="margin:0">No data yet – the first sample is taken within a few minutes after the server starts.</p></div>';

  const P = d.points;
  drawChart($('#anCcu'), P.map((p) => ({ t: p.t, v: p.playing })), { range: d.range, color: cssVar('--accent2') });
  // visits are cumulative → show the increase per bucket
  const vis = P.map((p, i) => ({ t: p.t, v: i && p.visits != null && P[i - 1].visits != null ? Math.max(0, p.visits - P[i - 1].visits) : 0 })).slice(1);
  drawChart($('#anVisits'), vis, { kind: 'bar', range: d.range, color: cssVar('--ok') });
  drawChart($('#anFavs'), P.filter((p) => p.favorites != null).map((p) => ({ t: p.t, v: p.favorites })), { range: d.range, color: cssVar('--warn') });
  $('#anNote').textContent = d.since ? `${d.totalSamples} samples recorded since ${hhmm(d.since, true)} (every 5 min). Data is only collected while the panel server is running.` : '';
}
loaders.analytics = async () => { anData = await api('GET', `/api/analytics?range=${anRange}`); renderAnalytics(); };
document.querySelectorAll('#anRanges .chip').forEach((c) => c.addEventListener('click', () => {
  anRange = c.dataset.r;
  document.querySelectorAll('#anRanges .chip').forEach((x) => x.classList.toggle('on', x === c));
  loaders.analytics().catch((e) => toast(e.message, 'bad'));
}));
window.addEventListener('resize', () => { if (!$('[data-panel="analytics"]').classList.contains('hidden')) renderAnalytics(); });

// ---------------- Countdown ----------------
let cdState = null;
// <img> requests cannot carry the x-game header, so the selected game goes into the URL.
let imgVer = Date.now(); // bumped when the base image changes, so the browser never shows an old render
const gq = () => `game=${encodeURIComponent(gameId || '')}&v=${imgVer}`;
const cdImg = (label, title, style) => `/api/countdown/preview.png?label=${encodeURIComponent(label)}&title=${encodeURIComponent(title || '')}${style ? `&style=${encodeURIComponent(JSON.stringify(style))}` : ''}&${gq()}`;
let cdPrevShown = null; // label of the step shown on the right
// The big preview is drawn in the browser (same layout as src/icon.js), so every change shows instantly.
// The server still renders the real icons that get uploaded.
const CD_SIZE = 512;
const cdCanvas = document.createElement('canvas'); cdCanvas.width = cdCanvas.height = CD_SIZE;
let cdBase = { key: null, img: null }, cdWait; // cdWait: undefined = not loaded, null = no file, else trimmed canvas
const loadImg = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
async function cdAssets() {
  const key = `${gameId}|${imgVer}`;
  if (cdBase.key !== key) { cdBase = { key, img: await loadImg(`/api/countdown/base.png?${gq()}`) }; }
  if (cdWait === undefined) {
    try {
      const i = await loadImg('/icons/WaitingIcon.png?v=' + Date.now());
      const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(i, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      let l = c.width, t = c.height, r = -1, b = -1;
      for (let y = 0; y < c.height; y++) for (let xx = 0; xx < c.width; xx++) if (d[(y * c.width + xx) * 4 + 3] > 8) { if (xx < l) l = xx; if (xx > r) r = xx; if (y < t) t = y; if (y > b) b = y; }
      if (r < 0) cdWait = null;
      else { const o = document.createElement('canvas'); o.width = r - l + 1; o.height = b - t + 1; o.getContext('2d').drawImage(c, -l, -t); cdWait = o; }
    } catch { cdWait = null; }
  }
}
function cdDraw(label, title, style) {
  const S = CD_SIZE, ctx = cdCanvas.getContext('2d');
  ctx.clearRect(0, 0, S, S);
  const bi = cdBase.img, sc = Math.max(S / bi.naturalWidth, S / bi.naturalHeight);
  ctx.drawImage(bi, (S - bi.naturalWidth * sc) / 2, (S - bi.naturalHeight * sc) / 2, bi.naturalWidth * sc, bi.naturalHeight * sc);
  const g = ctx.createLinearGradient(0, 0, 0, S); g.addColorStop(0.35, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.75)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  const hasTitle = !!String(title || '').trim() && style.title.enabled !== false;
  const dyH = hasTitle ? 0 : 30, dyL = hasTitle ? 0 : 16; // same shift as NO_TITLE_SHIFT in src/icon.js
  if (cdWait) {
    const k = Math.min(190 / cdWait.width, 240 / cdWait.height), w = Math.round(cdWait.width * k), h = Math.round(cdWait.height * k);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.75)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 4;
    ctx.drawImage(cdWait, Math.round((S - w) / 2), 62 + dyH + Math.round((240 - h) / 2), w, h); ctx.restore();
  }
  const text = (str, size, y, p) => {
    // shrink until the text (with its outline) leaves 40px free on both sides – same rule as src/icon.js
    const maxW = S - 2 * 40, font = (z) => `900 ${z}px "Arial Black", Arial, Helvetica, sans-serif`;
    ctx.font = font(size);
    const w = ctx.measureText(str).width + (p.stroke ? p.strokeWidth : 0);
    if (w > maxW) { size = Math.max(20, Math.floor(size * maxW / w)); ctx.font = font(size); }
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    if (p.stroke) { ctx.lineJoin = 'round'; ctx.lineWidth = p.strokeWidth; ctx.strokeStyle = p.strokeColor; ctx.strokeText(str, S / 2, y); }
    ctx.fillStyle = p.color; ctx.fillText(str, S / 2, y);
  };
  if (hasTitle) text(title, 34, S - 150, style.title);
  text(label, label.length <= 5 ? 110 : label.length <= 8 ? 88 : 70, S - 48 - dyL, style.label);
  return cdCanvas.toDataURL('image/png');
}
let cdDrawing = false, cdDrawAgain = false;
async function refreshPreview(label) {
  if (label) cdPrevShown = label;
  const lab = String(label || cdPrevShown || $('#cdPrevLabel').value || '12 HOURS').toUpperCase().slice(0, 16);
  const title = $('#cdTitle').value.slice(0, 24), style = readStyle() || cdDefaultStyle;
  if (!style) { $('#cdPreview').src = cdImg(lab, title) + `&t=${Date.now()}`; return; }
  if (cdDrawing) { cdDrawAgain = true; return; }
  cdDrawing = true;
  try { await cdAssets(); $('#cdPreview').src = cdDraw(lab, title, style); }
  catch { $('#cdPreview').src = cdImg(lab, title, style) + `&t=${Date.now()}`; }
  finally { cdDrawing = false; if (cdDrawAgain) { cdDrawAgain = false; refreshPreview(); } }
}
$('#cdTitle').addEventListener('input', () => refreshPreview());
$('#cdPrevLabel').addEventListener('input', () => { cdPrevShown = null; refreshPreview($('#cdPrevLabel').value); });

// ----- Text style editor (title + time: colour, outline on/off, outline colour, outline size) -----
let cdStyle = null, cdDefaultStyle = null;
const stylePart = (p) => document.querySelector(`#cdStyle [data-part="${p}"]`);
function writeStyle(style) {
  cdStyle = structuredClone(style);
  for (const p of ['title', 'label']) {
    const el = stylePart(p), s = style[p];
    const en = el.querySelector('[data-f="enabled"]'); if (en) en.checked = s.enabled !== false;
    el.querySelector('[data-f="color"]').value = s.color;
    el.querySelector('[data-f="stroke"]').checked = !!s.stroke;
    el.querySelector('[data-f="strokeColor"]').value = s.strokeColor;
    el.querySelector('[data-f="strokeWidth"]').value = s.strokeWidth;
  }
  paintStyleUi();
}
function readStyle() {
  if (!cdStyle) return null;
  const out = {};
  for (const p of ['title', 'label']) {
    const el = stylePart(p);
    const en = el.querySelector('[data-f="enabled"]');
    out[p] = {
      ...(en ? { enabled: en.checked } : {}),
      color: el.querySelector('[data-f="color"]').value,
      stroke: el.querySelector('[data-f="stroke"]').checked,
      strokeColor: el.querySelector('[data-f="strokeColor"]').value,
      strokeWidth: Number(el.querySelector('[data-f="strokeWidth"]').value),
    };
  }
  return out;
}
function paintStyleUi() {
  const st = readStyle(); if (!st) return;
  for (const p of ['title', 'label']) {
    const el = stylePart(p), s = st[p];
    el.querySelector('[data-out]').textContent = `${s.strokeWidth}px`;
    for (const f of ['color', 'strokeColor']) {
      const b = el.querySelector(`[data-swatch="${f}"]`);
      b.querySelector('i').style.background = s[f]; b.querySelector('span').textContent = s[f].toUpperCase();
    }
    el.querySelector('.ts-stroke').classList.toggle('off', !s.stroke);
    if (p === 'title') { el.querySelector('.ts-body').classList.toggle('off', s.enabled === false); el.querySelector('[data-sample]').classList.toggle('off', s.enabled === false); $('#cdTitle').closest('label').classList.toggle('ts-dim', s.enabled === false); }
    const sm = el.querySelector('[data-sample]');
    sm.style.color = s.color;
    sm.style.webkitTextStroke = s.stroke ? `${Math.max(1, s.strokeWidth / 4)}px ${s.strokeColor}` : '0';
  }
}
let styleT;
function onStyleInput() {
  paintStyleUi();
  refreshPreview();
  clearTimeout(styleT);
  styleT = setTimeout(async () => {
    try { cdStyle = await api('PUT', '/api/countdown/style', { style: readStyle() }); if (cdState) cdState.style = cdStyle; } catch (e) { toast(e.message, 'bad'); }
  }, 350);
}
document.querySelectorAll('#cdStyle [data-f]').forEach((el) => el.addEventListener('input', onStyleInput));
document.querySelectorAll('#cdStyle [data-swatch]').forEach((b) => b.addEventListener('click', () => {
  const input = b.parentNode.querySelector(`[data-f="${b.dataset.swatch}"]`);
  colorPicker.open(b, input.value, (hex) => { input.value = hex; onStyleInput(); });
}));
$('#cdStyleReset').addEventListener('click', () => { if (cdDefaultStyle) { writeStyle(cdDefaultStyle); onStyleInput(); } });
const clockText = (ms) => { const t = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((x) => String(x).padStart(2, '0')).join(':'); };
function tickClock() {
  const el = $('#cdClock'); if (!el) return;
  const cd = cdState;
  if (!cd?.enabled || !cd.targetAt) { el.textContent = '--:--:--'; $('#cdBar').style.width = '0'; return; }
  const ms = new Date(cd.targetAt) - Date.now();
  el.textContent = ms > 0 ? clockText(ms) : 'LIVE!';
  const t0 = new Date(cd.steps?.[0]?.at || Date.now()).getTime(), t1 = new Date(cd.targetAt).getTime();
  $('#cdBar').style.width = (ms <= 0 ? 100 : Math.min(100, Math.max(0, ((Date.now() - t0) / (t1 - t0 || 1)) * 100))) + '%';
}
setInterval(tickClock, 1000);
let cdFirst = true;
loaders.countdown = async () => {
  const cd = await api('GET', '/api/countdown'); cdState = cd;
  $('#cdTarget').value = cd.targetAt ? toLocalInput(cd.targetAt) : toLocalInput(Date.now() + 24 * 3600e3);
  $('#cdTitle').value = cd.title || '';
  cdDefaultStyle = cd.defaultStyle; writeStyle(cd.style);
  $('#cdOffsets').value = (cd.offsetsMinutes || []).join(',');
  $('#cdRestore').value = cd.restoreAfterMinutes ?? 60;
  $('#cdUpload').checked = !!cd.uploadIcon;
  $('#cdBroadcast').checked = !!cd.broadcastInGame;
  if (cdFirst) { $('#cdSetup').open = !cd.enabled; cdFirst = false; }
  $('#cdNote').innerHTML = [
    cd.hasBase ? '' : 'Upload a base image in Setup first',
    cd.hasCookie ? '' : 'Icon upload off (no ROBLOX_COOKIE)',
  ].filter(Boolean).join(' · ');

  const steps = cd.steps || [];
  let live = -1; if (cd.enabled) steps.forEach((x, i) => { if (x.kind === 'icon' && x.status === 'done') live = i; });
  $('#cdSteps').innerHTML = steps.map((x, i) => {
    const st = x.status === 'done' ? (i === live ? 'live' : 'done') : x.status === 'pending' ? 'upcoming' : x.status;
    const text = { live: 'Live', done: 'Done', upcoming: 'Upcoming', skipped: 'Skipped', error: 'Error' }[st] || st;
    const img = x.kind === 'restore' ? `/api/countdown/base.png?${gq()}` : cdImg(x.label, cd.title, cd.style);
    return `<div class="step ${st === 'live' ? 'live' : ''}"><img src="${img}" loading="lazy" alt="">
      <div class="grow"><div class="t">${esc(x.label)}</div><div class="s">${new Date(x.at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>${x.error ? `<div class="err-t">${esc(x.error)}</div>` : ''}</div>
      <div class="right">${x.status !== 'done' ? `<button class="btn ghost small" data-run="${i}">Run now</button>` : ''}<span class="pill ${st}">${text}</span></div></div>`;
  }).join('') || '<p class="muted">Arm the countdown in Setup to generate the steps.</p>';
  document.querySelectorAll('[data-run]').forEach((b) => busy(b, async () => {
    await api('POST', `/api/countdown/steps/${b.dataset.run}/run`); toast('Step executed'); loaders.countdown();
  }));

  // Right column: what players see + big clock
  const shown = live >= 0 ? steps[live].label : steps.find((x) => x.kind === 'icon' && x.status === 'pending')?.label;
  refreshPreview(shown);
  const st = lastStats || {};
  $('#cdName').textContent = st.name || '';
  $('#cdStats').innerHTML = st.name ? `<span><svg viewBox="0 0 24 24"><path d="M2 21h4V9H2v12zm20-11c0-1.1-.9-2-2-2h-6.3l1-4.6v-.3c0-.4-.2-.8-.4-1.1L13.2 1 7.6 6.6C7.2 7 7 7.4 7 8v11c0 1.1.9 2 2 2h9c.8 0 1.5-.5 1.8-1.2l3-7c.1-.2.2-.5.2-.8v-2z"/></svg>${st.likeRatio ?? '—'}%</span>
    <span><svg viewBox="0 0 24 24"><path d="M12 12a5 5 0 100-10 5 5 0 000 10zm0 2c-4.4 0-8 2.2-8 5v3h16v-3c0-2.8-3.6-5-8-5z"/></svg>${num(st.playing)}</span>` : '';
  $('#cdWhen').textContent = cd.enabled && cd.targetAt ? `${new Date(cd.targetAt).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ${TZ_CITY}` : 'Not armed';
  tickClock();
};
function cdBody(enabled) {
  return {
    enabled, targetAt: fromLocalInput($('#cdTarget').value), title: $('#cdTitle').value,
    offsetsMinutes: $('#cdOffsets').value, restoreAfterMinutes: Number($('#cdRestore').value),
    uploadIcon: $('#cdUpload').checked, broadcastInGame: $('#cdBroadcast').checked,
    style: readStyle() || undefined,
  };
}
busy($('#cdArm'), async () => { await api('PUT', '/api/countdown', cdBody(true)); toast('Countdown armed'); loaders.countdown(); });
busy($('#cdDisarm'), async () => { await api('PUT', '/api/countdown', cdBody(false)); toast('Countdown disabled'); loaders.countdown(); });
busy($('#cdPrevBtn'), async () => refreshPreview());
$('#cdBase').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const fd = new FormData(); fd.append('image', f);
  try { await api('POST', '/api/countdown/base', fd, true); imgVer = Date.now(); toast('Base image saved'); loaders.countdown(); } catch (err) { toast(err.message, 'bad'); }
});

// ---------------- Events ----------------
loaders.events = async () => {
  if (!$('#evStart').value) { $('#evStart').value = toLocalInput(Date.now() + 86400e3); $('#evEnd').value = toLocalInput(Date.now() + 86400e3 + 7200e3); }
  const list = await api('GET', '/api/events');
  $('#evList').innerHTML = list.map((e) => `
    <div class="item"><div><div class="t">${esc(e.title)}</div><div class="s">${fmt(e.startTime)} → ${fmt(e.endTime)}${e.subtitle ? ' · ' + esc(e.subtitle) : ''}</div></div>
    <button class="btn ghost small" data-ev="${esc(e.id)}">Cancel</button></div>`).join('') || '<p class="muted">No events.</p>';
  document.querySelectorAll('[data-ev]').forEach((b) => busy(b, async () => {
    const ok = await confirmDialog({
      title: 'Cancel this event?', lead: 'It will be removed from the experience page and players\' calendars.',
      confirmLabel: 'Cancel event', icon: 'undo',
      onConfirm: () => api('DELETE', `/api/events/${encodeURIComponent(b.dataset.ev)}`),
    });
    if (!ok) return;
    toast('Event cancelled'); loaders.events();
  }));
};
busy($('#evCreate'), async () => {
  const ev = await api('POST', '/api/events', {
    title: $('#evTitle').value, subtitle: $('#evSub').value, description: $('#evDesc').value,
    startTime: fromLocalInput($('#evStart').value), endTime: fromLocalInput($('#evEnd').value),
  });
  const file = $('#evThumb').files[0];
  let thumbMsg = '';
  if (file && ev?.id) {
    try {
      const fd = new FormData(); fd.append('image', file);
      const r = await api('POST', `/api/events/${encodeURIComponent(ev.id)}/thumbnail`, fd, true);
      thumbMsg = r.applied ? ' with thumbnail' : ' – but Roblox did not keep the thumbnail, add it in Creator Hub';
    } catch (err) { thumbMsg = ` – thumbnail failed: ${err.message}`; }
  }
  toast(`Event created${thumbMsg}`, thumbMsg.includes('–') ? 'bad' : 'ok');
  $('#evTitle').value = ''; $('#evThumb').value = ''; $('#evThumbPrev').classList.add('hidden'); loaders.events();
});
$('#evThumb').addEventListener('change', (e) => {
  const f = e.target.files[0], img = $('#evThumbPrev');
  if (!f) { img.classList.add('hidden'); return; }
  img.src = URL.createObjectURL(f); img.classList.remove('hidden');
});

// ---------------- Game page ----------------
let gpData = null;
function gpRender() {
  const g = gpData || {}, s = g.stats || {};
  const name = $('#gpName').value, desc = $('#gpDesc').value;
  const thumbs = g.thumbnails?.length ? g.thumbnails : (s.iconUrl ? [s.iconUrl] : []);
  const stats = [['Active', num(s.playing)], ['Favorites', num(s.favorites)], ['Visits', num(s.visits)], ['Server Size', s.maxPlayers ?? '—'], ['Genre', s.genre || '—'],
    ['Updated', s.updated ? new Date(s.updated).toLocaleDateString(undefined, { year: '2-digit', month: 'numeric', day: 'numeric' }) : '—']];
  $('#gpPreview').innerHTML = `<div class="gp-top">
    <div class="gp-thumb">${thumbs[0] ? `<img src="${esc(thumbs[0])}" alt="">` : ''}<span class="dots">${thumbs.slice(0, 6).map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</span></div>
    <div class="gp-info"><div><h2>${esc(name)}</h2><div class="by">By <u>${esc(s.creator || '—')}</u></div></div><div class="play"><svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg></div></div></div>
    <div class="gp-stats">${stats.map(([l, v]) => `<div><div class="l">${l}</div><div class="v">${esc(v)}</div></div>`).join('')}</div>
    <h3 class="gp-h">Description</h3><div class="gp-desc">${esc(desc)}</div>`;
  $('#gpCount').textContent = `${desc.length}/1000`;
  $('#gpChecks').innerHTML = (g.checks || []).map((c) => `<div class="check-i"><span class="ico ${c.level}">${{ warn: '!', info: 'i', ok: '✓' }[c.level] || 'i'}</span>
    <div><div class="t">${esc(c.title)}</div>${c.text ? `<div class="s">${esc(c.text)}</div>` : ''}</div></div>`).join('') || '<p class="muted" style="padding:14px 0;margin:0">Nothing to check.</p>';
}
loaders.gamepage = async () => {
  gpData = await api('GET', '/api/game-page');
  $('#gpName').value = gpData.displayName || ''; $('#gpDesc').value = gpData.description || ''; gpRender();
};
['#gpName', '#gpDesc'].forEach((q) => $(q).addEventListener('input', gpRender));
busy($('#gpCheck'), async () => { const d = await api('GET', '/api/game-page'); gpData = { ...gpData, ...d }; gpRender(); toast('Checked again'); });
busy($('#gpSave'), async () => { await api('PUT', '/api/game-page', { displayName: $('#gpName').value, description: $('#gpDesc').value }); toast('Game page saved'); });

// ---------------- Sale ----------------
let products = [];
const selected = new Set();
$('#slWhen').textContent = `When (${TZ_CITY || 'local time'})`;
function renderProducts() {
  const d = Number($('#slDiscount').value) || 0;
  document.querySelectorAll('#slChips .chip').forEach((c) => c.classList.toggle('on', Number(c.dataset.d) === d));
  $('#slProducts').innerHTML = products.map((p) => {
    const base = p.originalPrice ?? p.price, sel = selected.has(p.id);
    const after = base == null ? null : Math.max(1, Math.round(base * (1 - d / 100)));
    return `<label class="prod ${sel ? 'sel' : ''}"><input type="checkbox" data-p="${esc(p.id)}" ${sel ? 'checked' : ''}>
      <span class="tag">Product</span><span><span class="t">${esc(p.name)}</span> <span class="s">#${esc(p.id)}</span>${p.originalPrice != null ? ' <span class="tag ok">on sale</span>' : ''}</span>
      <span class="price">${base == null ? '<span class="muted">no price</span>' : sel ? `<s>R$ ${base}</s><b>R$ ${after}</b>` : `R$ ${base}`}</span></label>`;
  }).join('') || '<p class="muted">No developer products found.</p>';
  document.querySelectorAll('[data-p]').forEach((c) => c.addEventListener('change', () => {
    c.checked ? selected.add(c.dataset.p) : selected.delete(c.dataset.p); renderProducts();
  }));
  const h = $('#slHint');
  h.textContent = selected.size ? `${selected.size} item${selected.size > 1 ? 's' : ''} · −${d}%` : 'Pick the items that go on sale.';
  h.classList.toggle('warn', !selected.size);
}
$('#slChips').innerHTML = [10, 20, 25, 30, 40, 50, 60, 75].map((d) => `<button class="chip" data-d="${d}">${d}%</button>`).join('');
document.querySelectorAll('#slChips .chip').forEach((c) => c.addEventListener('click', () => { $('#slDiscount').value = c.dataset.d; renderProducts(); }));
$('#slDiscount').addEventListener('input', renderProducts);
$('#slAll').addEventListener('click', () => { const all = selected.size !== products.length; selected.clear(); if (all) products.forEach((p) => selected.add(p.id)); renderProducts(); });
$('#slNow1h').addEventListener('click', () => { $('#slStart').value = toLocalInput(Date.now() + 60e3); $('#slEnd').value = toLocalInput(Date.now() + 3600e3); });
$('#slNow24').addEventListener('click', () => { $('#slStart').value = toLocalInput(Date.now() + 60e3); $('#slEnd').value = toLocalInput(Date.now() + 86400e3); });
async function loadSales() {
  const sales = await api('GET', '/api/sales');
  const name = (id) => products.find((p) => p.id === id)?.name || `#${id}`;
  $('#slList').innerHTML = sales.map((s) => `
    <div class="item"><div><div class="t">−${s.discount}% · ${s.productIds.length} item(s) <span class="pill ${{ active: 'live', planned: '', done: 'done', cancelled: 'skipped', missed: 'skipped' }[s.status] ?? ''}">${esc(s.status)}</span></div>
      <div class="s">${fmt(s.startAt)} → ${fmt(s.endAt)}</div>
      <div class="s">${esc(s.productIds.map(name).join(', '))}</div>
      ${s.lastError ? `<div class="s" style="color:var(--bad)">${esc(s.lastError)}</div>` : ''}</div>
      ${['planned', 'active'].includes(s.status) ? `<button class="btn ghost small" data-cs="${s.id}">${s.status === 'active' ? 'End now' : 'Cancel'}</button>` : ''}</div>`).join('') || '<p class="muted">No sales yet.</p>';
  document.querySelectorAll('[data-cs]').forEach((b) => busy(b, async () => {
    const ok = await confirmDialog({
      title: 'Stop this sale?', lead: 'If the sale is running, the original product prices are restored right away.',
      items: [{ kind: 'del', text: 'The sale ends now / will not start' }, { kind: 'keep', text: 'Developer product prices go back to normal' }],
      confirmLabel: 'Stop sale', icon: 'undo',
      onConfirm: () => api('DELETE', `/api/sales/${b.dataset.cs}`),
    });
    if (!ok) return;
    toast('Sale stopped'); loaders.sale();
  }));
}
loaders.sale = async () => {
  if (!$('#slStart').value) { $('#slStart').value = toLocalInput(Date.now() + 3600e3); $('#slEnd').value = toLocalInput(Date.now() + 2 * 3600e3); }
  products = await api('GET', '/api/products'); renderProducts(); await loadSales();
};
busy($('#slPlan'), async () => {
  await api('POST', '/api/sales', {
    productIds: [...selected], discount: Number($('#slDiscount').value),
    startAt: fromLocalInput($('#slStart').value), endAt: fromLocalInput($('#slEnd').value),
  });
  toast('Sale planned'); selected.clear(); loaders.sale();
});

// ---------------- Players (shared lookup) ----------------
const playerCard = (u) => `<img src="${esc(u.avatar || '')}" alt=""><div><div class="t">${esc(u.displayName)}</div><div class="muted small">@${esc(u.name)} · ${esc(u.id)}</div></div>`;

// ---------------- Gifts ----------------
let giftUser = null, giftType = null;
function renderGiftForm() {
  const cat = settings?.giftCatalog || {};
  const types = Object.keys(cat);
  if (!giftType || !types.includes(giftType)) giftType = types[0] || null;
  $('#gfTypes').innerHTML = types.map((t) => `<button class="chip ${t === giftType ? 'on' : ''}" data-gt="${esc(t)}">${esc(t)}</button>`).join('');
  document.querySelectorAll('[data-gt]').forEach((c) => c.addEventListener('click', () => { giftType = c.dataset.gt; renderGiftForm(); }));
  $('#gfItem').innerHTML = (cat[giftType] || []).map((i) => `<option>${esc(i)}</option>`).join('');
  $('#gfTier').innerHTML = (settings?.giftTiers || []).map((i) => `<option>${esc(i)}</option>`).join('') || '<option value="">—</option>';
}
let gfPollT = null;
// refresh = ask Roblox for the real status of every open gift (delivered / failed + why).
async function loadGifts(refresh = false) {
  clearTimeout(gfPollT);
  const gifts = refresh ? await api('POST', '/api/gifts/refresh').catch(() => api('GET', '/api/gifts')) : await api('GET', '/api/gifts');
  const label = { waiting: 'waiting', delivering: 'delivering', delivered: 'delivered', revoked: 'revoked', failed: 'not delivered' };
  $('#gfList').innerHTML = gifts.map((g) => `
    <div class="item"><div style="min-width:0"><div class="t">${g.amount}× ${esc(g.tier)} ${esc(g.item)} <span class="muted small">${esc(g.type)}</span></div>
      <div class="s">to ${esc(g.username || g.userId)} · ${fmt(g.sentAt)}</div>
      ${g.status === 'failed' && g.error ? `<div class="s err">The game could not give it (${g.attempts || 1}×): ${esc(g.error)}</div>` : ''}
      ${g.status === 'waiting' ? '<div class="s">Arrives right away if the player is online, otherwise when they join.</div>' : ''}</div>
      <div class="row" style="margin:0;flex:none"><span class="tag ${{ delivered: 'ok', revoked: 'warn', delivering: 'info', failed: 'bad' }[g.status] || ''}">${esc(label[g.status] || g.status)}</span>
      ${['waiting', 'delivering', 'failed'].includes(g.status) ? `<button class="btn ghost small" data-gr="${g.id}" title="Check status">↻</button><button class="btn ghost small" data-gx="${g.id}">Revoke</button>` : ''}</div></div>`).join('') || '<p class="muted">No gifts sent yet.</p>';
  // While a gift sent in the last 2 minutes is still open, check again every 6 s.
  if (gifts.some((g) => ['waiting', 'delivering'].includes(g.status) && Date.now() - new Date(g.sentAt) < 120e3)) {
    gfPollT = setTimeout(() => { if (!$('[data-panel="gifts"]').classList.contains('hidden')) loadGifts(true).catch(() => {}); }, 6000);
  }
  document.querySelectorAll('[data-gr]').forEach((b) => busy(b, async () => { await api('POST', `/api/gifts/${b.dataset.gr}/refresh`); loadGifts(); }));
  document.querySelectorAll('[data-gx]').forEach((b) => busy(b, async () => {
    const ok = await confirmDialog({
      title: 'Revoke this gift?', lead: 'This only works if the player has not received it yet.',
      confirmLabel: 'Revoke gift', icon: 'undo',
      onConfirm: () => api('DELETE', `/api/gifts/${b.dataset.gx}`),
    });
    if (!ok) return;
    loadGifts();
  }));
}
loaders.gifts = async () => { settings = await api('GET', '/api/settings'); renderGiftForm(); await loadGifts(true); };
busy($('#gfLookup'), async () => {
  giftUser = await api('GET', `/api/users/lookup?q=${encodeURIComponent($('#gfQuery').value)}`);
  $('#gfPlayer').innerHTML = playerCard(giftUser);
});
$('#gfQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#gfLookup').click(); });
busy($('#gfSend'), async () => {
  if (!giftUser) throw new Error('Look up a player first');
  await api('POST', '/api/gifts', {
    userId: giftUser.id, username: giftUser.name, type: giftType, item: $('#gfItem').value,
    tier: $('#gfTier').value, amount: Number($('#gfAmount').value), note: $('#gfNote').value,
  });
  toast(`Gift sent to @${giftUser.name}`); await loadGifts();
});

// ---------------- Player data ----------------
// pd = what the editor was loaded from. Save sends revisionId / pendingEditId back so the server can
// refuse to overwrite data that changed in the meantime (or belongs to a different player).
let pd = null, pdRevToken = null, pdPollT = null;
loaders.playerdata = async () => {};
const PD_STATE = {
  waiting: 'waiting for the game (offline players: written within ~15 s)',
  kicking: 'player kicked – the edit is written as soon as the game has saved',
  writing: 'player offline – the panel is writing it now',
  error: 'could not be written – the player is no longer kicked for it. Press Retry, or Cancel edit',
};
function pdReset(msg = '') {
  pd = null; pdRevToken = null;
  $('#pdPlayer').innerHTML = ''; $('#pdMeta').textContent = msg; $('#pdPending').classList.add('hidden'); $('#pdFind').classList.add('hidden');
  $('#pdJson').value = ''; $('#pdJson').disabled = true; $('#pdSave').disabled = true; clearTimeout(pdPollT);
  $('#pdRevs').innerHTML = '<p class="muted">Load a player first.</p>'; $('#pdMoreRevs').classList.add('hidden');
}
async function pdLoad(user) {
  const d = await api('GET', `/api/playerdata/${user.id}`);
  pd = { user, revisionId: d.revisionId, pendingEditId: d.pending?.editId || null };
  $('#pdPlayer').innerHTML = playerCard(user);
  $('#pdMeta').textContent = `${d.store} / ${d.key} · ${d.exists ? `saved ${fmt(d.updatedAt)}` : 'nothing saved here'}`;
  pdShowFind(user, d);
  const p = d.pending, last = d.lastEdit;
  const recent = last?.appliedAt && Date.now() - new Date(last.appliedAt) < 10 * 60e3;
  $('#pdPending').classList.toggle('hidden', !p && !recent);
  clearTimeout(pdPollT);
  if (p) {
    const busyNow = ['kicking', 'writing'].includes(p.state) && p.claimedBy;
    $('#pdPending').innerHTML = `<span>Edit by <b>${esc(p.by || '?')}</b> (${fmt(p.at)}): ${esc(PD_STATE[p.state] || p.state)}.
        ${p.lastError ? `<br><span class="err">${esc(p.lastError)}</span>` : ''} The editor shows that edit.</span>
      <span class="row" style="margin:0;gap:8px;flex:none">${p.state === 'error' ? '<button class="btn primary small" id="pdRetry">Retry</button>' : ''}
      ${busyNow ? '' : '<button class="btn ghost small" id="pdCancelPending">Cancel edit</button>'}</span>`;
    $('#pdRetry')?.addEventListener('click', async () => {
      try { await api('POST', `/api/playerdata/${user.id}/retry`); toast('Retrying – online players are kicked once more'); await pdLoad(user); } catch (e) { toast(e.message, 'bad'); }
    });
    $('#pdCancelPending')?.addEventListener('click', async () => {
      try { await api('DELETE', `/api/playerdata/${user.id}/pending`); toast('Pending edit cancelled'); await pdLoad(user); } catch (e) { toast(e.message, 'bad'); }
    });
    // keep the status live until it is written
    // (skipped while the admin is typing in the editor, so their changes are not replaced)
    const poll = () => {
      if (pd?.user !== user || $('[data-panel="playerdata"]').classList.contains('hidden')) return;
      if ($('#pdJson').value !== pd.loadedJson) { pdPollT = setTimeout(poll, 5000); return; }
      pdLoad(user).catch(() => {});
    };
    pdPollT = setTimeout(poll, 5000);
  } else if (recent) {
    $('#pdPending').innerHTML = `<span>✓ Edit by <b>${esc(last.by || '?')}</b> was written ${fmt(last.appliedAt)} (${last.appliedBy === 'panel' ? 'player was offline' : 'player was kicked first'}).</span>`;
  }
  $('#pdJson').value = JSON.stringify(p ? p.value : d.value, null, 2);
  pd.loadedJson = $('#pdJson').value;
  $('#pdJson').disabled = !d.exists; $('#pdSave').disabled = !d.exists;
  pdRevToken = null; $('#pdRevs').innerHTML = '';
  if (d.exists) await pdLoadRevs(); else $('#pdRevs').innerHTML = '<p class="muted">No data at this data store / key.</p>';
}

// "Find data": when nothing is saved at the configured store/key, search the experience's data stores.
function pdShowFind(user, d) {
  const box = $('#pdFind');
  box.classList.toggle('hidden', d.exists);
  if (d.exists) return;
  box.innerHTML = `<div><b>No data found at ${esc(d.store)} / ${esc(d.key)}.</b> The data store name or key format in Settings probably doesn't match your game.</div>
    <button class="btn primary small" id="pdFindBtn">Find data</button>`;
  busy($('#pdFindBtn'), async () => {
    $('#pdFindBtn').textContent = 'Searching… (up to ~40 s)';
    try {
      const r = await api('GET', `/api/playerdata/${user.id}/discover`);
      if (pd?.user !== user) return;
      box.innerHTML = r.hits.length
        ? `<div><b>Found ${r.hits.length} match${r.hits.length > 1 ? 'es' : ''}:</b></div>${r.hits.map((x, i) => `<div class="item">
            <div style="min-width:0"><div class="t">${esc(x.store)} / ${esc(x.key)} ${x.profileStore ? '<span class="tag info">ProfileService</span>' : ''}</div>
            <div class="s">saved ${fmt(x.updatedAt)} · key format <code>${esc(x.template)}</code></div>
            <div class="s mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.preview)}</div></div>
            <button class="btn primary small" data-use="${i}">Use this</button></div>`).join('')}`
        : `<div><b>Not found automatically.</b> Data stores in this game: ${r.stores.length ? r.stores.map((s) => `<code>${esc(s)}</code>`).join(' ') : 'none'}.
            Open your data script in Studio, look for <code>GetDataStore("…")</code> and the key it uses, and enter both in Settings → Player data.
            ${r.errors.length ? `<div class="s err">${esc(r.errors[0])}</div>` : ''}</div>`;
      box.querySelectorAll('[data-use]').forEach((b) => b.addEventListener('click', async () => {
        const x = r.hits[Number(b.dataset.use)];
        try {
          settings = await api('PUT', '/api/settings', { playerDataStore: x.store, playerKeyTemplate: x.template });
          toast(`Settings updated: ${x.store} / ${x.template}`);
          await pdLoad(user);
        } catch (e) { toast(e.message, 'bad'); }
      }));
    } catch (e) { $('#pdFindBtn') && ($('#pdFindBtn').textContent = 'Find data'); throw e; }
  });
}
async function pdLoadRevs() {
  const user = pd?.user; if (!user) return;
  try {
    const first = !pdRevToken;
    const r = await api('GET', `/api/playerdata/${user.id}/revisions${pdRevToken ? `?pageToken=${encodeURIComponent(pdRevToken)}` : ''}`);
    if (pd?.user !== user) return; // another player was loaded meanwhile
    $('#pdRevs').insertAdjacentHTML('beforeend', r.revisions.map((x, i) => `<div class="item rev">
      <div><div class="t">${fmt(x.at)}${first && i === 0 ? ' <span class="tag ok">current</span>' : ''}</div><div class="s mono">${esc(x.revisionId)}</div></div>
      <button class="btn ghost small" data-rev="${esc(x.revisionId)}">Load</button></div>`).join(''));
    if (!$('#pdRevs .rev')) $('#pdRevs').innerHTML = '<p class="muted">No saved versions.</p>';
    pdRevToken = r.nextPageToken; $('#pdMoreRevs').classList.toggle('hidden', !pdRevToken);
  } catch (e) { $('#pdRevs').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
}
$('#pdRevs').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-rev]'); if (!b || !pd) return;
  b.disabled = true;
  try {
    const r = await api('GET', `/api/playerdata/${pd.user.id}/revisions/${encodeURIComponent(b.dataset.rev)}`);
    $('#pdJson').value = JSON.stringify(r.value, null, 2);
    document.querySelectorAll('#pdRevs .rev').forEach((x) => x.classList.toggle('on', x.contains(b)));
    toast(`Version from ${fmt(r.at)} loaded into the editor – press Save to restore it`);
  } catch (err) { toast(err.message, 'bad'); } finally { b.disabled = false; }
});
busy($('#pdMoreRevs'), pdLoadRevs);
busy($('#pdLookup'), async () => {
  pdReset('Loading…'); // never leave the previous player's JSON in the editor
  try {
    const user = await api('GET', `/api/users/lookup?q=${encodeURIComponent($('#pdQuery').value)}`);
    await pdLoad(user);
  } catch (e) { pdReset(); throw e; }
});
$('#pdQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#pdLookup').click(); });
busy($('#pdFormat'), async () => { $('#pdJson').value = JSON.stringify(JSON.parse($('#pdJson').value), null, 2); });
busy($('#pdSave'), async () => {
  if (!pd) throw new Error('Load a player first');
  let value; try { value = JSON.parse($('#pdJson').value); } catch (e) { throw new Error('Invalid JSON: ' + e.message); }
  const cur = pd;
  let force = false;
  const send = () => api('PUT', `/api/playerdata/${cur.user.id}`, { value, revisionId: cur.revisionId, pendingEditId: cur.pendingEditId, force });
  let ok = await confirmDialog({
    title: `Save data for @${cur.user.name}?`,
    lead: 'If the player is online they are kicked right away. Their data is written after the game has saved it, so nothing gets mixed up.',
    items: [
      { kind: 'del', text: 'Online: the player is kicked and can rejoin in ~20 seconds' },
      { kind: 'del', text: 'Their saved data is replaced with the editor\'s version' },
      { kind: 'keep', text: 'The old version stays in History for 30 days' },
    ],
    confirmLabel: 'Save and apply', icon: 'warn',
    onConfirm: async () => {
      try { await send(); } catch (e) { if (/saved this player's data after you loaded/.test(e.message)) { force = true; return; } throw e; }
    },
  });
  if (ok && force) {
    // The game saved meanwhile (player is playing). Ask once more – their progress since loading is lost.
    ok = await confirmDialog({
      title: 'The player kept playing', lead: 'The game saved this player\'s data after you loaded it. Saving now replaces it with your version.',
      items: [{ kind: 'del', text: 'Progress they made since you loaded the player is lost' }, { kind: 'keep', text: 'That newer version stays in History' }],
      confirmLabel: 'Save anyway', icon: 'warn', onConfirm: send,
    });
  }
  if (!ok) { $('#pdSave').disabled = !pd; return; }
  toast('Saved – online players are kicked now, the data is written in a few seconds');
  await pdLoad(cur.user).catch(() => {});
});

// ---------------- Servers ----------------
loaders.servers = async () => {};
busy($('#svAnnounce'), async () => { await api('POST', '/api/servers/announce', { text: $('#svText').value }); toast('Announcement sent'); });
busy($('#svRestart'), async () => {
  const bleed = Number($('#svBleed').value), all = $('#svAll').checked;
  const ok = await confirmDialog({
    title: 'Restart all servers?', lead: 'Players are moved to new servers running the latest version.',
    items: [
      { kind: 'del', text: bleed > 0 ? `Old servers shut down gradually over ${bleed} min` : 'Servers shut down immediately' },
      ...(all ? [{ kind: 'del', text: 'All versions are closed, not just outdated ones' }] : []),
    ],
    confirmLabel: 'Restart servers', icon: 'restart',
    onConfirm: () => api('POST', '/api/servers/restart', { closeAllVersions: all, bleedOffMinutes: bleed }),
  });
  if (!ok) return;
  toast('Restart requested');
});
busy($('#svPush'), async () => { await api('POST', '/api/servers/push-state'); toast('State pushed'); });

// ---------------- Settings ----------------
loaders.settings = async () => {
  settings = await api('GET', '/api/settings');
  $('#stStore').value = settings.playerDataStore; $('#stKey').value = settings.playerKeyTemplate;
  $('#stCatalog').value = JSON.stringify(settings.giftCatalog, null, 2); $('#stTiers').value = settings.giftTiers.join(', ');
  const o = await api('GET', '/api/overview');
  $('#stConn').innerHTML = `Universe <b>${esc(o.config.universeId)}</b> · Place <b>${esc(o.config.placeId)}</b> ·
    API key ${o.config.hasKey ? '<span class="tag ok">set</span>' : '<span class="tag bad">missing</span>'} ·
    Cookie ${o.config.hasCookie ? '<span class="tag ok">set</span>' : '<span class="tag">not set</span>'}<br>A key saved here is used only for this game; without one the server's .env key is used.`;
  $('#cnKey').value = ''; $('#cnCookie').value = ''; $('#cnClearKey').checked = false;
  // A game shared through a group: members use it, only the owner manages the connection.
  const cur = games.find((x) => x.id === gameId), shared = !!cur?.shared;
  $('#connFields').classList.toggle('hidden', shared);
  $('#connShared').classList.toggle('hidden', !shared);
  if (shared) $('#connShared').textContent = `This game belongs to ${cur.ownerName || 'another user'} and is shared with you through the group “${cur.groupName || ''}”. Only the owner can see or change its API key and cookie.`;
};
busy($('#cnSave'), async () => {
  const body = {};
  if ($('#cnClearKey').checked) body.apiKey = ''; else if ($('#cnKey').value.trim()) body.apiKey = $('#cnKey').value;
  if ($('#cnCookie').value.trim()) body.cookie = $('#cnCookie').value;
  if (!Object.keys(body).length) throw new Error('Nothing to save');
  const r = await api('PUT', `/api/games/${gameId}`, body);
  if (r.warning) { showKeyBanner(); toast(r.warning, 'bad'); } else { hideKeyBanner(); toast('Connection saved – the API key works'); }
  setKeyDot(r.keyStatus || (r.hasKey ? 'ok' : 'missing'));
  await loadGames(); loaders.settings();
});
busy($('#cnRemove'), () => askRemoveGame(games.find((x) => x.id === gameId)));
busy($('#stSave'), async () => {
  let giftCatalog; try { giftCatalog = JSON.parse($('#stCatalog').value); } catch (e) { throw new Error('Gift catalog is not valid JSON'); }
  settings = await api('PUT', '/api/settings', {
    playerDataStore: $('#stStore').value, playerKeyTemplate: $('#stKey').value, giftCatalog,
    giftTiers: $('#stTiers').value.split(',').map((s) => s.trim()).filter(Boolean),
  });
  toast('Settings saved');
});

// ---------------- Log ----------------
loaders.log = async () => { $('#logList').innerHTML = logHtml(await api('GET', '/api/log')); };

// ---------------- Groups (share games with other users) ----------------
let groups = [], invites = [];
const grAvatar = (p) => (p?.roblox?.avatar ? `<img src="${esc(p.roblox.avatar)}" alt="">` : esc((p?.username || '?').slice(0, 1).toUpperCase()));
const memberRow = (p, tag = '', btn = '') => `<div class="member"><span class="av">${grAvatar(p)}</span>
  <div class="grow"><div class="n">${esc(p.username)}</div>${p.roblox ? `<div class="st">@${esc(p.roblox.name)}</div>` : ''}</div>${tag}${btn}</div>`;

function renderInviteBadge() {
  const n = invites.length;
  $('#inviteCount').textContent = n; $('#inviteCount').classList.toggle('hidden', !n);
  $('#agInvites').textContent = n ? `Group invitations (${n})` : 'Group invitations';
}
async function refreshInvites() { try { invites = await api('GET', '/api/invites'); } catch { invites = []; } renderInviteBadge(); }
async function loadGroups() { groups = await api('GET', '/api/groups'); }

function renderGroups() {
  $('#grInvites').innerHTML = invites.length
    ? `<h3>Invitations</h3><div class="list">${invites.map((i) => `<div class="item"><div><div class="t">${esc(i.groupName)}</div><div class="s">Invited by ${esc(i.from)}</div></div>
        <div class="row" style="margin:0;gap:8px"><button class="btn primary small" data-acc="${esc(i.id)}">Accept</button><button class="btn ghost small" data-dec="${esc(i.id)}">Decline</button></div></div>`).join('')}</div><div style="height:18px"></div>`
    : '';
  const mine = games.filter((g) => !g.shared);
  $('#grList').innerHTML = groups.length
    ? `<h3>Your groups</h3>` + groups.map((gr) => {
      const owner = gr.role === 'owner';
      const people = [memberRow(gr.owner, '<span class="tag">Owner</span>'),
        ...gr.members.map((m) => memberRow(m, '', owner ? `<button class="btn ghost small" data-rm="${esc(gr.id)}:${esc(m.id)}" title="Remove from group">Remove</button>` : '')),
        ...gr.invites.map((i) => memberRow(i.user, '<span class="tag warn">Invited</span>', `<button class="btn ghost small" data-ci="${esc(gr.id)}:${esc(i.id)}">Cancel</button>`))].join('');
      const gamesHtml = owner
        ? (mine.length ? `<div class="chips">${mine.map((g) => `<button class="chip ${g.groupId === gr.id ? 'on' : ''}" data-share="${esc(gr.id)}:${esc(g.id)}">${esc(g.name)}</button>`).join('')}</div>
            <p class="muted small" style="margin:6px 0 0">Highlighted games can be used by every member. A game can be in one group at a time.</p>`
          : '<p class="muted small" style="margin:0">Add a game first, then share it here.</p>')
        : (gr.games.length ? `<div class="chips">${gr.games.map((g) => `<span class="tag">${esc(g.name)}</span>`).join('')}</div>` : '<p class="muted small" style="margin:0">Nothing is shared in this group yet.</p>');
      return `<div class="grp">
        <div class="grp-head"><b>${esc(gr.name)}</b><span class="tag ${owner ? 'info' : ''}">${owner ? 'You own this' : 'Member'}</span>
          ${owner ? `<button class="btn ghost small" style="margin-left:auto" data-delgr="${esc(gr.id)}">Delete group</button>` : `<button class="btn ghost small" style="margin-left:auto" data-leave="${esc(gr.id)}">Leave group</button>`}</div>
        <h4>People</h4><div class="members">${people}</div>
        <h4>Shared games</h4>${gamesHtml}
        ${owner ? `<form class="row grp-invite" data-inv="${esc(gr.id)}"><input placeholder="Panel username or Roblox name" maxlength="40" autocomplete="off" required /><button class="btn primary small" type="submit">Invite</button></form>` : ''}
      </div>`;
    }).join('')
    : (invites.length ? '' : '<p class="muted">You are not in any group yet. Create one below to share your games.</p>');
}

async function openGroups() {
  $('#grErr').textContent = '';
  $('#groupsModal').classList.remove('hidden');
  try { await Promise.all([loadGroups(), refreshInvites(), games.length ? Promise.resolve() : loadGames()]); } catch (e) { $('#grErr').textContent = e.message; }
  renderGroups();
}
const closeGroups = () => $('#groupsModal').classList.add('hidden');
// Run one action, show errors inside the dialog, then redraw.
async function grAct(fn, { reloadAfter = false } = {}) {
  $('#grErr').textContent = '';
  try {
    await fn();
    if (reloadAfter) { location.reload(); return; }
    await Promise.all([loadGroups(), refreshInvites(), loadGames()]);
  } catch (e) { $('#grErr').textContent = e.message; }
  renderGroups();
}

$('#groupsBtn').addEventListener('click', openGroups);
$('#agInvites').addEventListener('click', openGroups);
$('#grClose').addEventListener('click', closeGroups);
$('#groupsModal').addEventListener('mousedown', (e) => { if (e.target === $('#groupsModal')) closeGroups(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#groupsModal').classList.contains('hidden') && $('#confirmModal').classList.contains('hidden')) closeGroups(); });

$('#grCreate').addEventListener('submit', (e) => {
  e.preventDefault();
  grAct(async () => { await api('POST', '/api/groups', { name: $('#grName').value }); $('#grName').value = ''; });
});
$('#grList').addEventListener('submit', (e) => {
  const form = e.target.closest('[data-inv]'); if (!form) return;
  e.preventDefault();
  const input = form.querySelector('input');
  grAct(async () => { await api('POST', `/api/groups/${form.dataset.inv}/invites`, { username: input.value }); toast('Invitation sent'); });
});
$('#groupsModal').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset, byId = (id) => groups.find((x) => x.id === id);
  if (d.acc) return grAct(() => api('POST', `/api/invites/${d.acc}/accept`), { reloadAfter: true }); // new games → start clean
  if (d.dec) return grAct(() => api('POST', `/api/invites/${d.dec}/decline`));
  if (d.ci) { const [gid, iid] = d.ci.split(':'); return grAct(() => api('DELETE', `/api/groups/${gid}/invites/${iid}`)); }
  if (d.share) { const [gid, game] = d.share.split(':'); const on = games.find((g) => g.id === game)?.groupId === gid; return grAct(() => api('PUT', `/api/games/${game}/group`, { groupId: on ? null : gid })); }
  if (d.rm) {
    const [gid, uid] = d.rm.split(':'), gr = byId(gid), m = gr?.members.find((x) => x.id === uid); if (!m) return;
    return confirmDialog({
      title: `Remove ${m.username}?`, lead: `They will lose access to the games shared in “${gr.name}”.`, danger: true, confirmLabel: 'Remove',
      items: [{ kind: 'keep', text: 'Your games and their API keys are not touched' }],
      onConfirm: () => api('DELETE', `/api/groups/${gid}/members/${uid}`),
    }).then((ok) => ok && grAct(async () => {}));
  }
  if (d.leave) {
    const gr = byId(d.leave); if (!gr) return;
    return confirmDialog({
      title: `Leave “${gr.name}”?`, lead: 'You will lose access to the games shared in this group. The owner can invite you again.', danger: true, confirmLabel: 'Leave group',
      onConfirm: () => api('DELETE', `/api/groups/${gr.id}/members/${me.id}`),
    }).then((ok) => ok && location.reload());
  }
  if (d.delgr) {
    const gr = byId(d.delgr); if (!gr) return;
    return confirmDialog({
      title: `Delete “${gr.name}”?`, lead: 'Everyone in the group loses access to its shared games.', danger: true, confirmLabel: 'Delete group',
      items: [{ kind: 'del', text: 'The group and its member list' }, { kind: 'keep', text: 'Your games and their API keys stay as they are' }],
      onConfirm: () => api('DELETE', `/api/groups/${gr.id}`),
    }).then((ok) => ok && grAct(async () => {}));
  }
});

// ---------------- Boot ----------------
async function boot() {
  try {
    const who = await api('GET', '/api/me');
    me = who.user; robloxOn = !!who.robloxEnabled; renderMe();
    if (pendingAuthOk === 'linked') { toast('Roblox account linked'); pendingAuthOk = null; }
    await loadGames();
    refreshInvites();
    if (!games.length) { $('#app').classList.remove('hidden'); $('#topHeader').innerHTML = ''; openAddGame(true); return; }
    const o = await api('GET', '/api/overview');
    $('#app').classList.remove('hidden');
    renderHeader(o.stats, o.config, o.countdown);
    let tab = 'overview'; try { tab = localStorage.getItem('lo_tab') || tab; } catch {}
    openTab(tab);
    try { const w = sessionStorage.getItem('lo_warn'); if (w) { sessionStorage.removeItem('lo_warn'); toast(w, 'bad'); } } catch {}
  } catch (e) { if (e.message !== 'Please log in') toast(e.message, 'bad'); }
}
// Refresh header stats every minute.
setInterval(() => { if (!$('#app').classList.contains('hidden')) api('GET', '/api/overview').then((o) => { renderHeader(o.stats, o.config, o.countdown); refreshInvites(); return loadGames(); }).catch(() => {}); }, 60e3);
boot();

// ---------------- Custom color picker ----------------
// colorPicker.open(anchorEl, '#rrggbb', onChange) – a popover in the panel's own style (saturation square,
// hue bar, hex field, eyedropper, presets). onChange fires live while dragging.
const colorPicker = (() => {
  const pop = $('#colorPop'), sv = $('#cpSv'), svT = $('#cpSvThumb'), hue = $('#cpHue'), hueT = $('#cpHueThumb'), hex = $('#cpHex'), now = $('#cpNow');
  const PRESETS = ['#ffffff', '#000000', '#ffd84a', '#ff8a1f', '#ff5e00', '#f2555a', '#ff5ec8', '#a66bff', '#3ba7ff', '#3ddc97', '#7cff6b', '#9aa3a1'];
  let h = 0, s = 0, v = 1, cb = null, anchor = null;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  function hsvToHex(H, S, V) {
    const f = (n) => { const k = (n + H / 60) % 6; return V - V * S * Math.max(0, Math.min(k, 4 - k, 1)); };
    return '#' + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
  }
  function hexToHsv(c) {
    const n = parseInt(c.slice(1), 16), r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    let H = 0;
    if (d) H = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(H * 60 + 360) % 360, mx ? d / mx : 0, mx];
  }
  const cur = () => hsvToHex(h, s, v);
  function paint(skipHex) {
    const c = cur();
    sv.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${h}, 100%, 50%))`;
    svT.style.left = `${s * 100}%`; svT.style.top = `${(1 - v) * 100}%`; svT.style.background = c;
    hueT.style.left = `${(h / 360) * 100}%`; hueT.style.background = `hsl(${h}, 100%, 50%)`;
    now.style.background = c;
    if (!skipHex) hex.value = c.slice(1).toUpperCase();
    pop.querySelectorAll('[data-preset]').forEach((p) => p.classList.toggle('on', p.dataset.preset === c));
  }
  const emit = () => cb && cb(cur());
  function setHex(c, fire) { [h, s, v] = hexToHsv(c); paint(); if (fire) emit(); }
  function drag(el, onMove) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); el.setPointerCapture(e.pointerId);
      const move = (ev) => { const r = el.getBoundingClientRect(); onMove(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)); paint(); emit(); };
      move(e);
      const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });
  }
  drag(sv, (x, y) => { s = x; v = 1 - y; });
  drag(hue, (x) => { h = Math.min(359.9, x * 360); });
  hex.addEventListener('input', () => {
    const t = hex.value.replace(/[^0-9a-f]/gi, '').slice(0, 6);
    if (t !== hex.value) hex.value = t;
    const full = t.length === 3 ? t.split('').map((c) => c + c).join('') : t;
    if (full.length === 6) { [h, s, v] = hexToHsv('#' + full); paint(true); emit(); }
  });
  hex.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(); });
  $('#cpPresets').innerHTML = PRESETS.map((c) => `<button type="button" data-preset="${c}" style="background:${c}" title="${c.toUpperCase()}"></button>`).join('');
  $('#cpPresets').addEventListener('click', (e) => { const b = e.target.closest('[data-preset]'); if (b) setHex(b.dataset.preset, true); });
  const eye = $('#cpEye');
  if (!('EyeDropper' in window)) eye.classList.add('hidden');
  eye.addEventListener('click', async () => { try { const r = await new window.EyeDropper().open(); setHex(r.sRGBHex.toLowerCase(), true); } catch {} });

  function place() {
    const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
    let left = r.right - pw, top = r.bottom + 8;
    if (top + ph > innerHeight - 8) top = Math.max(8, r.top - ph - 8);
    left = clamp(left, 8, innerWidth - pw - 8);
    pop.style.left = `${left + scrollX}px`; pop.style.top = `${top + scrollY}px`;
  }
  function open(el, color, onChange) {
    if (anchor === el && !pop.classList.contains('hidden')) return close();
    anchor?.classList.remove('open');
    anchor = el; cb = onChange; el.classList.add('open');
    setHex(/^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : '#ffffff');
    pop.classList.remove('hidden'); place();
  }
  function close() { pop.classList.add('hidden'); anchor?.classList.remove('open'); anchor = null; cb = null; }
  document.addEventListener('pointerdown', (e) => { if (!pop.classList.contains('hidden') && !pop.contains(e.target) && !anchor?.contains(e.target)) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop.classList.contains('hidden')) close(); });
  addEventListener('resize', () => { if (anchor) place(); });
  addEventListener('scroll', () => { if (anchor) place(); }, true);
  return { open, close };
})();