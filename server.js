// Sunset Drive multiplayer server: serves the game, relays player cars, runs race lobbies,
// and shows who is connected at /admin (JSON at /api/stats).
//   npm install && npm start           -> http://localhost:8000
//   PORT=9000 ADMIN_KEY=secret npm start  (with ADMIN_KEY set, open /admin?key=secret)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { TICK_HZ, encodeStates, decodeClientState } from './js/wire.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8000;
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const INTEREST_M = 1500;          // free-roam culling: don't send cars further than this
const MAX_SNAPSHOT_CLIENTS = 64;  // sanity cap for the per-tick snapshot loop
const MAX_PLAYERS_PER_RACE = 8;
const EVENT_IDS = new Set(['hwy1', 'coast', 'wild']);
// any car key from CARS in js/main.js; a client that doesn't know the key draws the Concept GT instead
const CAR_KEYS = { has: k => typeof k === 'string' && /^[a-z0-9_]{1,24}$/.test(k) };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream', '.hdr': 'application/octet-stream', '.md': 'text/plain; charset=utf-8', '.ico': 'image/x-icon' };
const BLOCKED = /(^|\/)(\.|node_modules|tools|server\.js|package(-lock)?\.json)/;   // never serve these

// ---------------- state ----------------
const players = new Map();   // id -> player
const lobbies = new Map();   // id -> lobby
let nextId = 1;
const startedAt = Date.now();
let totalConnections = 0, peakOnline = 0;

