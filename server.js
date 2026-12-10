'use strict';
// Dashboard for an Avian Core node. Serves the page in public/ and a small JSON API built from
// read-only RPC calls. The browser never talks to the node: only the calls below are made.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const dns = require('node:dns').promises;
const geo = require('./geo');

const PORT = Number(process.env.PORT || 3000);
const RPC_URL = `http://${process.env.RPC_HOST || '127.0.0.1'}:${process.env.RPC_PORT || 7896}/`;
const RPC_USER = process.env.RPC_USER || '';
const RPC_PASS = process.env.RPC_PASS || '';
const RPC_AUTH = 'Basic ' + Buffer.from(`${RPC_USER}:${RPC_PASS}`).toString('base64');

// Shown on the Connect tab. Never the RPC password: other containers on a shared Docker network
// can reach this server without the login that a proxy puts in front of the page.
const CONNECT = {
  p2pPort: Number(process.env.P2P_PORT || 7895),
  rpcHost: process.env.RPC_HOST || '127.0.0.1',
  rpcPort: Number(process.env.RPC_PORT || 7896),
};

const BLOCKS_SHOWN = 8;

class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// How long to wait for a call. A node verifying blocks holds cs_main for long stretches and does
// not answer while it does: a busy node, which is not the same as one that is not there.
const RPC_TIMEOUT = 15000;

// AbortSignal.timeout rejects with a TimeoutError, which undici may hand over directly or wrap as
// the cause of its own error. Anything else is a node not listening: still starting, or stopped.
function classifyFetchError(e) {
  const timedOut = (e && e.name === 'TimeoutError') || (e && e.cause && e.cause.name === 'TimeoutError');
  return timedOut
    ? new RpcError('busy', `The node did not answer within ${Math.round(RPC_TIMEOUT / 1000)} seconds. It is most likely busy verifying blocks.`)
    : new RpcError('unreachable', 'The node is not answering yet.');
}

// One JSON-RPC batch: [[method, params], ...] -> results in the same order
async function rpcBatch(calls, timeoutMs = RPC_TIMEOUT) {
  const body = JSON.stringify(calls.map(([method, params = []], id) => ({ jsonrpc: '1.0', id, method, params })));
  let res;
  try {
    res = await fetch(RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: RPC_AUTH },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw classifyFetchError(e);
  }
  if (res.status === 401) throw new RpcError('auth', 'The node refused the RPC credentials.');
  const text = await res.text();
  let replies;
  try { replies = JSON.parse(text); } catch { throw new RpcError('http', `RPC answered with HTTP ${res.status}.`); }
  // A node still starting answers a batch with one error object (code -28 and its init message)
  if (!Array.isArray(replies)) {
    const err = replies && replies.error;
    throw new RpcError(err ? err.code : 'http', err ? err.message : `RPC answered with HTTP ${res.status}.`);
  }
  replies.sort((a, b) => a.id - b.id);
  return replies.map((r) => {
    if (r.error) throw new RpcError(r.error.code, r.error.message);
    return r.result;
  });
}

// Headers more than 30 minutes of blocks behind what the peers announced: the node is still fetching
// headers, and verification progress stays near 0 until they are in
const headersSyncing = (c) => c.ibd && c.headerTarget > 0 && c.headers < c.headerTarget - 60;

