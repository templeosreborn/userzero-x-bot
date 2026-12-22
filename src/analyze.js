// Live fallback analysis for coins userzero.fun has not scanned yet.
// Pulls token metadata from DexScreener (pump.fun API as a secondary source), fetches the
// coin's website, and computes a transparent rubric modeled on userzero.fun's Evidence score v2:
// Site score = 35% Frontend + 25% Backend + 40% Technology. Uniqueness is reported separately.
import { lookupScan, fetchState, latestByMint } from './userzero.js';

const UA = 'Mozilla/5.0 (compatible; userzero-x-bot/1.0; +https://www.userzero.fun)';
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isSolanaAddress(s) { return B58.test(s); }

// Extract Solana addresses from tweet text, preferring ones that look like pump.fun mints.
export function extractCAs(text = '') {
  const found = [];
  const re = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
  for (const m of String(text).matchAll(re)) {
    const v = m[0];
    if (/^0x/i.test(v)) continue;
    if (!found.includes(v)) found.push(v);
  }
  // Also catch pump.fun coin URLs explicitly
  for (const m of String(text).matchAll(/pump\.fun\/(?:coin\/)?([1-9A-HJ-NP-Za-km-z]{32,44})/g)) {
    if (!found.includes(m[1])) found.unshift(m[1]);
  }
  return found.sort((a, b) => (b.endsWith('pump') ? 1 : 0) - (a.endsWith('pump') ? 1 : 0));
}

async function getText(url, timeoutMs = 10000, maxBytes = 1_500_000) {
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'text/html,application/json;q=0.9,*/*;q=0.8' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, text: buf.subarray(0, maxBytes).toString('utf8'), bytes: buf.length };
}

export async function fetchTokenMeta(mint) {
  const meta = { mint, symbol: null, name: null, website: null, twitter: null, liquidityUsd: null, marketCap: null, dexId: null, source: null };
  try {
    const { res, text } = await getText(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, 10000);
    if (res.ok) {
      const pairs = (JSON.parse(text).pairs || []).filter((p) => p.chainId === 'solana' && p.baseToken?.address === mint);
      pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
      const p = pairs[0];
      if (p) {
        meta.symbol = p.baseToken.symbol; meta.name = p.baseToken.name; meta.dexId = p.dexId;
        meta.liquidityUsd = p.liquidity?.usd ?? null; meta.marketCap = p.marketCap ?? p.fdv ?? null;
        const withInfo = pairs.find((x) => x.info) || p;
        meta.website = withInfo.info?.websites?.[0]?.url || null;
        meta.twitter = withInfo.info?.socials?.find((s) => /twitter|x/i.test(s.type))?.url || null;
        meta.source = 'dexscreener';
      }
    }
  } catch {}
  if (!meta.website || !meta.symbol) {
    for (const url of [`https://frontend-api-v3.pump.fun/coins/${mint}`, `https://frontend-api-v3.pump.fun/coins-v2/${mint}`]) {
      try {
        const { res, text } = await getText(url, 8000);
        if (!res.ok) continue;
        const c = JSON.parse(text);
        meta.symbol ||= c.symbol; meta.name ||= c.name; meta.website ||= c.website || null; meta.twitter ||= c.twitter || null;
        meta.marketCap ??= c.usd_market_cap ?? null;
        meta.source ||= 'pump.fun';
        if (meta.website) break;
      } catch {}
    }
  }
  return meta;
}

const strip = (html) => html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const count = (s, re) => (s.match(re) || []).length;

async function probeJson(origin, paths) {
  const hits = [];
  await Promise.all(paths.map(async (p) => {
    try {
      const res = await fetch(origin + p, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && /json/i.test(ct)) {
        const t = (await res.text()).slice(0, 200000);
        try { const j = JSON.parse(t); const n = Array.isArray(j) ? j.length : (j && typeof j === 'object' ? Object.keys(j).length : 0); if (n > 0) hits.push({ path: p, keys: n }); } catch {}
      }
    } catch {}
  }));
  return hits;
}

