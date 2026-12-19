#!/usr/bin/env node
// Relative Rotation Graph generator. No dependencies (Node 18+).
//
//   node rrg.js --serve                  -> live page at http://localhost:8765 with ticker search
//                                           for a Custom watchlist (needs this server running)
//   node rrg.js                          -> every preset in one static page with a dropdown (rrg.html)
//   node rrg.js --preset mag7            -> one preset (see `node rrg.js --list`)
//   node rrg.js --preset tech,energy     -> several presets in one page
//   node rrg.js --tickers AAPL,MSFT,NVDA --bench QQQ --out custom.html
//
// Options:
//   --preset   preset key(s), comma list, or "all" (default all)
//   --tickers  custom comma list (overrides --preset) --bench  benchmark for --tickers (SPY)
//   --window   z-score lookback in bars (14)          --tail   default tail length (10)
//   --smooth   EMA smoothing in bars (3; 1 = off)     --out    output HTML file (rrg.html)
//   --serve    run the live server instead of writing a file   --port  server port (8765)
//   --artifact [dir]  write index.html + data.json + data-1d.json for publishing as a claude.ai artifact, plus
//                     prices for every US stock and ETF (see universe.js); --presets-only skips those
//   --site [dir]      same files as a normal website (GitHub Pages); stops with an error if prices are missing
//
// Every page has a Weekly / Daily switch: weekly bars cover 3 years, daily bars 1 year (see INTERVALS).
//   --list     print the presets and exit
//
// Method: open approximation of the JdK RS-Ratio / RS-Momentum (the original is proprietary).
//   RS          = EMA(100 * price / benchmark, smooth)
//   RS-Ratio    = EMA(100 + zscore(RS over `window` bars), smooth)
//   RS-Momentum = EMA(100 + zscore(1-bar change of RS-Ratio over `window` bars), smooth)
//
// Sector component lists are the largest holdings of each SPDR sector ETF (roughly late 2026).
// Holdings drift over time, so edit the lists below when they change.

const fs = require('fs');
const path = require('path');

// Friendlier display names than Yahoo's fund names.
const GLOBAL_NAMES = {
  ACWI: 'MSCI All Country World', EWC: 'Canada', EWW: 'Mexico', EWZ: 'Brazil', EWU: 'United Kingdom',
  EWG: 'Germany', EWQ: 'France', EWL: 'Switzerland', EWJ: 'Japan', MCHI: 'China', INDA: 'India', EWY: 'South Korea',
  EWT: 'Taiwan', EWA: 'Australia',
  '^GSPC': 'S&P 500 (US)', '^GSPTSE': 'TSX (Canada)', '^MXX': 'IPC (Mexico)', '^BVSP': 'Bovespa (Brazil)',
  '^FTSE': 'FTSE 100 (UK)', '^GDAXI': 'DAX (Germany)', '^FCHI': 'CAC 40 (France)', '^STOXX50E': 'Euro Stoxx 50',
  '^N225': 'Nikkei 225 (Japan)', '^HSI': 'Hang Seng (Hong Kong)', '000001.SS': 'Shanghai Composite (China)',
  '^BSESN': 'Sensex (India)', '^KS11': 'KOSPI (South Korea)', '^TWII': 'TAIEX (Taiwan)', '^AXJO': 'ASX 200 (Australia)',
};
const displayName = (sym, fallback) => GLOBAL_NAMES[sym] || SECTOR_NAMES[sym] || fallback;

const SECTOR_NAMES = {
  XLK: 'Technology', XLF: 'Financials', XLV: 'Health Care', XLE: 'Energy',
  XLI: 'Industrials', XLY: 'Cons. Discretionary', XLP: 'Cons. Staples',
  XLU: 'Utilities', XLB: 'Materials', XLRE: 'Real Estate', XLC: 'Communication',
};