async function status() {
  const [chain, net, peers, mempool, mining, uptime, totals] = await rpcBatch([
    ['getblockchaininfo'], ['getnetworkinfo'], ['getpeerinfo'], ['getmempoolinfo'],
    ['getmininginfo'], ['uptime'], ['getnettotals'],
  ]);
  const warnings = [].concat(chain.warnings || [], net.warnings || []).filter(Boolean);
  // Where this node is: the public address most peers say they see it at
  const seen = new Map();
  for (const p of peers) if (p.addrlocal) seen.set(p.addrlocal, (seen.get(p.addrlocal) || 0) + 1);
  const candidates = [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a)
    .concat((net.localaddresses || []).map((a) => (a.address.includes(':') ? `[${a.address}]` : a.address)));
  let home = null;
  for (const a of candidates) if ((home = geo.placeOf(a))) break;
  // Chain height the outbound peers announced, the median so one peer cannot inflate it
  const announced = peers.filter((p) => !p.inbound && p.startingheight > 0)
    .map((p) => p.startingheight).sort((a, b) => a - b);
  const headerTarget = announced.length ? announced[Math.floor(announced.length / 2)] : 0;
  return {
    state: 'running',
    chain: {
      network: chain.chain,
      blocks: chain.blocks,
      headers: chain.headers,
      headerTarget,
      progress: chain.verificationprogress,
      ibd: chain.initialblockdownload,
      sizeOnDisk: chain.size_on_disk,
      pruned: chain.pruned,
      tipTime: chain.time,
    },
    node: {
      version: net.subversion,
      protocol: net.protocolversion,
      uptime,
      connections: net.connections,
      inbound: net.connections_in,
      outbound: net.connections_out,
      active: net.networkactive,
      localAddresses: (net.localaddresses || []).map((a) => `${a.address}:${a.port}`),
      bytesSent: totals.totalbytessent,
      bytesRecv: totals.totalbytesrecv,
      home,
    },
    mempool: { txs: mempool.size, bytes: mempool.bytes, usage: mempool.usage, maxUsage: mempool.maxmempool },
    mining: {
      difficultyX16rt: mining.difficulty_x16rt ?? mining.difficulty,
      difficultyMinotaurx: mining.difficulty_minotaurx ?? null,
      hashrateX16rt: mining.networkhashps_x16rt ?? mining.networkhashps,
      hashrateMinotaurx: mining.networkhashps_minotaurx ?? null,
    },
    peers: peers.map((p) => ({
      id: p.id,
      addr: p.addr,
      network: p.network,
      inbound: p.inbound,
      type: p.connection_type,
      version: p.subver,
      height: p.synced_blocks,
      ping: p.pingtime ?? null,
      since: p.conntime,
      sent: p.bytessent,
      recv: p.bytesrecv,
      place: geo.placeOf(p.addr),
    })),
    warnings,
  };
}

async function latestBlocks() {
  const [height] = await rpcBatch([['getblockcount']]);
  const heights = [];
  for (let h = height; h >= 0 && heights.length < BLOCKS_SHOWN; h--) heights.push(h);
  const hashes = await rpcBatch(heights.map((h) => ['getblockhash', [h]]));
  const headers = await rpcBatch(hashes.map((hash) => ['getblockheader', [hash]]));
  // The proof-of-work type is in bits 16 to 23 of the block version
  return headers.map((b) => ({
    height: b.height, hash: b.hash, time: b.time, txs: b.nTx, algo: ALGOS[(b.version >>> 16) & 0xff] || null,
  }));
}

// Charts: the headers of the last 7 days, read once and then extended as blocks arrive
const ALGOS = ['x16rt', 'minotaurx'];
const DAY = 86400;
const KEEP = 7 * DAY;
const RANGES = { '24h': { span: DAY, bucket: 1800 }, '7d': { span: 7 * DAY, bucket: 7200 } };
const CHUNK = 1000;
let history = []; // [{height, hash, time, algo, diff, txs}] by height
let syncing = null;

async function readHeaders(from, to) {
  const heights = [];
  for (let h = from; h <= to; h++) heights.push(h);
  const hashes = await rpcBatch(heights.map((h) => ['getblockhash', [h]]), 60000);
  const headers = await rpcBatch(hashes.map((hash) => ['getblockheader', [hash]]), 60000);
  return headers.map((b) => ({
    height: b.height, hash: b.hash, time: b.time, algo: ALGOS[(b.version >>> 16) & 0xff] || ALGOS[0],
    diff: b.difficulty, txs: Math.max(0, b.nTx - 1),
  }));
}