const clean = (s, n) => String(s ?? '').replace(/[<>&"'`\u0000-\u001f]/g, '').trim().slice(0, n);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
function browserOf(ua = '') {
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'Other';
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Other';
  return `${b} · ${os}`;
}
const pub = p => ({ id: p.id, name: p.name, car: p.car, color: p.color, lobby: p.lobby });
function send(p, msg) {
  if (p.ws.readyState !== 1) return;
  let data = msg;
  if (typeof data !== 'string' && !(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data)) data = JSON.stringify(data);
  p.ws.send(data);
  p.bytesSent = (p.bytesSent || 0) + (typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength);
}
function broadcast(msg, except) { const s = JSON.stringify(msg); for (const p of players.values()) if (p !== except) send(p, s); }
const lobbyList = () => [...lobbies.values()].map(l => ({ id: l.id, ev: l.ev, host: l.host, hostName: players.get(l.host)?.name || '?', players: [...l.players], state: l.state }));
const sendLobbies = () => broadcast({ t: 'lobbies', list: lobbyList() });
const sendOnline = () => broadcast({ t: 'online', n: players.size });

function leaveLobby(p) {
  const l = lobbies.get(p.lobby); p.lobby = null;
  if (!l) return;
  l.players.delete(p.id);
  if (l.state === 'racing' && !l.results.some(r => r.id === p.id)) l.results.push({ id: p.id, name: p.name, time: null });
  if (!l.players.size) lobbies.delete(l.id);
  else {
    if (l.host === p.id) l.host = l.players.values().next().value;
    if (l.state === 'racing') checkRaceDone(l);
  }
  sendLobbies();
}
function checkRaceDone(l, force = false) {
  const everyone = [...l.players].every(id => l.results.some(r => r.id === id));
  if (!force && !everyone) return;
  clearTimeout(l.dnfTimer);
  for (const id of l.players) if (!l.results.some(r => r.id === id)) l.results.push({ id, name: players.get(id)?.name || '?', time: null });
  const ranking = l.results.slice().sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
  for (const id of l.players) { const p = players.get(id); if (p) send(p, { t: 'race_over', lobby: l.id, ranking }); }
  l.state = 'waiting'; l.results = [];
  sendLobbies();
}

function finishPlayer(l, p, now) {
  if (l.state !== 'racing' || l.results.some(r => r.id === p.id)) return;
  const halfRtt = Math.min(250, (p.ping || 0) / 2);   // the cross happened half a round trip ago
  const raw = Math.max(1, (l.cpTotal - 1) * 0.5);     // no course can be finished at >2 checkpoints a second
  const time = Math.max(raw, Math.round(((now - halfRtt - l.goAt) / 1000) * 1000) / 1000);
  l.results.push({ id: p.id, name: p.name, time });
  for (const id of l.players) { const q = players.get(id); if (q) send(q, { t: 'race_finish', id: p.id, name: p.name, time, server: true }); }
  if (l.results.filter(r => r.time != null).length === 1) l.dnfTimer = setTimeout(() => lobbies.get(l.id) === l && l.state === 'racing' && checkRaceDone(l, true), 90000);
  checkRaceDone(l);
}

function handle(p, m) {
  switch (m.t) {
    case 'hello':
      p.name = clean(m.name, 18) || p.name; if (CAR_KEYS.has(m.car)) p.car = m.car; if (/^#[0-9a-f]{6}$/i.test(m.color)) p.color = m.color;
      send(p, { t: 'welcome', id: p.id, players: [...players.values()].filter(o => o !== p && o.hello).map(pub), lobbies: lobbyList(), online: players.size });
      p.hello = true;
      broadcast({ t: 'join', player: pub(p) }, p); sendOnline();
      break;
    case 'car':
      if (CAR_KEYS.has(m.car)) p.car = m.car; if (/^#[0-9a-f]{6}$/i.test(m.color)) p.color = m.color;
      if (m.name) p.name = clean(m.name, 18) || p.name;
      broadcast({ t: 'update', player: pub(p) }, p);
      break;
    case 'state':   // [x, y, z, qx, qy, qz, qw, speed, steer, brake]
      if (Array.isArray(m.s) && m.s.length === 10) { p.state = m.s.map(num); p.lastState = Date.now(); p.speed = Math.abs(p.state[7]); }
      break;
    case 'ping': send(p, { t: 'pong', c: m.c, s: Date.now() }); break;
    case 'lobby_create': {
      if (!EVENT_IDS.has(m.ev)) return;
      leaveLobby(p);
      const l = { id: crypto.randomBytes(3).toString('hex'), ev: m.ev, host: p.id, players: new Set([p.id]), state: 'waiting', results: [] };
      lobbies.set(l.id, l); p.lobby = l.id; sendLobbies();
      break;
    }
    case 'lobby_join': {
      const l = lobbies.get(m.id); if (!l || l.state !== 'waiting' || l.players.size >= MAX_PLAYERS_PER_RACE) return send(p, { t: 'error', msg: 'That race is full or already running' });
      if (p.lobby !== l.id) leaveLobby(p);
      l.players.add(p.id); p.lobby = l.id; sendLobbies();
      break;
    }
    case 'lobby_leave': leaveLobby(p); break;
    case 'lobby_start': {
      const l = lobbies.get(p.lobby); if (!l || l.host !== p.id || l.state !== 'waiting') return;
      l.state = 'racing'; l.results = []; l.cpTotal = 0;
      const grid = [...l.players], at = Date.now() + 4500;
      l.goAt = at; l.prog = new Map();
      for (const id of grid) l.prog.set(id, { cp: 0, x: null, z: null, t: at, splits: [], flagged: false });
      for (const id of grid) { const q = players.get(id); if (q) send(q, { t: 'race_start', lobby: l.id, ev: l.ev, at, grid, names: grid.map(g => players.get(g)?.name || '?') }); }
      sendLobbies();
      break;
    }
    case 'cp': {   // a race checkpoint crossed; the server owns the sequence, the clock and the finish time
      const l = lobbies.get(p.lobby); if (!l || l.state !== 'racing' || Date.now() < l.goAt) return;
      const pr = l.prog.get(p.id); if (!pr) return;
      const i = Math.trunc(num(m.i)), x = num(m.x), z = num(m.z), now = Date.now();
      if (i !== pr.cp + 1) {                       // out of order, duplicate or skipped: ignore
        if (now - (pr.warnAt || 0) > 2000) { pr.warnAt = now; p.bad = (p.bad || 0) + 1; send(p, { t: 'race_invalid', msg: `Checkpoint ${i} rejected (expected ${pr.cp + 1})` }); }
        return;
      }
      const dt = Math.max(0.001, (now - pr.t) / 1000);
      if (pr.x != null) {
        const dist = Math.hypot(x - pr.x, z - pr.z), allowed = 135 * dt + 60;   // 135 m/s + slack for latency
        if (dist > allowed) {                      // teleport or speed hack
          pr.flagged = true; l.invalid = (l.invalid || 0) + 1; p.bad = (p.bad || 0) + 1;
          send(p, { t: 'race_invalid', msg: `Checkpoint ${i} rejected: ${Math.round(dist)} m in ${dt.toFixed(2)} s` });
          return;                                  // keep the last accepted point: an honest driver who was blinked forward must drive back
        }
      }
      pr.cp = i; pr.x = x; pr.z = z; pr.t = now; pr.splits.push({ i, t: now });
      if (i > l.cpTotal) l.cpTotal = i;
      if (m.final) finishPlayer(l, p, now);
      break;
    }
    case 'race_progress': {   // cosmetic live position only; the server never trusts it for results
      const l = lobbies.get(p.lobby); if (!l || l.state !== 'racing') return;
      const s = JSON.stringify({ t: 'race_progress', id: p.id, prog: num(m.prog) });
      for (const id of l.players) if (id !== p.id) { const q = players.get(id); if (q) send(q, s); }
      break;
    }
    case 'race_finish': {   // fallback for a lost final-checkpoint message: still needs every checkpoint reported
      const l = lobbies.get(p.lobby); if (!l || l.state !== 'racing') return;
      const pr = l.prog.get(p.id); if (!pr) return;
      const total = Math.trunc(num(m.cps));
      if (total < 1 || total > 64 || pr.cp < total) {
        p.bad = (p.bad || 0) + 1;
        return send(p, { t: 'race_invalid', msg: 'Finish rejected: checkpoints missing' });
      }
      finishPlayer(l, p, Date.now());
      break;
    }
    case 'race_quit': {
      const l = lobbies.get(p.lobby); if (!l || l.state !== 'racing' || l.results.some(r => r.id === p.id)) return;
      l.results.push({ id: p.id, name: p.name, time: null }); checkRaceDone(l);
      break;
    }
  }
}

// ---------------- HTTP ----------------
function stats() {
  const now = Date.now();
  return {
    online: players.size, peakOnline, totalConnections, uptimeSec: Math.round((now - startedAt) / 1000),
    players: [...players.values()].map(p => ({
      id: p.id, name: p.name, car: p.car, browser: p.browser, ip: p.ip, connectedSec: Math.round((now - p.since) / 1000),
      speedKmh: Math.round((p.speed || 0) * 3.6), lobby: p.lobby, idleSec: p.lastState ? Math.round((now - p.lastState) / 1000) : null, pingMs: p.ping ?? null,
      netKBs: +((p.bytesSent || 0) / 1024 / Math.max(1, (now - p.since) / 1000)).toFixed(1), rejected: p.bad || 0,
    })),
    lobbies: lobbyList(),
  };
}
const adminOk = url => !ADMIN_KEY || url.searchParams.get('key') === ADMIN_KEY;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/stats') {
    if (!adminOk(url)) { res.writeHead(403); return res.end('forbidden'); }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify(stats()));
  }
  if (url.pathname === '/api/online') {   // public: just the number
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify({ online: players.size }));
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (url.pathname === '/admin') {
    if (!adminOk(url)) { res.writeHead(403); return res.end('forbidden: open /admin?key=YOUR_ADMIN_KEY'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(ADMIN_HTML);
  }
  let rel = decodeURIComponent(url.pathname); if (rel.endsWith('/')) rel += 'index.html';
  rel = path.posix.normalize(rel).replace(/^\/+/, '');
  if (rel.startsWith('..') || BLOCKED.test(rel)) { res.writeHead(404); return res.end('not found'); }
  const file = path.join(ROOT, rel);
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': rel.startsWith('assets/') ? 'public, max-age=3600' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
});

// ---------------- WebSocket ----------------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', (ws, req) => {
  const id = nextId++;
  const p = { id, ws, name: 'Driver ' + id, car: 'porsche911', color: '#a3121c', lobby: null, state: null, since: Date.now(), hello: false,
    browser: browserOf(req.headers['user-agent']), ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].replace('::ffff:', '') };
  players.set(id, p); totalConnections++; peakOnline = Math.max(peakOnline, players.size);
  console.log(`[+] #${id} ${p.ip} ${p.browser}  (online ${players.size})`);
  ws.isAlive = true; ws.missed = 0;
  ws.on('pong', () => { ws.isAlive = true; ws.missed = 0; p.ping = Date.now() - (ws.pingAt || Date.now()); });
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const s = decodeClientState(data);
      if (s) { p.state = s; p.lastState = Date.now(); p.speed = Math.abs(s[7]); }
      return;
    }
    let m; try { m = JSON.parse(data.toString()); } catch { return; }
    if (m && typeof m.t === 'string') handle(p, m);
  });
  ws.on('close', (code, reason) => {
    leaveLobby(p); players.delete(id);
    console.log(`[-] #${id} ${p.name}  (online ${players.size}) code ${code}${reason?.length ? ' ' + reason : ''}`);
    broadcast({ t: 'leave', id }); sendOnline();
  });
});
// relay every car's state to nearby players at a fixed, binary 30 Hz
setInterval(() => {
  const live = [];
  for (const p of players.values()) if (p.state && p.hello) live.push(p);
  if (!live.length) return;
  const now = Date.now();
  let sent = 0;
  for (const p of players.values()) {
    if (!p.hello || !p.state || p.ws.readyState !== 1 || sent >= MAX_SNAPSHOT_CLIENTS) continue;
    if (p.ws.bufferedAmount > 48 * 1024) continue;             // slow client: skip a tick, don't queue
    const list = [];
    for (const q of live) {
      if (q === p) continue;
      const sameRace = p.lobby && p.lobby === q.lobby;
      if (!sameRace) {
        const dx = q.state[0] - p.state[0], dz = q.state[2] - p.state[2];
        if (dx * dx + dz * dz > INTEREST_M * INTEREST_M) continue;
      }
      list.push({ id: q.id, s: q.state });
    }
    if (!list.length) continue;
    send(p, encodeStates(now, list));
    sent++;
  }
}, 1000 / TICK_HZ);
// drop dead connections (two missed rounds, so a stalled tab or a CPU-starved phone is not cut off)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { if (++ws.missed >= 2) { ws.terminate(); continue; } }
    ws.isAlive = false; ws.pingAt = Date.now(); ws.ping();
  }
}, 10000);