const PRESETS = {
  sectors:     { label: 'S&P 500 sectors vs SPY',       bench: 'SPY',  tickers: Object.keys(SECTOR_NAMES) },
  // Country ETFs all trade in USD on US exchanges, so this compares markets like for like.
  global:      { label: 'Global markets (country ETFs) vs ACWI', bench: 'ACWI', names: { SPY: 'United States' },
                 tickers: ['SPY', 'EWC', 'EWW', 'EWZ', 'EWU', 'EWG', 'EWQ', 'EWL', 'EWJ', 'MCHI', 'INDA', 'EWY', 'EWT', 'EWA'] },
  // The indexes themselves, in each market's local currency (currency moves are not removed).
  globalidx:   { label: 'Global indexes (local currency) vs ACWI', bench: 'ACWI',
                 tickers: ['^GSPC', '^GSPTSE', '^MXX', '^BVSP', '^FTSE', '^GDAXI', '^FCHI', '^STOXX50E', '^N225', '^HSI', '000001.SS', '^BSESN', '^KS11', '^TWII', '^AXJO'] },
  mag7:        { label: 'Magnificent 7 vs QQQ',         bench: 'QQQ',  tickers: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'TSLA'] },
  mag7spy:     { label: 'Magnificent 7 vs SPY',         bench: 'SPY',  tickers: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'TSLA'] },
  // Space: the two space ETFs plus the main listed launch, satellite and lunar names.
  space:       { label: 'Space stocks & ETFs vs SPY',  bench: 'SPY',
                 tickers: ['UFO', 'ARKX', 'RKLB', 'ASTS', 'LUNR', 'PL', 'RDW', 'BKSY', 'IRDM', 'VSAT', 'GSAT', 'FLY'] },
  // UFO's holdings weighted 1% or more (Procure holdings file, 2026-12-10), measured against the fund itself.
  // Foreign listings are in local currency, so currency moves vs the USD fund show up in their rotation.
  ufo:         { label: 'UFO holdings (1%+ weight) vs UFO', bench: 'UFO',
                 tickers: ['SPCX', 'SIRI', 'GRMN', 'ECHO', 'TRMB', 'VSAT', 'RKLB', 'MDA.TO', 'GSAT', 'IRDM', 'LMT', 'HONA', 'NOC', 'LHX',
                           'RTX', 'PL', 'AIR.PA', 'ASTS', 'BA', 'FLY', 'SESG.PA', 'CMCSA', 'RDW', '9412.T', 'HAWK', 'LUNR', 'AVIO.MI'] },
  tech:        { label: 'Technology (XLK) components',  bench: 'XLK',  tickers: ['NVDA', 'AAPL', 'MSFT', 'AVGO', 'ORCL', 'PLTR', 'AMD', 'CSCO', 'IBM', 'CRM', 'MU', 'INTU'] },
  financials:  { label: 'Financials (XLF) components',  bench: 'XLF',  tickers: ['BRK-B', 'JPM', 'V', 'MA', 'BAC', 'WFC', 'GS', 'MS', 'C', 'AXP', 'SCHW', 'BLK'] },
  healthcare:  { label: 'Health Care (XLV) components', bench: 'XLV',  tickers: ['LLY', 'JNJ', 'ABBV', 'UNH', 'MRK', 'ABT', 'TMO', 'ISRG', 'AMGN', 'BSX', 'PFE', 'GILD'] },
  energy:      { label: 'Energy (XLE) components',      bench: 'XLE',  tickers: ['XOM', 'CVX', 'COP', 'WMB', 'EOG', 'KMI', 'PSX', 'SLB', 'MPC', 'OKE', 'VLO'] },
  industrials: { label: 'Industrials (XLI) components', bench: 'XLI',  tickers: ['GE', 'CAT', 'RTX', 'UBER', 'GEV', 'BA', 'HON', 'UNP', 'ETN', 'DE', 'LMT', 'ADP'] },
  discretionary:{ label: 'Cons. Discretionary (XLY) components', bench: 'XLY', tickers: ['AMZN', 'TSLA', 'HD', 'MCD', 'BKNG', 'TJX', 'LOW', 'SBUX', 'ORLY', 'NKE', 'CMG'] },
  staples:     { label: 'Cons. Staples (XLP) components', bench: 'XLP', tickers: ['WMT', 'COST', 'PG', 'KO', 'PM', 'PEP', 'MDLZ', 'MO', 'CL', 'TGT', 'KMB'] },
  utilities:   { label: 'Utilities (XLU) components',   bench: 'XLU',  tickers: ['NEE', 'SO', 'CEG', 'DUK', 'VST', 'AEP', 'SRE', 'D', 'EXC', 'XEL', 'PCG'] },
  materials:   { label: 'Materials (XLB) components',   bench: 'XLB',  tickers: ['LIN', 'SHW', 'NEM', 'ECL', 'APD', 'FCX', 'CTVA', 'MLM', 'VMC', 'NUE', 'DD'] },
  realestate:  { label: 'Real Estate (XLRE) components', bench: 'XLRE', tickers: ['PLD', 'WELL', 'AMT', 'EQIX', 'SPG', 'O', 'DLR', 'PSA', 'CCI', 'CBRE', 'VICI'] },
  communication:{ label: 'Communication (XLC) components', bench: 'XLC', tickers: ['META', 'GOOGL', 'NFLX', 'DIS', 'TMUS', 'T', 'VZ', 'CMCSA', 'EA', 'TTWO', 'CHTR'] },
  // ITB's holdings weighted 1% or more (iShares holdings file, 2026-12-11): builders plus building products and home-improvement retail.
  homebuilders:{ label: 'Homebuilders (ITB) components', bench: 'ITB',
                 tickers: ['DHI', 'PHM', 'LEN', 'NVR', 'LOW', 'HD', 'SHW', 'TOL', 'MAS', 'SKY', 'CVCO', 'IBP', 'LII',
                           'OC', 'MTH', 'SSD', 'MHO', 'MHK', 'KBH', 'BLDR', 'FBIN', 'EXP', 'TREX', 'FND', 'LPX'] },
};