async function syncHistory() {
  const [tip] = await rpcBatch([['getblockcount']]);
  // A reorg replaced the newest blocks: drop them and read them again
  while (history.length) {
    const last = history[history.length - 1];
    const [hash] = last.height <= tip ? await rpcBatch([['getblockhash', [last.height]]]) : [null];
    if (hash === last.hash) break;
    history.splice(Math.max(0, history.length - 100));
  }
  const next = history.length ? history[history.length - 1].height + 1 : tip + 1;
  if (tip - next > KEEP / 30) history = []; // more than 7 days of blocks behind: start again
  for (let h = history.length ? next : tip + 1; h <= tip; h += CHUNK) {
    history.push(...await readHeaders(h, Math.min(tip, h + CHUNK - 1)));
  }
  // Back to 7 days before the tip, a chunk at a time so the shorter range is ready first. The
  // chart's first bucket starts at a bucket boundary up to one bucket earlier, plus an hour for
  // block times that run behind the clock.
  const keepFrom = () => (history.length ? history[history.length - 1].time - KEEP - RANGES['7d'].bucket : 0);
  if (!history.length) history = await readHeaders(Math.max(0, tip - CHUNK + 1), tip);
  while (history[0].height > 0 && history[0].time > keepFrom()) {
    const to = history[0].height - 1;
    history.unshift(...await readHeaders(Math.max(0, to - CHUNK + 1), to));
  }
  const cut = history.findIndex((p) => p.time >= keepFrom() - 3600);
  if (cut > 0) history.splice(0, cut);
}

function refreshHistory() {
  if (!syncing) syncing = syncHistory().finally(() => { syncing = null; });
  return syncing;
}

async function charts(rangeName) {
  const [chain] = await rpcBatch([['getblockchaininfo']]);
  if (chain.initialblockdownload) return { state: 'syncing' };
  // The first read of 7 days takes a while; answer with what is there after a few seconds
  const done = await Promise.race([refreshHistory().then(() => true, () => false), sleep(4000).then(() => false)]);
  const { span, bucket } = RANGES[rangeName];
  // Whole buckets only, ending at the last boundary before now
  const end = Math.floor(Date.now() / 1000 / bucket) * bucket;
  const start = end - span;
  // Read far enough, or as far as the chain (or the 7 days kept) goes
  const covered = history.length > 0 && (done || history[0].time <= start || history[0].height === 0);
  if (!covered) {
    const reached = history.length ? end - history[0].time : 0;
    return { state: 'loading', progress: Math.max(0, Math.min(0.99, reached / span)) };
  }
  const buckets = [];
  for (let t = start; t < end; t += bucket) {
    buckets.push({ t, txs: 0, ...Object.fromEntries(ALGOS.map((a) => [a, { blocks: 0, work: 0, diff: 0 }])) });
  }
  for (const p of history) {
    if (p.time < start || p.time >= end) continue;
    const b = buckets[Math.floor((p.time - start) / bucket)];
    const a = b[p.algo];
    a.blocks++;
    a.work += p.diff * 2 ** 32; // work of a block at difficulty 1 is 2^32 hashes
    a.diff += p.diff;
    b.txs += p.txs;
  }
  return {
    state: 'running',
    range: rangeName,
    bucket,
    targetSpacing: 30,
    buckets: buckets.map((b) => ({
      t: b.t,
      txs: b.txs,
      ...Object.fromEntries(ALGOS.map((a) => [a, {
        blocks: b[a].blocks,
        hashrate: b[a].work / bucket,
        difficulty: b[a].blocks ? b[a].diff / b[a].blocks : null,
      }])),
    })),
  };
}

