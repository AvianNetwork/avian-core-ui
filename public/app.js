'use strict';

const $ = (id) => document.getElementById(id);
const STATUS_MS = 5000;
const BLOCKS_MS = 15000;
const NETWORK_NAMES = { main: '', test: 'Testnet', regtest: 'Regtest', signet: 'Signet' };

const fmtInt = (n) => (n == null ? '–' : Number(n).toLocaleString('en-US'));

function fmtUnits(n, units, step) {
  if (n == null || !isFinite(n)) return '–';
  let i = 0;
  while (Math.abs(n) >= step && i < units.length - 1) { n /= step; i++; }
  return `${n.toFixed(i === 0 ? 0 : n < 10 ? 2 : n < 100 ? 1 : 0)} ${units[i]}`;
}
const fmtBytes = (n) => fmtUnits(n, ['B', 'kB', 'MB', 'GB', 'TB'], 1000);
const fmtHash = (n) => fmtUnits(n, ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s'], 1000);

function fmtDifficulty(n) {
  if (n == null) return '–';
  if (n >= 1000) return fmtInt(Math.round(n));
  if (n < 0.001) return Number(n).toExponential(3);
  return String(Number(n.toPrecision(5)));
}

function fmtDuration(s) {
  if (s == null) return '–';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtAgo(unix) {
  const s = Math.max(0, Math.round(Date.now() / 1000 - unix));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function setPill(kind, text) {
  const pill = $('pill');
  pill.className = `pill pill-${kind}`;
  pill.textContent = text;
}

// Top line of the globe card: "Running for 20 hours"
function setState(kind, word, extra = '') {
  $('state-dot').className = `dot ${kind}`;
  $('state-word').textContent = word;
  $('state-for').textContent = extra;
}

function fmtLong(s) {
  const units = [[86400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [n, name] of units) {
    const v = Math.floor(s / n);
    if (v >= 1) return `${v} ${name}${v === 1 ? '' : 's'}`;
  }
  return 'less than a minute';
}

function setBar(fraction) {
  const fill = $('bar-fill');
  if (fraction == null) { fill.classList.add('indeterminate'); fill.style.width = ''; return; }
  fill.classList.remove('indeterminate');
  fill.style.width = `${Math.min(100, Math.max(0, fraction * 100))}%`;
}

async function getJson(path) {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// While the node starts, RPC returns its start-up message; a trailing "N%" drives the bar
function showStarting(message) {
  setPill('wait', 'Starting');
  setState('', 'Starting');
  const m = /(\d+)%\s*$/.exec(message || '');
  $('sync-word').textContent = 'Starting';
  $('sync-pct').textContent = m ? `${m[1]}%` : '';
  setBar(m ? Number(m[1]) / 100 : null);
  $('sync-note').textContent = lastUpdate
    ? `${message || 'The node is starting.'} The figures below are from ${timeOf(lastUpdate)}.`
    : (message || 'The node is starting.');
}

function showError(message) {
  setPill('bad', 'Error');
  setState('bad', 'Error');
  $('sync-note').textContent = message;
  setBar(0);
}

// A node that is busy verifying blocks stops answering for a while. It is neither starting nor
// broken, and the figures on the page are no longer current: they are dimmed, and the note says
// when they are from. A syncing node is busy most of the time, which is the sync and not a fault;
// the block watcher still knows the height, so the count keeps moving.
function showBusy(message, tip) {
  if (!lastUpdate) return showStarting(tip ? `${message} It has reached block ${fmtInt(tip.height)}.` : message);
  document.body.classList.add('stale');
  if (lastChain && !lastChain.synced) {
    setPill('sync', 'Synchronising');
    setState('sync', lastChain.headersSyncing ? 'Downloading headers' : 'Verifying blocks');
    showSyncHeight(tip ? tip.height : lastChain.blocks);
    return;
  }
  setPill('wait', 'Busy');
  setState('', 'Busy');
  $('sync-note').textContent = `${message} The figures below are from ${timeOf(lastUpdate)}.`;
}

// While syncing: the height from the latest block event or busy answer, against the headers from
// the last full reading. Fetching headers, the height does not move and the note stays on them.
function showSyncHeight(height) {
  if (!lastChain || height == null) return;
  const stale = document.body.classList.contains('stale');
  if (lastChain.headersSyncing) {
    if (stale) $('sync-note').textContent = `Downloading block headers · the node is busy, so the figures are from ${timeOf(lastUpdate)}.`;
    return;
  }
  const headers = Math.max(lastChain.headers, height);
  $('sync-note').textContent = stale
    ? `Block ${fmtInt(height)} of ${fmtInt(headers)} · the node is busy verifying blocks, so the other figures are from ${timeOf(lastUpdate)}.`
    : `Block ${fmtInt(height)} of ${fmtInt(headers)}${lastChain.from ? ` · verifying blocks from ${lastChain.from}` : ''}`;
}
let lastChain = null;
const timeOf = (ms) => new Date(ms).toLocaleTimeString();

function renderStatus(s) {
  const { chain, node, mempool, mining } = s;
  const synced = !chain.ibd && chain.blocks >= chain.headers - 1;
  const net = NETWORK_NAMES[chain.network] ?? chain.network;

  $('version').textContent = `${node.version.replace(/^\/|\/$/g, '').replace(':', ' ')}`;
  $('network').hidden = !net;
  $('network').textContent = net;

  if (!node.active) setPill('bad', 'Network off');
  else if (node.connections === 0) setPill('wait', 'No peers');
  else if (synced) setPill('ok', 'Synchronised');
  else setPill('sync', 'Synchronising');

  if (!node.active) setState('bad', 'Network off');
  else setState(synced ? 'ok' : 'sync', 'Running', `for ${fmtLong(node.uptime)}`);

  // Until the headers are in, verification progress stays near 0: show the headers instead
  const headersSyncing = !synced && chain.ibd && chain.headerTarget > 0 && chain.headers < chain.headerTarget - 60;
  lastChain = {
    synced, headersSyncing, blocks: chain.blocks, headers: chain.headers,
    from: chain.tipTime ? new Date(chain.tipTime * 1000).toLocaleDateString() : null,
  };
  const frac = synced ? 1 : headersSyncing ? chain.headers / chain.headerTarget : chain.progress;
  const pct = frac * 100;
  $('sync-word').textContent = synced ? 'Synchronised' : headersSyncing ? 'Headers' : 'Synchronising';
  $('sync-pct').textContent = synced ? '100%' : `${pct >= 99.99 ? 99.99 : pct.toFixed(2)}%`;
  setBar(frac);
  $('sync-note').textContent = synced
    ? `Block ${fmtInt(chain.blocks)} · latest block ${fmtAgo(chain.tipTime)}`
    : headersSyncing
      ? `Downloading block headers: ${fmtInt(chain.headers)} of ${fmtInt(chain.headerTarget)} · block verification follows`
      : `Block ${fmtInt(chain.blocks)} of ${fmtInt(chain.headers)} · verifying blocks from ${new Date(chain.tipTime * 1000).toLocaleDateString()}`;

  const placed = s.peers.filter((p) => p.place).map((p) => ({ ...p.place, inbound: p.inbound }));
  if (window.avianGlobe) window.avianGlobe.update(node.home, placed);
  const off = s.peers.length - placed.length;
  $('globe-note').textContent = !s.peers.length ? ''
    : `${placed.length} of ${s.peers.length} peers on the map${off ? ` · ${off} not located (Tor, I2P or private)` : ''}`;

  $('peers').textContent = fmtInt(node.connections);
  $('peers-split').textContent = `${fmtInt(node.inbound)} in · ${fmtInt(node.outbound)} out`;
  $('mempool').textContent = `${fmtInt(mempool.txs)} tx`;
  $('mempool-size').textContent = `${fmtBytes(mempool.usage)} of ${fmtBytes(mempool.maxUsage)} used`;
  $('disk').textContent = fmtBytes(chain.sizeOnDisk);
  $('disk-note').textContent = chain.pruned ? 'Pruned' : 'Full chain';
  $('uptime').textContent = fmtDuration(node.uptime);
  $('traffic').textContent = `↑ ${fmtBytes(node.bytesSent)} · ↓ ${fmtBytes(node.bytesRecv)}`;

  $('hash-x16rt').textContent = fmtHash(mining.hashrateX16rt);
  $('diff-x16rt').textContent = fmtDifficulty(mining.difficultyX16rt);
  $('hash-minotaurx').textContent = fmtHash(mining.hashrateMinotaurx);
  $('diff-minotaurx').textContent = fmtDifficulty(mining.difficultyMinotaurx);

  const warnings = $('warnings');
  warnings.replaceChildren(...s.warnings.map((w) => {
    const div = document.createElement('div');
    div.className = 'card warning small';
    div.textContent = w;
    return div;
  }));

  const rows = s.peers
    .slice()
    .sort((a, b) => Number(a.inbound) - Number(b.inbound) || a.since - b.since)
    .map((p) => {
      const tr = document.createElement('tr');
      const cells = [
        [p.addr, 'mono'],
        [p.inbound ? 'Inbound' : 'Outbound'],
        [p.version.replace(/^\/|\/$/g, '')],
        [p.height >= 0 ? fmtInt(p.height) : '–', 'num mono'],
        [p.ping == null ? '–' : `${Math.round(p.ping * 1000)} ms`, 'num'],
        [fmtDuration(Date.now() / 1000 - p.since), 'num'],
      ];
      for (const [text, cls] of cells) {
        const td = document.createElement('td');
        td.textContent = text;
        if (cls) td.className = cls;
        tr.append(td);
      }
      return tr;
    });
  if (rows.length) $('peer-rows').replaceChildren(...rows);
  else $('peer-rows').innerHTML = '<tr><td colspan="6" class="muted">No peers yet.</td></tr>';

  localAddresses = node.localAddresses;
  renderP2p();
}

function renderBlocks(blocks) {
  const items = blocks.map((b) => {
    const li = document.createElement('li');
    const h = document.createElement('span');
    h.className = 'h mono';
    h.textContent = fmtInt(b.height);
    const algo = document.createElement('span');
    if (b.algo) {
      const name = b.algo.toLowerCase();
      algo.className = `algo algo-${name === 'minotaurx' ? 'minotaurx' : 'x16rt'}`;
      algo.textContent = name === 'minotaurx' ? 'MinotaurX' : b.algo.toUpperCase();
    }
    const hash = document.createElement('span');
    hash.className = 'hash mono small';
    hash.textContent = b.hash;
    hash.title = b.hash;
    const when = document.createElement('span');
    when.className = 'when small';
    when.textContent = `${fmtInt(b.txs)} tx · ${fmtAgo(b.time)}`;
    li.append(h, algo, hash, when);
    if (b.hash === newHash) li.className = 'new';
    return li;
  });
  $('blocks').replaceChildren(...items);
  newHash = null; // highlight once, not again on the next poll
}

let lastUpdate = 0;
async function pollStatus() {
  let current = false;
  try {
    const s = await getJson('api/status');
    current = s.state === 'running';
    if (current) { renderStatus(s); lastUpdate = Date.now(); }
    else if (s.state === 'busy') {
      // A page opened while the node is busy starts from the server's last reading
      if (!lastUpdate && s.last) { renderStatus(s.last); lastUpdate = s.lastAt; }
      showBusy(s.message, s.tip);
    } else if (s.state === 'starting') showStarting(s.message);
    else showError(s.message);
  } catch {
    setPill('bad', 'Offline');
    setState('bad', 'Offline');
    $('sync-note').textContent = 'The dashboard cannot reach its server.';
  }
  // Everything outside the hero was drawn from the last good reading. If that is not this one, it
  // is out of date and must not be shown as though it were live.
  document.body.classList.toggle('stale', !current && lastUpdate > 0);
  // The time of the last reading that worked: a failed attempt changed nothing on screen
  showUpdated();
}

function showUpdated() {
  const when = lastUpdate ? `Updated ${new Date(lastUpdate).toLocaleTimeString()}` : 'Not updated yet';
  $('updated').textContent = live ? `Live · ${when}` : when;
  $('updated').classList.toggle('live', live);
}

async function pollBlocks() {
  try {
    const b = await getJson('api/blocks');
    if (Array.isArray(b)) renderBlocks(b);
  } catch { /* the status poll reports the outage */ }
}

// Connect tab
let connect = null;
let localAddresses = [];
function renderP2p() {
  if (!connect) return;
  const host = localAddresses.length ? localAddresses[0].replace(/:\d+$/, '') : location.hostname;
  $('p2p-addr').textContent = `${host.includes(':') ? `[${host}]` : host}:${connect.p2pPort}`;
}
async function loadConnect() {
  try {
    connect = await getJson('api/connect');
  } catch { return; }
  $('rpc-host').textContent = connect.rpcHost;
  $('rpc-port').textContent = connect.rpcPort;
  renderP2p();
}

// navigator.clipboard needs HTTPS or localhost; an Umbrel page is plain http://umbrel.local,
// so fall back to copying from a selected, off-screen text field
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0';
  document.body.appendChild(field);
  field.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  field.remove();
  return ok;
}

document.querySelectorAll('.copy').forEach((btn) => btn.addEventListener('click', async () => {
  const text = $(btn.dataset.copy).textContent;
  btn.textContent = (await copyText(text)) ? 'Copied' : 'Copy failed';
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
}));

document.querySelectorAll('.tabs button').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach((b) => {
    const on = b === btn;
    b.setAttribute('aria-selected', String(on));
    $(`tab-${b.dataset.tab}`).hidden = !on;
  });
}));

// Live updates: the server sends an event the moment the node accepts a block
let live = false;
let newHash = null;
function connectEvents() {
  if (!window.EventSource) return;
  const es = new EventSource('api/events');
  es.onopen = () => { live = true; showUpdated(); };
  es.onerror = () => { live = false; showUpdated(); }; // EventSource reconnects by itself
  es.addEventListener('block', (e) => {
    let data = null;
    try { data = JSON.parse(e.data); } catch { /* an event without a body still means a block */ }
    // Syncing, blocks arrive every second and each full reading competes with the sync for the
    // node's main lock: move the count, and leave the rest to the regular poll
    if (lastChain && !lastChain.synced) {
      if (data) showSyncHeight(data.height);
      return;
    }
    newHash = data ? data.hash : null;
    pollStatus();
    pollBlocks();
    if (window.avianGlobe) window.avianGlobe.block();
    if (window.avianCharts) window.avianCharts.block();
  });
}

pollStatus();
pollBlocks();
loadConnect();
connectEvents();
setInterval(pollStatus, STATUS_MS);
// Without live updates the list is polled; with them this only catches up after a reconnect
setInterval(() => { if (!live) pollBlocks(); }, BLOCKS_MS);
setInterval(() => { if (live) pollBlocks(); }, BLOCKS_MS * 8);