// How much history each interval loads. Weekly: 3 years; daily: 1 year.
const INTERVALS = { '1wk': { range: '3y', label: 'Weekly' }, '1d': { range: '1y', label: 'Daily' } };

function parseArgs(argv) {
  const a = {};
  for (let i = 2; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2), v = argv[i + 1];
    if (v == null || v.startsWith('--')) a[k] = true; else { a[k] = v; i++; }
  }
  const list = s => s.split(',').map(t => t.trim()).filter(Boolean);
  let groups;
  if (a.tickers) {
    const bench = (a.bench || 'SPY').toUpperCase();
    groups = [{ key: 'list', label: `Your list vs ${bench}`, bench, tickers: list(a.tickers).map(t => t.toUpperCase()) }];
  } else {
    const keys = !a.preset || a.preset === 'all' ? Object.keys(PRESETS) : list(a.preset).map(k => k.toLowerCase());
    const bad = keys.filter(k => !PRESETS[k]);
    if (bad.length) throw new Error(`Unknown preset: ${bad.join(', ')}. Try --list.`);
    groups = keys.map(key => ({ key, ...PRESETS[key] }));
  }
  return {
    list: !!a.list, serve: !!a.serve, presetsOnly: !!a['presets-only'], port: +(a.port || 8765), groups,
    artifact: a.artifact ? (a.artifact === true ? 'artifact' : a.artifact) : null,
    site: a.site ? (a.site === true ? 'site' : a.site) : null,
    window: +(a.window || 14), tail: +(a.tail || 10), smooth: +(a.smooth || 3),
    out: a.out || 'rrg.html',
  };
}