// Settings page: writes SETTINGS_DIR/settings.conf, which the node image reads at each start,
// then stops the node over RPC; its entrypoint starts it again with the new settings.
const SETTINGS_DIR = process.env.SETTINGS_DIR || '';
const SETTINGS_FILE = SETTINGS_DIR && path.join(SETTINGS_DIR, 'settings.conf');
// Only requests from these may change settings: comma-separated host names, or `gateway` for the
// container's default gateway. On umbrelOS the proxy with the login runs on the host, so its
// requests arrive from the gateway; other containers on the shared network connect from their
// own addresses, without the login.
const TRUSTED_PROXY = (process.env.TRUSTED_PROXY || '').split(',').map((s) => s.trim()).filter(Boolean);
const MEMORY_MIB = Math.floor(os.totalmem() / 2 ** 20);
const SETTINGS = [
  { key: 'listen', bool: true, def: 1 },
  // The public address peers reach this node at, when it is not this device's own (port
  // forwarding, a second public IP). Empty: the node learns it from what its peers report.
  { key: 'externalip', text: true, def: '' },
  { key: 'maxconnections', min: 8, max: 1000, def: 125 },
  { key: 'maxuploadtarget', min: 0, max: 10_000_000, def: 0 },
  { key: 'blocksonly', bool: true, def: 0 },
  // The node image's user.conf starts at 1000 MiB
  { key: 'dbcache', min: 100, max: Math.max(1000, Math.floor(MEMORY_MIB / 2)), def: 1000 },
  { key: 'maxmempool', min: 5, max: 2000, def: 300 },
  { key: 'txindex', bool: true, def: 0 },
];

function readSettings() {
  const values = Object.fromEntries(SETTINGS.map((s) => [s.key, s.def]));
  let saved = false;
  try {
    for (const line of fs.readFileSync(SETTINGS_FILE, 'utf8').split('\n')) {
      const m = /^([a-z]+)=(\S+)$/.exec(line.trim());
      if (!m || !(m[1] in values)) continue;
      if (typeof values[m[1]] === 'string') values[m[1]] = m[2];
      else if (/^\d+$/.test(m[2])) values[m[1]] = Number(m[2]);
    }
    saved = true;
  } catch { /* not saved yet: the defaults apply */ }
  return { values, saved };
}

function settingsInfo() {
  if (!SETTINGS_FILE) return { enabled: false };
  const { values, saved } = readSettings();
  return {
    enabled: true,
    saved,
    values,
    limits: Object.fromEntries(SETTINGS.map((s) => [s.key, s.text ? { text: true, def: s.def } : s.bool ? { bool: true, def: s.def } : { min: s.min, max: s.max, def: s.def }])),
    memoryMib: MEMORY_MIB,
  };
}

