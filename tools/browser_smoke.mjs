// Headless-browser smoke test: loads the real game, starts a drive, exercises the binary wire
// format in the browser, and fails on any uncaught exception or console error.
// No extra dependencies (raw CDP over the installed ws package). Needs google-chrome on PATH.
//   node tools/browser_smoke.mjs
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const PORT = 8127, CDP = 9334;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const profile = `/tmp/chrome-smoke-${process.pid}`;
let failures = 0;
const check = (ok, label, detail = '') => { console.log(`${ok ? '  ✓' : '  ✗'} ${label}${detail ? '  ' + detail : ''}`); if (!ok) failures++; };

const srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
let chrome, ws;
try {
  await sleep(600);
  chrome = spawn('google-chrome', [
    '--headless=new', `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
    '--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--window-size=1280,800', 'about:blank',
  ], { stdio: 'ignore' });

  let version;
  for (let i = 0; i < 60 && !version; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json(); } catch { await sleep(200); }
  }
  check(!!version, 'Chrome DevTools endpoint is up');

  const target = await (await fetch(`http://127.0.0.1:${CDP}/json/new?${encodeURIComponent(`http://127.0.0.1:${PORT}/`)}`, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });

  let id = 0;
  const pending = new Map(), errors = [];
  ws.on('message', raw => {
    const m = JSON.parse(raw);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || 'exception');
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  });
  const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalJS = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) errors.push(r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');

  // wait for the world to finish loading (the loading label is hidden when the data is in)
  let ready = false;
  for (let i = 0; i < 300 && !ready; i++) {
    ready = await evalJS(`!!document.getElementById('loading')?.classList.contains('hidden')`);
    if (!ready) await sleep(500);
  }
  check(ready, 'world finished loading');
  const info = await evalJS(`({ game: typeof window.__game, btn: !document.getElementById('startBtn').classList.contains('hidden'),
    tris: (() => { try { return window.__game.renderer.info.render.triangles > 0; } catch { return false; } })() })`);
  check(info?.game === 'object', 'game module initialised');
  check(info?.btn === true, 'start button is available');
  check(info?.tris === true, 'renderer is drawing triangles');

  // binary format round-trip, in the browser this time
  const wire = await evalJS(`import('/js/wire.js').then(m => {
    const at = Date.now();
    const snap = m.decodeStates(m.encodeStates(at, [{ id: 7, s: [1.5, -2, 3.25, 0, 0, 0, 1, 42.5, 0.5, 1] }]));
    const cl = m.decodeClientState(m.encodeClientState([1, 2, 3, 0, 0, 0, 1, 10, 0.25, 0]));
    return { ok: snap && snap.at === at, x: snap.list[0][1], sp: snap.list[0][8], brake: snap.list[0][10], cx: cl[0], csteer: cl[8] };
  })`);
  check(wire?.ok === true && Math.abs(wire.x - 1.5) < 0.01 && Math.abs(wire.sp - 42.5) < 0.02 && wire.brake === 1,
    'binary snapshot encodes and decodes', wire && `x=${wire.x} speed=${wire.sp} brake=${wire.brake}`);
  check(Math.abs(wire?.cx - 1) < 0.01 && Math.abs(wire?.csteer - 0.25) < 0.02, 'binary client state round-trips');

  await evalJS(`document.getElementById('startBtn').click()`);
  await sleep(2500);
  const drive = await evalJS(`({ state: window.__game.state, speed: window.__game.car.speed, net: window.__game.net.connected, fps: window.__game.renderer.info.render.frame })`);
  check(drive?.state === 'drive', 'driving state reached', `state=${drive?.state}`);
  check(typeof drive?.speed === 'number', 'car physics is running', `speed=${drive?.speed?.toFixed(1)}`);
  check(errors.length === 0, 'no uncaught exceptions or console errors', errors.slice(0, 3).join(' | '));
} catch (e) {
  console.error('SMOKE ERROR:', e.message);
  failures++;
} finally {
  try { ws?.close(); } catch { }
  try { chrome?.kill(); } catch { }
  try { srv.kill(); } catch { }
  try { rmSync(profile, { recursive: true, force: true }); } catch { }
}
console.log(failures ? `\n${failures} check(s) failed` : '\nBrowser smoke test passed');
process.exit(failures ? 1 : 0);