// Price cache: "sym|interval" -> { t, p } where p is a promise. Entries expire so the server stays fresh.
const cache = new Map();
const CACHE_MS = 30 * 60 * 1000;
function fetchSeries(sym, interval) {
  const ck = sym + '|' + interval;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < CACHE_MS) return hit.p;
  const p = (async () => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${INTERVALS[interval].range}&interval=${interval}`;
    for (let attempt = 0; ; attempt++) {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (r.status === 429 && attempt < 3) { await new Promise(res => setTimeout(res, 1500 * (attempt + 1))); continue; }
      if (!r.ok) throw new Error(`${sym}: HTTP ${r.status}`);
      const res = (await r.json()).chart?.result?.[0];
      if (!res?.timestamp) throw new Error(`${sym}: no data`);
      const px = res.indicators.adjclose?.[0]?.adjclose || res.indicators.quote[0].close;
      // Date each bar in the exchange's own time zone. Weekly bars are keyed to that week's Monday, so
      // markets in different time zones (Tokyo vs New York) land on the same date, and Yahoo's extra
      // "today" bar folds into the current week (a later bar overwrites an earlier one with the same key).
      const off = res.meta.gmtoffset || 0;
      const key = t => {
        const d = new Date((t + off) * 1000);
        if (interval === '1wk') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
        return d.toISOString().slice(0, 10);
      };
      // Yahoo sometimes leaves the newest bar blank for hours after the close; its quote already has that price.
      const z = px.length - 1, mk = res.meta;
      if (px[z] == null && mk.regularMarketPrice && key(mk.regularMarketTime) === key(res.timestamp[z])) px[z] = mk.regularMarketPrice;
      const map = new Map();
      res.timestamp.forEach((t, i) => { if (px[i] != null) map.set(key(t), px[i]); });
      return { name: res.meta.shortName || res.meta.longName || sym, map };
    }
  })();
  cache.set(ck, { t: Date.now(), p });
  p.catch(() => cache.delete(ck));
  return p;
}

async function searchSymbols(q) {
  const url = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error(`search: HTTP ${r.status}`);
  const j = await r.json();
  return (j.quotes || [])
    .filter(x => ['EQUITY', 'ETF', 'INDEX', 'MUTUALFUND'].includes(x.quoteType))
    .map(x => ({ symbol: x.symbol, name: x.shortname || x.longname || x.symbol, exch: x.exchDisp || x.exchange || '', type: x.quoteType }));
}

// Run async jobs with a small concurrency limit so Yahoo doesn't rate-limit us.
async function pool(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]).then(v => ({ ok: v }), e => ({ err: e })); }
  }));
  return out;
}

async function loadSymbols(syms, interval, log = true) {
  const results = await pool(syms, 6, s => fetchSeries(s, interval));
  const got = new Map(), missing = [];
  syms.forEach((s, i) => {
    if (results[i].ok) got.set(s, results[i].ok);
    else { missing.push(s); if (log) console.warn('  skip', results[i].err.message); }
  });
  return { got, missing };
}

// One price series lined up on the shared date axis, gaps forward-filled.
function align(s, dates) {
  const px = dates.map(d => s.map.get(d) ?? null);
  for (let i = 1; i < px.length; i++) if (px[i] == null && px[i - 1] != null) px[i] = px[i - 1];
  return px.map(v => v == null ? null : +v.toPrecision(6));
}

// Raw prices for every symbol at one interval on one shared date axis. The page computes the RRG itself.
async function buildInterval(syms, interval) {
  console.log(`Fetching ${syms.length} symbols (${INTERVALS[interval].label.toLowerCase()}, ${INTERVALS[interval].range})...`);
  const { got } = await loadSymbols(syms, interval);
  // Shared axis: dates that at least half the symbols trade on (drops one-off dates and foreign holidays).
  const count = new Map();
  for (const s of got.values()) for (const d of s.map.keys()) count.set(d, (count.get(d) || 0) + 1);
  const dates = [...count].filter(([, n]) => n >= got.size / 2).map(([d]) => d).sort();
  const prices = {};
  for (const [sym, s] of got) prices[sym] = { name: displayName(sym, s.name), px: align(s, dates) };
  console.log(`  ${Object.keys(prices).length} symbols, ${dates.length} bars, last ${dates.at(-1)}`);
  return { dates, prices };
}

function meta(groupDefs, o, live) {
  return {
    window: o.window, tail: o.tail, smooth: o.smooth, live,
    generated: new Date().toISOString().slice(0, 16).replace('T', ' '),
    intervals: Object.fromEntries(Object.entries(INTERVALS).map(([k, v]) => [k, v.label])),
    presets: groupDefs.map(({ key, label, bench, tickers, names }) => ({ key, label, bench, tickers, names })),
    iv: {},
  };
}
const allSymbols = groupDefs => [...new Set(groupDefs.flatMap(g => [g.bench, ...g.tickers]))];

const template = () => fs.readFileSync(path.join(__dirname, 'rrg-template.html'), 'utf8');
// JSON inside <script>: escape < so a company name can never close the tag.
const inlineData = data => template().replace('/*__DATA__*/null', () => JSON.stringify(data).replace(/</g, '\\u003c'));
// The template is written for the artifact host, which adds the page wrapper; local pages add it here.
const wrap = body => '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"></head><body>' + body + '</body></html>';
const renderPage = data => wrap(inlineData(data));

const SYM_RE = /^[A-Z0-9.\-^=]{1,15}$/;

function serve(o) {
  const http = require('http');
  const syms = allSymbols(o.groups);
  // Each interval's preset data is built on first use and rebuilt after CACHE_MS.
  const built = {};
  const getIv = iv => {
    if (!built[iv] || Date.now() - built[iv].t > CACHE_MS) {
      const entry = { t: Date.now(), p: buildInterval(syms, iv) };
      built[iv] = entry;
      entry.p.catch(() => { if (built[iv] === entry) delete built[iv]; });
    }
    return built[iv].p;
  };
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

  http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    try {
      if (u.pathname === '/' || u.pathname === '/index.html' || u.pathname === '/rrg.html') {
        const data = meta(o.groups, o, true);
        data.iv['1wk'] = await getIv('1wk'); // daily loads when the viewer switches to it
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(renderPage(data));
      }
      const m = u.pathname.match(/^\/data-(1wk|1d)\.json$/);
      if (m) return json(res, 200, await getIv(m[1]));
      if (u.pathname === '/api/search') {
        const q = (u.searchParams.get('q') || '').trim().slice(0, 40);
        return json(res, 200, q ? await searchSymbols(q) : []);
      }
      // Prices for tickers outside the presets, lined up on the same dates as the page's data.
      if (u.pathname === '/api/prices') {
        const iv = u.searchParams.get('interval');
        const list = [...new Set((u.searchParams.get('syms') || '').toUpperCase().split(',').map(s => s.trim()).filter(Boolean))];
        if (!INTERVALS[iv] || !list.length || list.length > 41 || !list.every(s => SYM_RE.test(s))) return json(res, 400, { error: 'Bad ticker list' });
        const { dates } = await getIv(iv);
        const { got, missing } = await loadSymbols(list, iv, false);
        const prices = {};
        for (const [sym, s] of got) prices[sym] = { name: displayName(sym, s.name), px: align(s, dates) };
        return json(res, 200, { prices, missing });
      }
      res.writeHead(404); res.end('Not found');
    } catch (e) {
      json(res, 502, { error: e.message });
    }
  }).listen(o.port, '127.0.0.1', () => {
    console.log(`RRG server running at http://localhost:${o.port}  (Ctrl+C to stop)`);
    getIv('1wk').then(() => getIv('1d'));
  });
}

