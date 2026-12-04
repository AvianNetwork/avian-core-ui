'use strict';
// Offline IP to country lookup for the globe. Nothing leaves the device: the table is built by
// tools/build-geo.js from DB-IP's country data and shipped in the image.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const DIR = path.join(__dirname, 'geo');
let table = null;
let countries = {};

try {
  countries = JSON.parse(fs.readFileSync(path.join(DIR, 'countries.json'), 'utf8'));
  const buf = zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'ip-country.bin.gz')));
  if (buf.toString('latin1', 0, 6) !== 'AVGEO1') throw new Error('unknown IP table format');
  let o = 6;
  const nCodes = buf.readUInt16BE(o); o += 2;
  const codes = [];
  for (let i = 0; i < nCodes; i++, o += 2) codes.push(buf.toString('latin1', o, o + 2));
  const family = (width) => {
    const n = buf.readUInt32BE(o); o += 4;
    const starts = width === 4 ? new Uint32Array(n) : new BigUint64Array(n);
    for (let i = 0; i < n; i++, o += width) starts[i] = width === 4 ? buf.readUInt32BE(o) : buf.readBigUInt64BE(o);
    const idx = buf.subarray(o, o + n); o += n;
    return { starts, idx };
  };
  table = { codes, v4: family(4), v6: family(8) };
} catch (e) {
  console.error(`Peer map disabled: ${e.message}`);
}

function find({ starts, idx }, key) {
  let lo = 0, hi = starts.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= key) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at < 0 ? 'ZZ' : table.codes[idx[at]];
}

// "1.2.3.4:7895" or "[2001:db8::1]:7895" -> country code, or null for Tor, I2P, CJDNS and private ranges
function countryOf(addr) {
  if (!table || !addr) return null;
  let m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)(?::\d+)?$/.exec(addr);
  if (m) {
    const n = ((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + +m[4];
    return found(find(table.v4, n));
  }
  m = /^\[?([0-9a-f:]+)\]?(?::\d+)?$/i.exec(addr);
  if (!m || !m[1].includes(':')) return null;
  const s = m[1];
  const [head, tail = ''] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  if (h.length + t.length > 8) return null;
  const groups = s.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  if (groups.length !== 8) return null;
  const top = groups.slice(0, 4).reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
  return found(find(table.v6, top));
}
const found = (code) => (code && code !== 'ZZ' && countries[code] ? code : null);

// A point inside the country, the same for the same address every time
function placeOf(addr) {
  const code = countryOf(addr);
  if (!code) return null;
  const [lat, lng, r] = countries[code];
  const h = crypto.createHash('sha256').update(addr.replace(/:\d+$/, '')).digest();
  const angle = (h.readUInt16BE(0) / 65536) * 2 * Math.PI;
  const dist = Math.sqrt(h.readUInt16BE(2) / 65536) * r;
  return { country: code, lat: +(lat + dist * Math.sin(angle)).toFixed(2), lng: +(lng + dist * Math.cos(angle) / Math.max(0.3, Math.cos((lat * Math.PI) / 180))).toFixed(2) };
}

module.exports = { placeOf, enabled: () => table !== null };
