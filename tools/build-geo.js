'use strict';
// Builds the globe's data from public sources. Run by hand when the IP data is refreshed:
//   node tools/build-geo.js <dbip-country-lite-YYYY-MM.csv.gz> <ne_110m_land.geojson> <ne_50m_admin_0_countries.geojson>
// Sources: DB-IP IP to Country Lite (CC BY 4.0, https://db-ip.com) and Natural Earth (public domain).
// Writes public/globe-land.json, geo/countries.json and geo/ip-country.bin.gz.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const [dbipPath, landPath, countriesPath] = process.argv.slice(2);
if (!countriesPath) {
  console.error('usage: node tools/build-geo.js <dbip.csv.gz> <ne_110m_land.geojson> <ne_50m_admin_0_countries.geojson>');
  process.exit(1);
}
const ROOT = path.join(__dirname, '..');

const polygonsOf = (geom) => (geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []);

function inRing(lng, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Land as a grid of dots with about equal spacing on the sphere
function buildLand() {
  const land = JSON.parse(fs.readFileSync(landPath, 'utf8'));
  const polys = land.features.flatMap((f) => polygonsOf(f.geometry)).map((rings) => {
    const xs = rings[0].map((p) => p[0]);
    const ys = rings[0].map((p) => p[1]);
    return { rings, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  });
  const STEP = 1.25;
  const out = [];
  for (let lat = -90 + STEP / 2; lat < 90; lat += STEP) {
    const n = Math.max(1, Math.round((360 * Math.cos((lat * Math.PI) / 180)) / STEP));
    for (let k = 0; k < n; k++) {
      const lng = -180 + (k + 0.5) * (360 / n);
      // Antarctica's outline in this dataset wraps the pole, which ray casting gets wrong
      let hit = lat < -78;
      for (const p of polys) {
        if (hit) break;
        if (lng < p.minX || lng > p.maxX || lat < p.minY || lat > p.maxY) continue;
        hit = p.rings.reduce((acc, ring) => (inRing(lng, lat, ring) ? !acc : acc), false);
      }
      if (hit) out.push(Math.round(lat * 10), Math.round(lng * 10));
    }
  }
  fs.writeFileSync(path.join(ROOT, 'public', 'globe-land.json'), JSON.stringify(out));
  console.log(`land: ${out.length / 2} dots`);
}

// Label point of each country and a spread radius (degrees) from its largest landmass
function buildCountries() {
  const data = JSON.parse(fs.readFileSync(countriesPath, 'utf8'));
  const out = {};
  for (const f of data.features) {
    const p = f.properties;
    const code = [p.ISO_A2_EH, p.ISO_A2].find((c) => /^[A-Z]{2}$/.test(c || ''));
    if (!code || out[code]) continue;
    let best = 0;
    for (const rings of polygonsOf(f.geometry)) {
      const xs = rings[0].map((q) => q[0]);
      const ys = rings[0].map((q) => q[1]);
      const area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
      best = Math.max(best, area);
    }
    const r = Math.min(5, Math.max(0.3, Math.sqrt(best) / 5));
    out[code] = [+p.LABEL_Y.toFixed(2), +p.LABEL_X.toFixed(2), +r.toFixed(2)];
  }
  // Territories that DB-IP lists on their own but Natural Earth counts as part of another country
  const EXTRA = {
    RE: [-21.13, 55.53], GI: [36.14, -5.35], YT: [-12.83, 45.17], MQ: [14.64, -61.02], GP: [16.25, -61.58],
    GF: [3.93, -53.13, 1], TK: [-9.2, -171.85], CC: [-12.16, 96.87], BQ: [12.18, -68.25], UM: [19.28, 166.65],
    BV: [-54.42, 3.36], SJ: [78.22, 15.65, 1], CX: [-10.49, 105.62],
  };
  for (const [code, [lat, lng, r = 0.3]] of Object.entries(EXTRA)) out[code] ??= [lat, lng, r];
  fs.mkdirSync(path.join(ROOT, 'geo'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'geo', 'countries.json'), JSON.stringify(out));
  console.log(`countries: ${Object.keys(out).length}`);
}

function v6ToTop64(s) {
  const [head, tail = ''] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return groups.slice(0, 4).reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
}
const v4ToInt = (s) => s.split('.').reduce((acc, o) => acc * 256 + Number(o), 0);

// IP table: sorted range starts and a country index per range. IPv6 keeps the top 64 bits.
// Format: "AVGEO1", u16 count + 2-byte codes, then per family u32 count, starts, u8 indexes.
function buildIpTable() {
  const rows = zlib.gunzipSync(fs.readFileSync(dbipPath)).toString('utf8').split('\n');
  const codes = ['ZZ'];
  const codeIndex = new Map([['ZZ', 0]]);
  const fam = { 4: { starts: [], idx: [], next: 0n }, 6: { starts: [], idx: [], next: 0n } };
  const push = (f, start, i) => {
    const t = fam[f];
    if (t.idx.length && t.idx[t.idx.length - 1] === i) return;
    t.starts.push(start);
    t.idx.push(i);
  };
  for (const line of rows) {
    if (!line) continue;
    const [from, to, cc] = line.split(',');
    const f = from.includes(':') ? 6 : 4;
    const start = f === 6 ? v6ToTop64(from) : BigInt(v4ToInt(from));
    const end = f === 6 ? v6ToTop64(to) : BigInt(v4ToInt(to));
    const t = fam[f];
    if (start > t.next) push(f, t.next, 0); // gap: unknown
    if (start < t.next) { if (end < t.next) continue; } // overlaps after truncation to 64 bits
    if (!codeIndex.has(cc)) { codeIndex.set(cc, codes.length); codes.push(cc); }
    push(f, start < t.next ? t.next : start, codeIndex.get(cc));
    t.next = end + 1n;
  }
  const parts = [Buffer.from('AVGEO1'), Buffer.alloc(2)];
  parts[1].writeUInt16BE(codes.length);
  parts.push(Buffer.from(codes.join(''), 'latin1'));
  for (const f of [4, 6]) {
    const t = fam[f];
    const n = Buffer.alloc(4);
    n.writeUInt32BE(t.starts.length);
    const width = f === 4 ? 4 : 8;
    const starts = Buffer.alloc(t.starts.length * width);
    t.starts.forEach((s, i) => (f === 4 ? starts.writeUInt32BE(Number(s), i * 4) : starts.writeBigUInt64BE(s, i * 8)));
    parts.push(n, starts, Buffer.from(t.idx));
    console.log(`IPv${f}: ${t.starts.length} ranges`);
  }
  const gz = zlib.gzipSync(Buffer.concat(parts), { level: 9 });
  fs.writeFileSync(path.join(ROOT, 'geo', 'ip-country.bin.gz'), gz);
  console.log(`ip table: ${codes.length} codes, ${gz.length} bytes gzipped`);
}

buildLand();
buildCountries();
buildIpTable();