(async () => {
  const o = parseArgs(process.argv);
  if (o.list) {
    for (const [k, p] of Object.entries(PRESETS)) console.log(`${k.padEnd(14)} ${p.label}  [${p.tickers.join(' ')}]`);
    return;
  }
  if (o.serve) return serve(o);
  const syms = allSymbols(o.groups);
  const data = meta(o.groups, o, false);
  for (const iv of Object.keys(INTERVALS)) data.iv[iv] = await buildInterval(syms, iv);
  const dir = o.site || o.artifact;
  if (dir) {
    // A website deploy replaces everything, so never build one from a partial download.
    for (const iv of Object.keys(INTERVALS)) {
      const n = Object.keys(data.iv[iv].prices).length;
      if (o.site && n < syms.length * 0.9) throw new Error(`Only ${n} of ${syms.length} preset symbols downloaded (${iv}). Site not built.`);
    }
    // Folder ready to publish as a website or claude.ai artifact: the page, data.json (presets + weekly prices)
    // and data-1d.json (daily prices, loaded when the viewer switches to daily).
    fs.mkdirSync(dir, { recursive: true });
    const daily = data.iv['1d']; delete data.iv['1d'];
    fs.writeFileSync(path.join(dir, 'index.html'), o.site ? wrap(template()) : template());
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
    fs.writeFileSync(path.join(dir, 'data-1d.json'), JSON.stringify(daily));
    console.log(`Wrote ${dir}/index.html, data.json, data-1d.json`);
    // Presets are already written, so a failure here leaves the previous symbol files in place.
    if (!o.presetsOnly) await require('./universe.js').buildUniverse(dir)
      .catch(e => { if (o.site) throw e; console.warn(`ALL-SYMBOL UPDATE FAILED (${e.message}). The presets are fine; the previous symbol files were kept.`); });
  } else {
    fs.writeFileSync(o.out, renderPage(data));
    console.log(`Wrote ${o.out}`);
  }
})().catch(e => { console.error(e.message); process.exit(1); });