// Returns an error message, or null after the settings are written and the node told to stop
async function saveSettings(input) {
  if (!input || typeof input !== 'object') return 'Expected the settings as JSON.';
  const lines = ['# Written by the dashboard\'s Settings page. Read by the node at each start.'];
  for (const s of SETTINGS) {
    if (s.text) {
      const v = typeof input[s.key] === 'string' ? input[s.key].trim() : '';
      if (v && !net.isIP(v)) return 'The external address must be an IPv4 or IPv6 address, or empty.';
      if (v) lines.push(`${s.key}=${v}`);
      continue;
    }
    const v = input[s.key];
    if (s.bool ? v !== 0 && v !== 1 : !Number.isInteger(v) || v < s.min || v > s.max) {
      return s.bool ? `${s.key} must be on or off.` : `${s.key} must be a whole number from ${s.min} to ${s.max}.`;
    }
    lines.push(`${s.key}=${v}`);
  }
  const tmp = `${SETTINGS_FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, lines.join('\n') + '\n', { mode: 0o644 });
    fs.renameSync(tmp, SETTINGS_FILE);
  } catch (e) {
    if (e.code === 'EACCES' || e.code === 'EPERM') return `The settings folder cannot be written (${SETTINGS_DIR}). Restarting the app fixes this.`;
    throw e;
  }
  cachedStatus.invalidate();
  await rpcBatch([['stop']]);
  return null;
}

// The IPv4 default gateway, from the kernel's routing table (little-endian hex)
function defaultGateway() {
  try {
    for (const line of fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1)) {
      const [, dest, gw] = line.trim().split(/\s+/);
      if (dest === '00000000' && gw && gw !== '00000000') {
        const n = parseInt(gw, 16);
        return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join('.');
      }
    }
  } catch { /* not Linux */ }
  return null;
}

async function trustedClient(req) {
  if (!TRUSTED_PROXY.length) return true;
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  for (const name of TRUSTED_PROXY) {
    if (name === 'gateway') {
      if (peer === defaultGateway()) return true;
      continue;
    }
    try {
      const addrs = await dns.lookup(name, { all: true });
      if (addrs.some((a) => a.address.replace(/^::ffff:/, '') === peer)) return true;
    } catch { /* not on this network */ }
  }
  return false;
}

async function settingsPost(req, res) {
  if (!SETTINGS_FILE) return sendJson(res, 404, { error: 'Settings are not enabled.' });
  // A form on another site cannot send JSON, and a script there is stopped by the Origin check
  const origin = req.headers.origin;
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')
      || (origin && (() => { try { return new URL(origin).host !== req.headers.host; } catch { return true; } })())) {
    return sendJson(res, 403, { error: 'Refused.' });
  }
  if (!await trustedClient(req)) return sendJson(res, 403, { error: 'Settings can only be changed through the app\'s own page.' });
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) return sendJson(res, 413, { error: 'Too large.' });
  }
  let input;
  try { input = JSON.parse(body); } catch { input = null; }
  try {
    const error = await saveSettings(input);
    sendJson(res, error ? 400 : 200, error ? { error } : { ok: true });
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: e instanceof RpcError ? `Saved, but the node could not be restarted: ${e.message}` : 'The settings could not be saved.' });
  }
}

// Repeated page loads and several open tabs share one RPC round per interval. Callers that arrive
// while a round is in flight share it however long it takes: on a busy node a new round beside
// it would only queue behind the first. A thrown error is never kept.
function cached(fn, ms) {
  let at = 0;
  let live = 0;
  let pending = null;
  const get = () => {
    if (pending && Date.now() - at < live) return pending;
    at = Date.now();
    live = Infinity;
    pending = fn().then(
      (value) => { live = ms; return value; },
      // Both: the in-flight lifetime set above would otherwise outlive the round that failed
      (e) => { at = 0; live = 0; throw e; },
    );
    return pending;
  };
  // A new block makes the cached round out of date
  get.invalidate = () => { at = 0; live = 0; };
  return get;
}
const cachedStatus = cached(status, 2000);

// The last full reading, for a page that opens while the node is too busy to give one
let lastStatus = null;
const STATUS_PATIENCE = 3000;

// /api/status. A node verifying blocks can take tens of seconds to answer. Once a reading is in
// hand, the page gets that one (marked busy, with the live height) after a few seconds instead
// of a blank page; the slow round carries on and replaces it when it lands.
async function statusApi() {
  const round = cachedStatus().then((s) => { lastStatus = { status: s, at: Date.now() }; return s; });
  if (!lastStatus) return round;
  const s = await Promise.race([round, sleep(STATUS_PATIENCE).then(() => null)]);
  round.catch(() => {}); // still running; its failure is reported by the next request
  if (s) return s;
  throw new RpcError('busy', 'The node is busy verifying blocks and has not answered yet.');
}

// For the home-screen widgets: a fresh reading, or while the node is busy the last one with the
// live height
async function widgetStatus() {
  try {
    return await statusApi();
  } catch (e) {
    if (!(e instanceof RpcError && e.code === 'busy' && lastStatus)) throw e;
    const s = lastStatus.status;
    return liveTip ? { ...s, chain: { ...s.chain, blocks: Math.max(s.chain.blocks, liveTip.height) } } : s;
  }
}
const cachedBlocks = cached(latestBlocks, 5000);
const cachedCharts = Object.fromEntries(Object.keys(RANGES).map((r) => [r, cached(() => charts(r), 5000)]));

// Live updates: one long-poll on the node for every open page, passed on as server-sent events
const clients = new Set();
const MAX_CLIENTS = 64;

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(msg);
}

// The tip as waitfornewblock last gave it. That call takes cs_main twice, briefly, to read the
// tip; a full reading takes it once per call in the batch. Always waiting, it gets in between
// blocks, so the height it last gave keeps moving while a full reading is still queued.
let liveTip = null;

async function watchBlocks() {
  let tip = null;
  for (;;) {
    try {
      // Returns when the tip moves away from `tip`, or with the same tip after 30 s. The first
      // call, with no tip yet, returns the current one at once.
      const [block] = await rpcBatch([['waitfornewblock', tip ? [30000, tip] : [1]]], 45000);
      if (block && block.hash && /[1-9a-f]/.test(block.hash)) liveTip = { height: block.height, at: Date.now() };
      if (!tip && block) { tip = block.hash; continue; }
      if (block && block.hash && block.hash !== tip) {
        tip = block.hash;
        cachedStatus.invalidate();
        cachedBlocks.invalidate();
        for (const c of Object.values(cachedCharts)) c.invalidate();
        broadcast('block', { height: block.height, hash: block.hash });
      }
      // While syncing blocks arrive many times a second; one event a second is plenty
      await sleep(1000);
    } catch {
      tip = null;
      await sleep(5000);
    }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function events(req, res) {
  if (clients.size >= MAX_CLIENTS) return send(res, 503, 'text/plain', 'Too many open pages');
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    ...SECURITY_HEADERS,
  });
  res.write('retry: 5000\n\n');
  clients.add(res);
  // Proxies close connections that stay silent for too long
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
}

// Widgets for the umbrelOS home screen. umbreld fetches these on the app network and draws
// them; `text` and `subtext` of a four-stats item are a value and its unit.
function splitUnits(n, units, step) {
  let i = 0;
  while (n >= step && i < units.length - 1) { n /= step; i++; }
  return { text: i === 0 || n >= 100 ? String(Math.round(n)) : n.toFixed(1), subtext: units[i] };
}
const bytesItem = (n) => splitUnits(n || 0, ['B', 'kB', 'MB', 'GB', 'TB'], 1000);
const hashItem = (n) => splitUnits(n || 0, ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s'], 1000);

async function widgetStats() {
  let s;
  try { s = await widgetStatus(); } catch { s = null; }
  const ok = s && s.state === 'running';
  const dash = { text: '–', subtext: '' };
  return {
    type: 'four-stats',
    refresh: '5s',
    link: '',
    items: [
      { title: 'Connections', ...(ok ? { text: String(s.node.connections), subtext: 'peers' } : dash) },
      { title: 'Mempool', ...(ok ? bytesItem(s.mempool.bytes) : dash) },
      { title: 'X16RT', ...(ok ? hashItem(s.mining.hashrateX16rt) : dash) },
      { title: 'MinotaurX', ...(ok ? hashItem(s.mining.hashrateMinotaurx) : dash) },
    ],
  };
}

async function widgetSync() {
  const widget = (text, progress, progressLabel) =>
    ({ type: 'text-with-progress', refresh: '2s', link: '', title: 'Blockchain sync', text, progress, progressLabel });
  let s;
  try { s = await widgetStatus(); } catch (e) {
    s = e instanceof RpcError ? { state: e.code === -28 || e.code === 'unreachable' ? 'starting' : e.code === 'busy' ? 'busy' : 'error', message: e.message } : null;
  }
  // Busy with no reading yet: a node that started mid-sync
  if (s && s.state === 'busy') return widget('Syncing', 0, liveTip ? `Block ${liveTip.height.toLocaleString('en-US')}` : 'Busy verifying blocks');
  if (!s || s.state === 'error') return widget('Error', 0, s ? s.message : 'Internal error.');
  if (s.state === 'starting') {
    const m = /(\d+)%\s*$/.exec(s.message || '');
    return widget('Starting', m ? Number(m[1]) / 100 : 0, (s.message || '').replace(/\s*\d+%\s*$/, ''));
  }
  const { blocks, headers, headerTarget, ibd, progress } = s.chain;
  if (!ibd && blocks >= headers - 1) return widget('100%', 1, 'Synced');
  if (headersSyncing(s.chain)) {
    const hp = Math.floor((headers / headerTarget) * 10000) / 100;
    return widget(`${hp}%`, hp / 100, `Headers ${headers.toLocaleString('en-US')} of ${headerTarget.toLocaleString('en-US')}`);
  }
  // Floored so it never reads 100% before the tip
  const pct = Math.floor(progress * 10000) / 100;
  return widget(`${pct}%`, pct / 100, `Block ${blocks.toLocaleString('en-US')} of ${headers.toLocaleString('en-US')}`);
}

const PUBLIC = path.join(__dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8',
};
// Only the files present at start are served; nothing outside public/ can be named in a URL
const FILES = new Map();
(function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full);
    else FILES.set('/' + path.relative(PUBLIC, full).split(path.sep).join('/'), full);
  }
})(PUBLIC);

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function send(res, code, type, body, extra = {}) {
  res.writeHead(code, { 'Content-Type': type, ...SECURITY_HEADERS, ...extra });
  res.end(body);
}

function sendJson(res, code, value) {
  send(res, code, 'application/json; charset=utf-8', JSON.stringify(value), { 'Cache-Control': 'no-store' });
}

async function api(res, fn) {
  try {
    sendJson(res, 200, await fn());
  } catch (e) {
    if (e instanceof RpcError) {
      // Three different things, and the page shows each of them differently: a node that has not
      // finished starting, one that is alive but too busy to answer, and a real failure. A busy
      // node still says how far it has got, through the block watcher.
      const state = e.code === -28 || e.code === 'unreachable' ? 'starting' : e.code === 'busy' ? 'busy' : 'error';
      const busy = state === 'busy';
      const tip = busy && liveTip ? liveTip : undefined;
      const last = busy && fn === statusApi && lastStatus ? lastStatus : undefined;
      sendJson(res, 200, { state, message: e.message, tip, last: last && last.status, lastAt: last && last.at });
    } else {
      console.error(e);
      sendJson(res, 500, { state: 'error', message: 'Internal error.' });
    }
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/api/settings') return settingsPost(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');
  if (url.pathname === '/api/settings') return sendJson(res, 200, settingsInfo());
  if (url.pathname === '/api/status') return api(res, statusApi);
  if (url.pathname === '/api/blocks') return api(res, cachedBlocks);
  if (url.pathname === '/api/events') return events(req, res);
  if (url.pathname === '/api/charts') return api(res, cachedCharts[url.searchParams.get('range')] || cachedCharts['24h']);
  if (url.pathname === '/api/connect') return sendJson(res, 200, CONNECT);
  if (url.pathname === '/api/widget/stats') return widgetStats().then((w) => sendJson(res, 200, w));
  if (url.pathname === '/api/widget/sync') return widgetSync().then((w) => sendJson(res, 200, w));
  const file = FILES.get(url.pathname === '/' ? '/index.html' : url.pathname);
  if (!file) return send(res, 404, 'text/plain', 'Not found');
  const type = TYPES[path.extname(file)] || 'application/octet-stream';
  // Page code is revalidated so an updated image takes effect at once; fonts and logos rarely change
  const cache = /\.(ttf|svg)$|globe-land\.json$/.test(file) ? 'public, max-age=86400' : 'no-cache';
  send(res, 200, type, fs.readFileSync(file), { 'Cache-Control': cache });
});

// Started as root (the Umbrel app does this), only to hand the settings folder to the user the
// server runs as: an app update has Docker create a new folder, owned by root. Then drops to it.
if (process.getuid && process.getuid() === 0) {
  const [uid, gid] = (process.env.RUN_AS || '1000:1000').split(':').map(Number);
  if (SETTINGS_DIR) {
    fs.mkdirSync(SETTINGS_DIR, { recursive: true });
    fs.chownSync(SETTINGS_DIR, uid, gid);
    try { fs.chownSync(SETTINGS_FILE, uid, gid); } catch { /* not saved yet */ }
  }
  process.setgroups([]);
  process.setgid(gid);
  process.setuid(uid);
}

server.listen(PORT, () => console.log(`Avian Core dashboard on port ${PORT}, node RPC at ${RPC_URL}`));
watchBlocks();
// Node as PID 1 ignores SIGTERM unless told otherwise; nothing here needs flushing
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => process.exit(0));
