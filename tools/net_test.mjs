// End-to-end netcode test: two WebSocket clients, one online race, binary snapshots,
// server-validated checkpoints, a rejected speed-hack checkpoint, and final ranking.
//   node tools/net_test.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { encodeClientState, decodeStates, TICK_HZ } from '../js/wire.js';
const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const PORT = 8123;
const URL = `ws://127.0.0.1:${PORT}/ws`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function startServer() {
  const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.setEncoding('utf8');
  srv.stderr.setEncoding('utf8');
  let err = '';
  srv.stderr.on('data', d => { err += d; });
  return new Promise((resolve, reject) => {
    srv.stdout.on('data', d => { if (/running on/.test(d)) resolve(srv); });
    setTimeout(() => reject(new Error('server did not start\n' + err)), 5000);
  });
}

class Client {
  constructor(name) { this.name = name; this.msgs = []; this.bin = 0; this.state = [0, 0, 0, 0, 0, 0, 1, 0, 0, 0]; }
  open() {
    this.ws = new WebSocket(URL);
    this.ws.binaryType = 'arraybuffer';
    this.ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const m = decodeStates(data);
        if (m) { this.bin++; this.lastSnap = m; this.msgs.push({ t: 'states', ...m }); }
        return;
      }
      this.msgs.push(JSON.parse(data.toString()));
    });
    return new Promise((res, rej) => { this.ws.on('open', res); this.ws.on('error', rej); });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  sendState() {
    const [x, y, z] = this.state;
    this.ws.send(encodeClientState([x, y, z, 0, 0, 0, 1, this.v || 20, 0, 0]));
  }
  async wait(type, ms = 5000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const i = this.msgs.findIndex(m => m.t === type);
      if (i >= 0) return this.msgs.splice(i, 1)[0];
      await sleep(10);
    }
    throw new Error(`${this.name}: timeout waiting for "${type}" (got ${[...new Set(this.msgs.map(m => m.t))].join(',')})`);
  }
  has(type) { return this.msgs.some(m => m.t === type); }
  take(type) { const i = this.msgs.findIndex(m => m.t === type); return i < 0 ? null : this.msgs.splice(i, 1)[0]; }
  close() { try { this.ws.close(); } catch { } }
}

let failures = 0;
function check(ok, label, detail = '') {
  console.log(`${ok ? '  ✓' : '  ✗'} ${label}${detail ? '  ' + detail : ''}`);
  if (!ok) failures++;
}

const srv = await startServer();
try {
  const A = new Client('A'), B = new Client('B');
  await Promise.all([A.open(), B.open()]);

  A.send({ t: 'hello', name: 'Alice', car: 'porsche911', color: '#ff0000' });
  B.send({ t: 'hello', name: 'Bob', car: 'ferrari458', color: '#00ff00' });
  const wa = await A.wait('welcome'), wb = await B.wait('welcome');
  check(wa.id && wb.id, 'both clients got ids', `A=${wa.id} B=${wb.id}`);

  A.send({ t: 'lobby_create', ev: 'hwy1' });
  const lobbies = await A.wait('lobbies');
  const lobby = lobbies.list[0];
  check(!!lobby && lobby.host === wa.id, 'lobby created and hosted by A', lobby?.id);
  B.send({ t: 'lobby_join', id: lobby.id });
  await B.wait('lobbies');
  check(true, 'B joined the lobby');

  // 30 Hz binary snapshots in both directions
  A.state = [100, 5, 200]; B.state = [104, 5, 203];
  const pump = setInterval(() => { A.sendState(); B.sendState(); }, 1000 / TICK_HZ);
  await sleep(400);
  const snap = B.lastSnap;
  clearInterval(pump);
  check(!!snap && snap.list.some(e => e[0] === wa.id), 'B receives A as a binary snapshot');
  const ea = snap?.list.find(e => e[0] === wa.id);
  check(!!ea && Math.abs(ea[1] - 100) < 0.01 && Math.abs(ea[3] - 200) < 0.01, 'snapshot position decodes correctly', ea && `x=${ea[1].toFixed(2)} z=${ea[3].toFixed(2)}`);
  check(snap && snap.list.length === 1, 'each snapshot contains exactly the other car');

  A.send({ t: 'lobby_start' });
  const ra = await A.wait('race_start'), rb = await B.wait('race_start');
  check(ra.grid.length === 2 && rb.at === ra.at, 'race starts with a shared grid and clock');
  const wait = Math.max(0, ra.at - Date.now()) + 300;
  await sleep(wait);   // countdown

  // out-of-order checkpoint
  B.send({ t: 'cp', i: 5, x: 0, z: 0 });
  const badOrder = await B.wait('race_invalid');
  check(/expected 1/.test(badOrder.msg), 'out-of-order checkpoint rejected', badOrder.msg);

  // speed hack: 5 km in a heartbeat
  B.send({ t: 'cp', i: 1, x: 0, z: 0 });
  await sleep(80);
  B.send({ t: 'cp', i: 2, x: 5000, z: 0 });
  const badSpeed = await B.wait('race_invalid');
  check(/rejected/.test(badSpeed.msg), 'teleport checkpoint rejected', badSpeed.msg);

  // honest checkpoints + finish
  B.send({ t: 'cp', i: 2, x: 3, z: 0 });
  await sleep(60);
  B.send({ t: 'cp', i: 3, x: 6, z: 0, final: 1 });
  B.send({ t: 'race_finish', cps: 3 });
  const bFin = await B.wait('race_finish');
  check(bFin.id === wb.id && bFin.time > 0 && bFin.server, 'server computes the finish time', `${bFin.time.toFixed(2)} s`);

  await sleep(150);
  A.send({ t: 'cp', i: 1, x: 0, z: 0 });
  await sleep(60);
  A.send({ t: 'cp', i: 2, x: 3, z: 0 });
  await sleep(60);
  A.send({ t: 'cp', i: 3, x: 6, z: 0, final: 1 });
  A.send({ t: 'race_finish', cps: 3 });

  const over = await A.wait('race_over', 8000);
  check(over.ranking.length === 2, 'both drivers ranked');
  check(over.ranking.every(r => r.time > 0), 'every ranked time is server-generated');
  check(over.ranking.some(r => r.id === wa.id) && over.ranking.some(r => r.id === wb.id), 'ranking contains both players');

  A.close(); B.close();
} catch (e) {
  console.error('\nTEST ERROR:', e.message);
  failures++;
} finally {
  srv.kill();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll netcode checks passed');
process.exit(failures ? 1 : 0);
