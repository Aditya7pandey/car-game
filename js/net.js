// Multiplayer connection: WebSocket to server.js, auto-reconnect, server clock sync and message dispatch.
// Control messages are JSON; car state is a compact binary snapshot (js/wire.js).
// If the game is served by a plain static server there is no /ws endpoint: the game stays single-player.
import { TICK_HZ, encodeClientState, decodeStates } from './wire.js';

export function createNet() {
  const handlers = {};
  const net = {
    id: null, connected: false, online: 0, offset: 0, rtt: 0, jitter: 8, delay: 100,
    everConnected: false,
    on(type, fn) { (handlers[type] ||= []).push(fn); return net; },
    send(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); },
    sendState(s) { if (ws && ws.readyState === 1) ws.send(encodeClientState(s)); },
    now() { return Date.now() + net.offset; },   // server time in ms
    hello: null,                                  // () => {name, car, color}, sent on every (re)connect
  };
  let ws = null, retry = 1000, pingTimer = null, best = Infinity, lastAt = 0, jit = 8;
  const emit = (t, m) => (handlers[t] || []).forEach(fn => fn(m));
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // Pick an interpolation delay that covers the measured snapshot spacing jitter and the link's
  // round trip: enough to hide gaps, small enough that remote cars feel current.
  function noteSnapshot(at) {
    if (lastAt && at > lastAt) {
      const nominal = 1000 / TICK_HZ, d = at - lastAt;
      jit = jit * 0.9 + (d < nominal * 4 ? Math.abs(d - nominal) : nominal) * 0.1;
    }
    lastAt = at;
    net.jitter = jit;
    net.delay = clamp(70 + jit * 3 + net.rtt * 0.2, 70, 220);
  }

  function connect() {
    try { ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`); }
    catch { return schedule(); }
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      net.connected = true; net.everConnected = true; retry = 1000; best = Infinity; lastAt = 0;
      if (net.hello) net.send({ t: 'hello', ...net.hello() });
      const ping = () => net.send({ t: 'ping', c: performance.now() });
      ping(); setTimeout(ping, 300); setTimeout(ping, 700);
      clearInterval(pingTimer); pingTimer = setInterval(ping, 4000);
      emit('open');
    };
    ws.onmessage = e => {
      if (typeof e.data !== 'string') {           // binary snapshot
        const m = decodeStates(e.data);
        if (m && m.list.length) { noteSnapshot(m.at); emit('states', m); }
        return;
      }
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === 'pong') {   // keep the offset from the fastest round trip (least network jitter)
        const rtt = performance.now() - m.c; net.rtt = rtt;
        if (rtt <= best * 1.2) { best = Math.min(best, rtt); net.offset = m.s + rtt / 2 - Date.now(); }
        return;
      }
      if (m.t === 'welcome') { net.id = m.id; net.online = m.online; if (m.hz) net.tick = m.hz; }
      if (m.t === 'online') net.online = m.n;
      emit(m.t, m);
    };
    ws.onclose = () => {
      const was = net.connected; net.connected = false; net.id = null; clearInterval(pingTimer); lastAt = 0;
      if (was) emit('close');
      schedule();
    };
    ws.onerror = () => { };
  }
  function schedule() { setTimeout(connect, retry); retry = Math.min(retry * 2, net.everConnected ? 8000 : 30000); }
  connect();
  return net;
}
