// Every US-listed stock and ETF, for the artifact's Custom search. Used by `node rrg.js --artifact`.
//
// Symbols come from Nasdaq Trader's public directory (Nasdaq, NYSE, NYSE American, NYSE Arca, Cboe).
// Prices come from Yahoo's batch endpoint, 20 symbols per request. It only has plain closes (adjusted for
// splits, not dividends), unlike the presets, which use dividend-adjusted closes.
//
// Daily prices are downloaded on every run. The 3-year weekly history is downloaded once a week and kept in
// cache/weekly.json; weeks covered by the daily prices are always rebuilt from those, so weekly charts stay current.
//
// Writes to the artifact folder:
//   symbols.json          [[symbol, name, isEtf, file number], ...]
//   px-1d-NN.json, px-1wk-NN.json   { dates, px: { SYM: [...] } }   the page loads only the files it needs

const fs = require('fs');
const path = require('path');

const FILES = 20;                      // price files per interval
const WEEKLY_MAX_AGE = 6.5 * 86400e3;  // download weekly history again after this long
const CACHE = path.join(__dirname, 'cache', 'weekly.json');
const UA = { headers: { 'User-Agent': 'Mozilla/5.0' } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const JUNK = /\b(warrants?|rights?|units?|preferred|preference|notes?|debentures?|when[- ]issued)\b/i;
const KEEP = /american deposit|common units?|limited partner|depositary units|common stock|ordinary shares/i;

async function listSymbols() {
  const get = async f => {
    const r = await fetch(`https://www.nasdaqtrader.com/dynamic/SymDir/${f}.txt`, UA);
    if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
    const [head, ...rows] = (await r.text()).trim().split(/\r?\n/).map(l => l.split('|'));
    return rows.filter(c => !c[0].startsWith('File Creation'))
      .map(c => Object.fromEntries(head.map((h, i) => [h, c[i]])));
  };
  const rows = [...await get('nasdaqlisted'), ...await get('otherlisted')];
  const out = new Map();
  for (const r of rows) {
    const sym = r.Symbol || r['ACT Symbol'], name = r['Security Name'] || '', etf = r.ETF === 'Y';
    if (r['Test Issue'] !== 'N' || !/^[A-Z]{1,5}(\.[A-Z])?$/.test(sym)) continue;
    if (/\.[UWR]$/.test(sym)) continue;
    if (!etf && JUNK.test(name) && (!KEEP.test(name) || /\b(warrants?|rights?)\b/i.test(name) || /^units?\b|- units?\b/i.test(name))) continue;
    const clean = name.replace(/[<>]/g, '').replace(/\s+-\s+/, ' ').replace(/\s*\(?\b(common stock|common shares|ordinary shares?|american depositary shares?)\b.*$/i, '').trim();
    out.set(sym.replace('.', '-'), { name: (clean || sym).slice(0, 48), etf });
  }
  return out;
}

const nyDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const monday = d => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };

// -> Map(sym -> Map(date -> close))
async function download(syms, range, interval) {
  const batches = [];
  for (let i = 0; i < syms.length; i += 20) batches.push(syms.slice(i, i + 20));
  const out = new Map(); let next = 0, failed = 0;
  const one = async list => {
    const url = `https://query1.finance.yahoo.com/v8/finance/spark?symbols=${list.join(',')}&range=${range}&interval=${interval}`;
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(url, { ...UA, signal: AbortSignal.timeout(20000) });
        if (r.status === 404) return;             // none of these symbols has data
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        for (const [sym, s] of Object.entries(await r.json())) {
          if (!s?.timestamp || !s.close) continue;
          // Yahoo sometimes leaves the newest bar blank for hours after the close; fulldayPrice already has it.
          const z = s.close.length - 1;
          if (s.close[z] == null && s.fulldayPrice) s.close[z] = s.fulldayPrice;
          const m = new Map();
          s.timestamp.forEach((t, i) => {
            if (s.close[i] == null) return;
            const d = nyDate.format(t * 1000);
            m.set(interval === '1wk' ? monday(d) : d, s.close[i]);
          });
          if (m.size) out.set(sym, m);
        }
        return;
      } catch (e) {
        if (attempt >= 4) { failed++; if (failed <= 3) console.warn(`  batch failed: ${e.message}`); return; }
        await sleep(2000 * 2 ** attempt);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < batches.length) { await one(batches[next++]); await sleep(100); }
  }));
  return { out, requests: batches.length, failed };
}