export async function inspectWebsite(url) {
  const out = { url, ok: false, status: null, https: /^https:/i.test(url), finalUrl: null, error: null, words: 0, title: '', hasViewport: false, hasDescription: false,
    controls: 0, links: 0, scripts: 0, docsLinks: 0, apiPaths: [], jsonHits: [], bundleApiRefs: 0, framework: null, mobileBundle: false, bytes: 0, host: null };
  let page;
  try { page = await getText(url, 12000); } catch (e) { out.error = e.name === 'TimeoutError' ? 'timed out' : 'request failed'; return out; }
  out.status = page.res.status;
  out.finalUrl = page.res.url;
  try { out.host = new URL(page.res.url).host; } catch {}
  if (!page.res.ok) { out.error = `HTTP ${page.res.status}`; return out; }
  const html = page.text;
  out.ok = true; out.bytes = page.bytes;
  const text = strip(html);
  out.title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim().slice(0, 120);
  out.hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  out.hasDescription = /<meta[^>]+(name|property)=["'](description|og:description)["'][^>]+content=["'][^"']{10,}/i.test(html);
  out.controls = count(html, /<(button|input|select|textarea)\b/gi) + count(html, /role=["'](button|tab|switch)["']/gi);
  out.links = count(html, /<a\b[^>]*href=/gi);
  out.docsLinks = count(html, /href=["'][^"']*(docs|documentation|whitepaper|litepaper|gitbook|readme|guide|api)[^"']*["']/gi) + count(text, /\b(docs|documentation|whitepaper|litepaper)\b/gi);
  const scriptSrcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]).slice(0, 6);
  out.scripts = scriptSrcs.length;
  out.framework = /_next\//.test(html) ? 'Next.js' : /\/assets\/index-[\w-]+\.js/.test(html) ? 'Vite' : /nuxt/i.test(html) ? 'Nuxt' : null;

  // Pull JS bundles to find API routes and interactive handlers the static HTML hides (SPA shells).
  let bundle = '';
  const base = new URL(page.res.url);
  await Promise.all(scriptSrcs.filter((s) => !/^https?:\/\/(www\.)?(googletagmanager|google-analytics|plausible|cloudflareinsights)/i.test(s)).slice(0, 4).map(async (src) => {
    try { const u = new URL(src, base).href; if (new URL(u).host !== base.host) return; const b = await getText(u, 10000, 3_000_000); if (b.res.ok) bundle += '\n' + b.text; } catch {}
  }));
  const all = html + bundle;
  out.words = text.split(' ').filter(Boolean).length + Math.min(400, count(bundle, /children:\s*[`'"][A-Za-z][^`'"]{3,}[`'"]/g) * 3);
  out.controls += Math.min(60, count(bundle, /jsx[s]?\(\s*[`'"](button|input|select|textarea)[`'"]/g) + count(bundle, /\bonClick\b/g) > 0 ? Math.min(30, count(bundle, /\bonClick\b/g)) : 0);
  out.links += Math.min(40, count(bundle, /jsx[s]?\(\s*[`'"]a[`'"]/g));
  out.mobileBundle = /@media[^{]*max-width|sm:|md:|hide-sm|viewport/i.test(all) || out.hasViewport;
  const apiRefs = [...new Set([...all.matchAll(/[`'"](\/api\/[A-Za-z0-9_\-\/]*)/g)].map((m) => m[1]))];
  out.bundleApiRefs = apiRefs.length + count(all, /\bfetch\(|axios\.|XMLHttpRequest|WebSocket\(/g);
  out.apiPaths = apiRefs.slice(0, 8);
  const candidates = [...new Set([...apiRefs.filter((p) => !/[{$:<>]/.test(p) && p.length > 4), '/api', '/api/health', '/api/status', '/api/stats'])].slice(0, 8);
  out.jsonHits = await probeJson(base.origin, candidates);
  if (!out.docsLinks) out.docsLinks = count(bundle, /[`'"]\/?(docs|documentation|whitepaper|guide)[\/'?`"]/gi);
  return out;
}

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));

export function scoreInspection(ins, meta) {
  const reasons = [];
  if (!ins.ok) {
    return { frontend: null, backend: null, technology: null, uniqueness: null, score: null, status: 'Load failed', reasons: [`site ${ins.error || 'did not load'}`] };
  }
  // Frontend (weights mirror userzero.fun: loaded 20, readable 25, controls 15, phone viewport 15, interactive 15, responsive 10)
  let frontend = 20;
  frontend += ins.words >= 120 ? 25 : ins.words >= 30 ? 15 : ins.words > 0 ? 6 : 0;
  frontend += ins.controls >= 5 ? 15 : ins.controls >= 1 ? 9 : 0;
  frontend += ins.hasViewport ? 15 : 0;
  frontend += ins.controls >= 1 && (ins.scripts > 0 || ins.bundleApiRefs > 0) ? 15 : ins.links >= 3 ? 7 : 0;
  frontend += ins.mobileBundle ? 10 : 0;
  frontend = clamp(frontend);

  // Backend: first-party JSON actually returned, structured data, API routes in the app
  let backend = 0;
  if (ins.jsonHits.length) { backend += 35; backend += ins.jsonHits.some((h) => h.keys >= 3) ? 25 : 10; backend += ins.jsonHits.length >= 2 ? 15 : 5; }
  if (ins.bundleApiRefs > 0) backend += ins.jsonHits.length ? 15 : 20;
  if (ins.https) backend += 5;
  backend = clamp(backend);

  // Technology: docs/source readable, product data wiring, framework app, live integrations
  let technology = 0;
  if (ins.docsLinks > 0) technology += 20;
  if (ins.jsonHits.length) technology += 30;
  if (ins.bundleApiRefs >= 3) technology += 20; else if (ins.bundleApiRefs >= 1) technology += 10;
  if (ins.controls >= 5) technology += 15; else if (ins.controls >= 1) technology += 7;
  if (ins.framework) technology += 10;
  if (meta?.twitter && meta?.website) technology += 5;
  technology = clamp(technology);

  const score = clamp((35 * frontend + 25 * backend + 40 * technology) / 100);
  let status;
  if (score >= 70 && ins.jsonHits.length) status = 'Site passed';
  else if (score >= 45) status = 'Provisional';
  else if (score >= 25) status = 'Weak';
  else status = 'Fail';

  if (frontend >= 80) reasons.push('clean, responsive frontend'); else if (frontend < 50) reasons.push('thin frontend');
  if (ins.jsonHits.length) reasons.push(`live first-party data (${ins.jsonHits[0].path})`);
  else if (ins.bundleApiRefs) reasons.push('API routes found but no public JSON confirmed');
  else reasons.push('no live backend data found');
  if (!ins.docsLinks) reasons.push('no docs linked');
  return { frontend, backend, technology, score, status, reasons: reasons.slice(0, 3) };
}

// Rough uniqueness signal: how different the site's feature footprint is (separate from score, like userzero.fun).
function uniquenessOf(ins) {
  if (!ins.ok) return null;
  let u = 40;
  if (ins.jsonHits.length) u += 15;
  if (ins.docsLinks) u += 8;
  if (ins.controls >= 10) u += 12;
  if (ins.framework) u += 5;
  if (ins.words >= 300) u += 8;
  if (ins.words < 30 && ins.controls === 0) u -= 20;
  return clamp(u);
}

export async function analyzeCA(mint) {
  // 1) userzero.fun live scan first
  try {
    const scan = await lookupScan(mint);
    if (scan) return scan;
  } catch (e) { console.error('[analyze] userzero lookup failed:', e.message); }
  // 2) live fallback
  const meta = await fetchTokenMeta(mint);
  if (!meta.website) {
    return { source: 'live', mint, symbol: meta.symbol || mint.slice(0, 6), name: meta.name, site: null, frontend: null, backend: null, technology: null, uniqueness: null,
      score: null, status: meta.symbol ? 'No website' : 'Not found', reasons: [meta.symbol ? 'no website listed on DexScreener or pump.fun' : 'CA not found on DexScreener or pump.fun'], meta };
  }
  const ins = await inspectWebsite(meta.website);
  const s = scoreInspection(ins, meta);
  return { source: 'live', mint, symbol: meta.symbol || mint.slice(0, 6), name: meta.name, site: meta.website, ...s, uniqueness: uniquenessOf(ins), meta, inspection: ins };
}
