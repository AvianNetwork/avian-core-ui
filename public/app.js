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
  $('sync-label').textContent = 'Starting';
  const m = /(\d+)%\s*$/.exec(message || '');
  $('sync-pct').textContent = m ? `${m[1]}%` : '…';
  setBar(m ? Number(m[1]) / 100 : null);
  $('sync-note').textContent = message || 'The node is starting.';
}

function showError(message) {
  setPill('bad', 'Error');
  $('sync-note').textContent = message;
  setBar(0);
}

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

  const pct = synced ? 100 : chain.progress * 100;
  $('sync-label').textContent = 'Synchronisation';
  $('sync-pct').textContent = synced ? '100%' : `${pct >= 99.99 ? 99.99 : pct.toFixed(2)}%`;
  setBar(synced ? 1 : chain.progress);
  $('height').textContent = fmtInt(chain.blocks);
  $('height-of').textContent = synced ? 'Up to date' : `of ${fmtInt(chain.headers)} headers`;
  $('sync-note').textContent = synced
    ? `Latest block ${fmtAgo(chain.tipTime)}.`
    : `Verifying blocks. The latest block so far is from ${new Date(chain.tipTime * 1000).toLocaleDateString()}.`;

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
    return li;
  });
  $('blocks').replaceChildren(...items);
}

let lastUpdate = 0;
async function pollStatus() {
  try {
    const s = await getJson('api/status');
    if (s.state === 'running') renderStatus(s);
    else if (s.state === 'starting') showStarting(s.message);
    else showError(s.message);
    lastUpdate = Date.now();
  } catch {
    setPill('bad', 'Offline');
    $('sync-note').textContent = 'The dashboard cannot reach its server.';
  }
  $('updated').textContent = lastUpdate ? `Updated ${new Date(lastUpdate).toLocaleTimeString()}` : 'Not updated yet';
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
  $('rpc-user').textContent = connect.rpcUser;
  $('rpc-pass').dataset.secret = connect.rpcPass;
  renderP2p();
}

$('reveal').addEventListener('click', (e) => {
  const pass = $('rpc-pass');
  const shown = e.target.textContent === 'Hide';
  pass.textContent = shown ? '••••••••••••' : pass.dataset.secret;
  e.target.textContent = shown ? 'Show' : 'Hide';
});

document.querySelectorAll('.copy').forEach((btn) => btn.addEventListener('click', async () => {
  const el = $(btn.dataset.copy);
  const text = el.dataset.secret ?? el.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy failed';
  }
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
}));

document.querySelectorAll('.tabs button').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach((b) => {
    const on = b === btn;
    b.setAttribute('aria-selected', String(on));
    $(`tab-${b.dataset.tab}`).hidden = !on;
  });
}));

pollStatus();
pollBlocks();
loadConnect();
setInterval(pollStatus, STATUS_MS);
setInterval(pollBlocks, BLOCKS_MS);