// Dates that a good share of the symbols trade on.
function axis(series) {
  const count = new Map();
  for (const m of series.values()) for (const d of m.keys()) count.set(d, (count.get(d) || 0) + 1);
  const max = Math.max(...count.values());
  return [...count].filter(([, n]) => n > max * 0.3).map(([d]) => d).sort();
}

// Older weeks from the weekly history, the rest from daily closes. The history is rescaled where the two
// meet, so a split since the last weekly download can't show up as a price jump.
function mergeWeekly(old, daily) {
  const fresh = new Map();
  for (const [d, v] of [...daily].sort((a, b) => a[0] < b[0] ? -1 : 1)) fresh.set(monday(d), v);
  if (!old) return fresh;
  const weeks = [...fresh.keys()], meet = weeks.slice(0, -1).find(w => old.has(w));
  if (!meet) return fresh;
  const k = fresh.get(meet) / old.get(meet);
  const out = new Map();
  for (const [w, v] of old) if (w < meet) out.set(w, v * k);
  for (const [w, v] of fresh) out.set(w, v);
  return out;
}

async function buildUniverse(dir) {
  const t0 = Date.now();
  const list = await listSymbols(), syms = [...list.keys()].sort();
  console.log(`All US symbols: ${syms.length} stocks and ETFs`);
  const d = await download(syms, '1y', '1d');
  console.log(`  daily: ${d.out.size} symbols, ${d.requests} requests, ${d.failed} failed`);
  if (d.failed > d.requests * 0.05 || d.out.size < syms.length * 0.8) throw new Error('too many daily prices missing');

  let hist = null;
  try { hist = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch {}
  if (!hist || Date.now() - hist.t > WEEKLY_MAX_AGE) {
    const w = await download(syms, '3y', '1wk');
    console.log(`  weekly: ${w.out.size} symbols, ${w.requests} requests, ${w.failed} failed`);
    if (w.failed <= w.requests * 0.05 && w.out.size >= syms.length * 0.8) {
      hist = { t: Date.now(), px: Object.fromEntries([...w.out].map(([s, m]) => [s, [...m]])) };
      fs.mkdirSync(path.dirname(CACHE), { recursive: true });
      fs.writeFileSync(CACHE, JSON.stringify(hist));
    } else if (!hist) throw new Error('too many weekly prices missing');
    else console.warn('  weekly download incomplete, using the last saved history');
  } else console.log(`  weekly: using history saved ${new Date(hist.t).toISOString().slice(0, 10)}`);

  const weekly = new Map();
  for (const [s, m] of d.out) weekly.set(s, mergeWeekly(hist.px[s] && new Map(hist.px[s]), m));

  const have = syms.filter(s => d.out.has(s)), per = Math.ceil(have.length / FILES);
  const write = (f, v) => fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
  for (const [iv, data] of [['1d', d.out], ['1wk', weekly]]) {
    const dates = axis(data);
    for (let n = 0; n < FILES; n++) {
      const px = {};
      for (const s of have.slice(n * per, (n + 1) * per)) {
        const m = data.get(s); let last = null;
        px[s] = dates.map(x => { if (m.has(x)) last = +m.get(x).toPrecision(5); return last; });
      }
      write(`px-${iv}-${String(n).padStart(2, '0')}.json`, { dates, px });
    }
    console.log(`  ${iv}: ${dates.length} bars, last ${dates.at(-1)}`);
  }
  write('symbols.json', have.map((s, i) => [s, list.get(s).name, list.get(s).etf ? 1 : 0, Math.floor(i / per)]));
  console.log(`Wrote symbols.json and ${FILES * 2} price files for ${have.length} symbols (${Math.round((Date.now() - t0) / 1000)}s)`);
}

module.exports = { buildUniverse };
