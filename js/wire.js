// Binary wire format shared by the browser client (js/net.js) and the server (server.js).
// Pure JS, no dependencies: works in Node and in the browser.
//
//   states (server -> client)
//     0      u8   msg type 1
//     1      u8   entity count
//     2      f64  server time, ms since epoch
//     10...  entity * count:
//            u16 id | f32 x | f32 y | f32 z | i16 qx | i16 qy | i16 qz | i16 qw
//            i16 speed (m/s * 100) | i8 steer (* 127) | u8 flags (1 = braking)
//
//   client state (client -> server)
//     0      u8   msg type 2
//     1...   f32 x | f32 y | f32 z | i16 qx..qw | i16 speed | i8 steer | u8 flags
//
// Quaternions and steering are quantised; positions stay float32 (0.1 mm precision is
// wasted but the format stays simple and lossless enough for smooth interpolation).

export const TICK_HZ = 30;
export const MSG_STATES = 1;
export const MSG_CLIENT_STATE = 2;
export const STATE_STRIDE = 26;     // bytes per entity in a snapshot
export const CLIENT_STATE_BYTES = 25;

const Q = 32767;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const qi = v => clamp(Math.round(num(v) * Q), -Q, Q);
const qf = v => num(v) / Q;
const si = v => clamp(Math.round(num(v) * 100), -32768, 32767);
const sf = v => num(v) / 100;
const view = buf => (ArrayBuffer.isView(buf) ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : new DataView(buf));

export function encodeStates(at, list) {
  const out = new ArrayBuffer(10 + list.length * STATE_STRIDE);
  const dv = new DataView(out);
  dv.setUint8(0, MSG_STATES);
  dv.setUint8(1, list.length);
  dv.setFloat64(2, at);
  let o = 10;
  for (const e of list) {
    const s = e.s;
    dv.setUint16(o, e.id); o += 2;
    dv.setFloat32(o, num(s[0])); o += 4;
    dv.setFloat32(o, num(s[1])); o += 4;
    dv.setFloat32(o, num(s[2])); o += 4;
    dv.setInt16(o, qi(s[3])); o += 2;
    dv.setInt16(o, qi(s[4])); o += 2;
    dv.setInt16(o, qi(s[5])); o += 2;
    dv.setInt16(o, qi(s[6])); o += 2;
    dv.setInt16(o, si(s[7])); o += 2;
    dv.setInt8(o, clamp(Math.round(num(s[8]) * 127), -127, 127)); o += 1;
    dv.setUint8(o, s[9] ? 1 : 0); o += 1;
  }
  return out;
}

// -> { at, list: [[id, x, y, z, qx, qy, qz, qw, speed, steer, brake], ...] } or null
export function decodeStates(buf) {
  try {
    const dv = view(buf);
    if (dv.byteLength < 10 || dv.getUint8(0) !== MSG_STATES) return null;
    const n = dv.getUint8(1), at = dv.getFloat64(2), list = [];
    if (dv.byteLength < 10 + n * STATE_STRIDE) return null;
    let o = 10;
    for (let k = 0; k < n; k++) {
      const id = dv.getUint16(o); o += 2;
      const x = dv.getFloat32(o); o += 4;
      const y = dv.getFloat32(o); o += 4;
      const z = dv.getFloat32(o); o += 4;
      let qx = qf(dv.getInt16(o)); o += 2;
      let qy = qf(dv.getInt16(o)); o += 2;
      let qz = qf(dv.getInt16(o)); o += 2;
      let qw = qf(dv.getInt16(o)); o += 2;
      const ql = Math.hypot(qx, qy, qz, qw) || 1; qx /= ql; qy /= ql; qz /= ql; qw /= ql;
      const speed = sf(dv.getInt16(o)); o += 2;
      const steer = dv.getInt8(o) / 127; o += 1;
      const brake = dv.getUint8(o) & 1; o += 1;
      list.push([id, x, y, z, qx, qy, qz, qw, speed, steer, brake]);
    }
    return { at, list };
  } catch { return null; }
}

export function encodeClientState(s) {
  const out = new ArrayBuffer(CLIENT_STATE_BYTES);
  const dv = new DataView(out);
  dv.setUint8(0, MSG_CLIENT_STATE);
  dv.setFloat32(1, num(s[0]));
  dv.setFloat32(5, num(s[1]));
  dv.setFloat32(9, num(s[2]));
  dv.setInt16(13, qi(s[3]));
  dv.setInt16(15, qi(s[4]));
  dv.setInt16(17, qi(s[5]));
  dv.setInt16(19, qi(s[6]));
  dv.setInt16(21, si(s[7]));
  dv.setInt8(23, clamp(Math.round(num(s[8]) * 127), -127, 127));
  dv.setUint8(24, s[9] ? 1 : 0);
  return out;
}

// -> state array in the same layout the JSON path used, or null
export function decodeClientState(buf) {
  try {
    const dv = view(buf);
    if (dv.byteLength < CLIENT_STATE_BYTES || dv.getUint8(0) !== MSG_CLIENT_STATE) return null;
    return [
      dv.getFloat32(1), dv.getFloat32(5), dv.getFloat32(9),
      qf(dv.getInt16(13)), qf(dv.getInt16(15)), qf(dv.getInt16(17)), qf(dv.getInt16(19)),
      sf(dv.getInt16(21)), dv.getInt8(23) / 127, dv.getUint8(24) & 1,
    ];
  } catch { return null; }
}