server.listen(PORT, () => {
  console.log(`Sunset Drive running on http://localhost:${PORT}`);
  console.log(`Connected players: http://localhost:${PORT}/admin${ADMIN_KEY ? '?key=' + ADMIN_KEY : ''}`);
});

const ADMIN_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sunset Drive · Connected players</title><style>
body{margin:0;font-family:system-ui,Segoe UI,Roboto,sans-serif;background:#0d1b2a;color:#e8edf2;padding:24px}
h1{margin:0 0 4px;font-style:italic}.sub{opacity:.6;margin-bottom:20px}
.tiles{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:22px}.tile{background:#15263a;border-radius:12px;padding:14px 18px;min-width:130px}
.tile b{display:block;font-size:34px;font-variant-numeric:tabular-nums}.tile.live b{color:#5ee08a}.tile small{opacity:.65;letter-spacing:1px;text-transform:uppercase;font-size:11px}
table{border-collapse:collapse;width:100%;background:#15263a;border-radius:12px;overflow:hidden}th,td{padding:9px 12px;text-align:left;border-bottom:1px solid #22384f;font-variant-numeric:tabular-nums}
th{font-size:11px;letter-spacing:1px;text-transform:uppercase;opacity:.65}h2{font-size:15px;letter-spacing:2px;opacity:.7;margin:26px 0 10px}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#5ee08a;margin-right:6px}.idle{background:#f0b040}.empty{opacity:.5;padding:16px}
</style></head><body><h1>Connected players</h1><div class="sub">Updates every 2 seconds · <span id="up"></span></div>
<div class="tiles"><div class="tile live"><small>Online now</small><b id="on">–</b></div><div class="tile"><small>Peak</small><b id="pk">–</b></div><div class="tile"><small>Total connections</small><b id="tc">–</b></div><div class="tile"><small>Races</small><b id="lb">–</b></div></div>
<table><thead><tr><th>#</th><th>Name</th><th>Browser</th><th>IP</th><th>Car</th><th>Speed</th><th>Race</th><th>Ping</th><th>Net</th><th>Rejected</th><th>Connected</th></tr></thead><tbody id="rows"></tbody></table>
<h2>RACE LOBBIES</h2><table><thead><tr><th>Lobby</th><th>Event</th><th>Host</th><th>Players</th><th>State</th></tr></thead><tbody id="lob"></tbody></table>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]);
const dur=s=>s<60?s+'s':s<3600?Math.floor(s/60)+'m '+(s%60)+'s':Math.floor(s/3600)+'h '+Math.floor(s%3600/60)+'m';
async function load(){try{const r=await fetch('/api/stats'+location.search,{cache:'no-store'});const d=await r.json();
on.textContent=d.online;pk.textContent=d.peakOnline;tc.textContent=d.totalConnections;lb.textContent=d.lobbies.length;up.textContent='server up '+dur(d.uptimeSec);
rows.innerHTML=d.players.length?d.players.map(p=>'<tr><td>'+p.id+'</td><td><span class="dot '+(p.idleSec==null||p.idleSec>5?'idle':'')+'"></span>'+esc(p.name)+'</td><td>'+esc(p.browser)+'</td><td>'+esc(p.ip)+'</td><td>'+esc(p.car)+'</td><td>'+p.speedKmh+' km/h</td><td>'+esc(p.lobby||'–')+'</td><td>'+(p.pingMs??'–')+' ms</td><td>'+p.netKBs+' KB/s</td><td>'+p.rejected+'</td><td>'+dur(p.connectedSec)+'</td></tr>').join(''):'<tr><td colspan="11" class="empty">Nobody is connected</td></tr>';
lob.innerHTML=d.lobbies.length?d.lobbies.map(l=>'<tr><td>'+esc(l.id)+'</td><td>'+esc(l.ev)+'</td><td>'+esc(l.hostName)+'</td><td>'+l.players.length+'</td><td>'+esc(l.state)+'</td></tr>').join(''):'<tr><td colspan="5" class="empty">No races open</td></tr>';
}catch(e){up.textContent='server unreachable'}}
load();setInterval(load,2000);
</script></body></html>`;
