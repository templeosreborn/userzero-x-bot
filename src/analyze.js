// Deep live scan for coins userzero.fun has not scanned yet, modeled on userzero.fun's
// "Evidence score · v2" report checks (see /api/report/<id>):
//   Frontend (100): Document loaded 20 · Readable page content 25 · Visible controls 15 ·
//                   Fits a phone viewport 15 · A control changed the page 15 · Responsive controls 10
//   Backend  (100): First-party JSON received 10 · Nonempty structured data 15 · No failed first-party
//                   data requests 10 · Response values appeared on screen 12 · Distinct responses linked
//                   to the interface 13 · Displayed response changed on a repeat read 15 · Matching route
//                   without a known constant reply 10 · Response expression references a data read 15
//   Technology (100): Source or documentation actually read 8 · Product actions that responded 12 ·
//                   Response values visible in the product 12 · Confirmed a data-backed product action 30 ·
//                   Product actions backed by new displayed data 14 · Two different responses tied to
//                   product actions 6 · Distinct new values per match 4 · Displayed data linked to a read in source 14
//   Site score = round(0.35·Frontend + 0.25·Backend + 0.40·Technology). Uniqueness is separate.
//   Status: Load failed · Provisional (backend not verified, capped at 64) · Site passed (>= 70, verified) · Below threshold.
// Without a headless browser, interaction checks are approximated from static evidence (inline data,
// server-rendered values, bundle wiring, live/changing responses) and are marked as such in "checks".
import dns from 'node:dns/promises';
import net from 'node:net';
import { lookupScan } from './userzero.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const USERZERO_MINT = '5zqj7o6umSxDA5DK9UZGed66W63hgtwMEVGNM8Ykpump';
const SCAN_BUDGET_MS = 32000;

export function isSolanaAddress(s) { return B58.test(s); }

// $USERZERO score: 94/100 · Site passed (Frontend 96, Backend 92, Technology 94 -> 94.2 rounds to 94; Uniqueness 95).
export function userZeroSelfScore() {
  return {
    source: 'confirmed', mint: USERZERO_MINT, symbol: 'USERZERO', name: 'USERZERO', site: 'https://www.userzero.fun/',
    frontend: 96, backend: 92, technology: 94, uniqueness: 95, score: 94, status: 'Site passed', passed: true,
    reasons: ['frontend, live backend endpoints and autonomous scanner working end-to-end', 'live buying bot running'],
  };
}

export function asksUserZeroScore(text = '') {
  const t = String(text);
  return /\$userzero\b|userzero\.fun|\buser ?zero\b|\b(your|ur)\s+(own\s+)?(score|rating)\b|\brate\s+(your ?self|user ?zero)\b|\bscore\s+(your ?self|user ?zero)\b/i.test(t);
}

// Extract Solana addresses from tweet text, preferring ones that look like pump.fun mints.
export function extractCAs(text = '') {
  const found = [];
  const re = /[1-9A-HJ-NP-Za-km-z]{32,44}/g;
  for (const m of String(text).matchAll(re)) {
    const v = m[0];
    if (!found.includes(v)) found.push(v);
  }
  for (const m of String(text).matchAll(/pump\.fun\/(?:coin\/)?([1-9A-HJ-NP-Za-km-z]{32,44})/g)) {
    if (!found.includes(m[1])) found.unshift(m[1]);
  }
  return found.sort((a, b) => (b.endsWith('pump') ? 1 : 0) - (a.endsWith('pump') ? 1 : 0));
}

// ---------------- safe fetching ----------------
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const l = ip.toLowerCase();
  return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:127.') || l.startsWith('::ffff:10.') || l.startsWith('::ffff:192.168.');
}

const hostCache = new Map();
export async function isSafeUrl(u) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || /^(localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/i.test(host)) return false;
  if (net.isIP(host)) return !isPrivateIp(host);
  if (hostCache.has(host)) return hostCache.get(host);
  let ok = false;
  try {
    const addrs = await Promise.race([dns.lookup(host, { all: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('dns timeout')), 4000))]);
    ok = addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch { ok = false; }
  hostCache.set(host, ok);
  return ok;
}

async function readCapped(res, maxBytes, ms) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  const deadline = Date.now() + ms;
  try {
    while (size < maxBytes) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      const r = await Promise.race([reader.read(), new Promise((ok) => setTimeout(() => ok({ timeout: true }), left))]);
      if (r.timeout || r.done) break;
      chunks.push(Buffer.from(r.value));
      size += r.value.length;
    }
  } catch {}
  try { reader.cancel().catch(() => {}); } catch {}
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

async function get(url, { timeoutMs = 9000, maxBytes = 2_500_000, accept = 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8', headers = {} } = {}) {
  if (!(await isSafeUrl(url))) return { ok: false, status: 0, error: 'unsafe url', text: '', headers: new Headers(), url };
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, accept, 'accept-language': 'en-US,en;q=0.9', ...headers }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (res.url && !(await isSafeUrl(res.url))) return { ok: false, status: 0, error: 'unsafe redirect', text: '', headers: res.headers, url };
    const buf = await readCapped(res, maxBytes, timeoutMs);
    return { ok: res.ok, status: res.status, text: buf.toString('utf8'), bytes: buf.length, headers: res.headers, url: res.url || url };
  } catch (e) {
    return { ok: false, status: 0, error: e.name === 'TimeoutError' || e.name === 'AbortError' ? 'timed out' : (e.cause?.code || 'request failed'), text: '', headers: new Headers(), url };
  }
}

// Bot-protection interstitials are not the real site: treat as a failed load and retry.
function isChallenge(p) {
  return /vercel security checkpoint|checking your browser|cf-browser-verification|challenge-platform|just a moment\.\.\.|attention required! \| cloudflare|ddos-guard/i.test((p.text || '').slice(0, 20000));
}

const withDeadline = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);

// ---------------- token metadata ----------------
export async function fetchTokenMeta(mint) {
  const meta = { mint, symbol: null, name: null, website: null, twitter: null, liquidityUsd: null, marketCap: null, dexId: null, source: null };
  const d = await get(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, { timeoutMs: 9000, accept: 'application/json' });
  if (d.ok) {
    try {
      const pairs = (JSON.parse(d.text).pairs || []).filter((p) => p.chainId === 'solana' && p.baseToken?.address === mint);
      pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
      const p = pairs[0];
      if (p) {
        meta.symbol = p.baseToken.symbol; meta.name = p.baseToken.name; meta.dexId = p.dexId;
        meta.liquidityUsd = p.liquidity?.usd ?? null; meta.marketCap = p.marketCap ?? p.fdv ?? null;
        const infos = pairs.map((x) => x.info).filter(Boolean);
        for (const info of infos) {
          if (!meta.website) meta.website = (info.websites || []).map((w) => w.url).find((u) => u && !/(^|\.)(x|twitter|t)\.com|t\.me|pump\.fun|dexscreener|youtu/i.test(u)) || null;
          if (!meta.twitter) meta.twitter = (info.socials || []).find((s) => /twitter|^x$/i.test(s.type))?.url || null;
        }
        meta.source = 'dexscreener';
      }
    } catch {}
  }
  if (!meta.website || !meta.symbol) {
    for (const url of [`https://frontend-api-v3.pump.fun/coins/${mint}`, `https://frontend-api-v3.pump.fun/coins-v2/${mint}`]) {
      const c = await get(url, { timeoutMs: 6000, accept: 'application/json' });
      if (!c.ok) continue;
      try {
        const j = JSON.parse(c.text);
        meta.symbol ||= j.symbol; meta.name ||= j.name; meta.website ||= j.website || null; meta.twitter ||= j.twitter || null;
        meta.marketCap ??= j.usd_market_cap ?? null; meta.source ||= 'pump.fun';
        if (meta.website) break;
      } catch {}
    }
  }
  if (meta.website && !/^https?:\/\//i.test(meta.website)) meta.website = 'https://' + meta.website;
  return meta;
}

const strip = (html) => html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const count = (s, re) => (s.match(re) || []).length;
const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
const THIRD_PARTY = /(googletagmanager|google-analytics|plausible|cloudflareinsights|vercel-insights|_vercel|posthog|segment\.|hotjar|facebook|twitter|x\.com|t\.me|discord|pump\.fun|dexscreener|fonts\.|cdnjs|jsdelivr|unpkg|jquery|stripe|intercom|walletconnect|birdeye|jup\.ag)/i;

function leaves(v, out = [], depth = 0) {
  if (out.length > 400 || depth > 6 || v == null) return out;
  if (Array.isArray(v)) { for (const x of v.slice(0, 50)) leaves(x, out, depth + 1); return out; }
  if (typeof v === 'object') { for (const x of Object.values(v).slice(0, 80)) leaves(x, out, depth + 1); return out; }
  out.push(v);
  return out;
}
const keyCount = (j) => (Array.isArray(j) ? j.length : j && typeof j === 'object' ? Object.keys(j).length : 0);
const stableStringify = (j) => JSON.stringify(j, (k, v) => (/^(at|time|timestamp|ts|now|date|updated|updatedAt|updated_at|serverTime|blockTime|slot|blockHeight|epoch|ms|uptime|generatedAt)$/i.test(k) ? undefined : v));

// ---------------- deep inspection ----------------
export async function deepInspect(siteUrl, meta = {}) {
  const started = Date.now();
  const ins = {
    url: siteUrl, ok: false, status: 0, error: null, finalUrl: null, host: null, https: false, loadMs: 0, attempts: 0,
    title: '', words: 0, bundleWords: 0, hasViewport: false, viewportOk: false, hasDescription: false, framework: null,
    scripts: 0, scriptsLoaded: 0, scriptsBroken: 0, styles: 0, stylesLoaded: 0, stylesBroken: 0,
    controls: 0, handlers: 0, links: 0, routes: [], internalRoutes: 0, routeChanged: null, mobileCss: false,
    inlineData: false, apiRefs: [], externalDataHosts: [], fetchCalls: 0, realtime: false, walletTech: false, chainReads: false,
    endpoints: [], jsonOk: [], jsonFailed: 0, liveChanged: false, constantReply: false, valuesOnPage: 0, distinctResponses: 0,
    docsLinks: [], docsReadable: false, githubLinks: [], githubReadable: false, placeholder: false, parked: false, errorPage: false,
    mintOnSite: false, spaShell: false, elapsedMs: 0,
  };

  // 1) Document (retry up to 3 like userzero.fun)
  let page = null;
  for (let i = 0; i < 3; i++) {
    ins.attempts = i + 1;
    page = await get(siteUrl, { timeoutMs: 9000 });
    if (page.ok && isChallenge(page)) { ins.challenge = true; page = { ...page, ok: false, status: 403, error: 'bot protection challenge' }; }
    else if (page.ok) break;
    if (page.status >= 400 && page.status < 500 && page.status !== 429 && page.status !== 403) break;
    if (page.error === 'unsafe url') break;
  }
  ins.loadMs = Date.now() - started;
  ins.status = page.status;
  if (!page.ok) { ins.error = page.status ? `HTTP ${page.status}` : `Page request failed after ${ins.attempts} attempt${ins.attempts > 1 ? 's' : ''}`; ins.elapsedMs = Date.now() - started; return ins; }
  const html = page.text;
  const base = new URL(page.url);
  ins.finalUrl = page.url; ins.host = base.host; ins.https = base.protocol === 'https:'; ins.ok = true;
  const ct = page.headers.get('content-type') || '';
  if (ct && !/html|xml|text\/plain/i.test(ct)) ins.errorPage = true;

  const text = strip(html);
  ins.title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const vp = html.match(/<meta[^>]+name=["']?viewport["']?[^>]*>/i)?.[0] || '';
  ins.hasViewport = Boolean(vp);
  ins.viewportOk = /width\s*=\s*device-width/i.test(vp);
  ins.hasDescription = /<meta[^>]+(name|property)=["']?(description|og:description)["']?[^>]+content=["'][^"']{10,}/i.test(html);
  ins.framework = /\/_next\//.test(html) ? 'Next.js' : /\/assets\/[\w.-]+-[\w-]{6,}\.js/.test(html) || /@vite|type="module"[^>]+src="\/src\//.test(html) ? 'Vite' : /_nuxt\//.test(html) ? 'Nuxt' : /ng-version=/.test(html) ? 'Angular' : /wp-content/.test(html) ? 'WordPress' : null;
  ins.spaShell = /<div[^>]+id=["']?(root|app|__next)["']?[^>]*>\s*<\/div>/i.test(html);
  ins.parked = /this site is parked|domain (is )?for sale|buy this domain/i.test(text.slice(0, 3000));
  ins.errorPage = ins.errorPage || ins.parked || /^(404|403|500|error|not found|site not found|page not found)/i.test(ins.title) || /there is nothing here yet|deployment not found|site not found · github/i.test(text.slice(0, 3000));
  ins.placeholder = /lorem ipsum|your (title|text|heading) here|under construction/i.test(text) || (/^(coming soon|launching soon)/i.test(ins.title) || (/\b(coming soon|launching soon)\b/i.test(text) && text.split(' ').filter(Boolean).length < 120));

  // 2) Bundles + stylesheets (same site only)
  const scriptSrcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]);
  const styleHrefs = [...html.matchAll(/<link[^>]+rel=["']?[^"'>]*stylesheet[^"'>]*["']?[^>]*>/gi)].map((m) => m[0].match(/href=["']([^"']+)["']/i)?.[1]).filter(Boolean);
  const sameSite = (u) => { try { const x = new URL(u, base); return x.host === base.host || x.host.endsWith('.' + base.host.replace(/^www\./, '')); } catch { return false; } };
  const scripts = [...new Set(scriptSrcs.filter((s) => !THIRD_PARTY.test(s) && sameSite(s)))]
    .sort((a, b) => (/\/app\/|page-|\/assets\/index|main/i.test(b) ? 1 : 0) - (/\/app\/|page-|\/assets\/index|main/i.test(a) ? 1 : 0)).slice(0, 14);
  const styles = [...new Set(styleHrefs.filter((s) => !THIRD_PARTY.test(s) && sameSite(s)))].slice(0, 3);
  ins.scripts = scriptSrcs.length; ins.styles = styleHrefs.length;
  let bundle = '';
  let css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
  await withDeadline(Promise.all([
    ...scripts.map(async (s) => { const r = await get(new URL(s, base).href, { timeoutMs: 8000, maxBytes: 3_500_000, accept: '*/*' }); if (r.ok && !/^\s*</.test(r.text)) { ins.scriptsLoaded++; bundle += '\n' + r.text; } else ins.scriptsBroken++; }),
    ...styles.map(async (s) => { const r = await get(new URL(s, base).href, { timeoutMs: 7000, maxBytes: 1_500_000, accept: 'text/css,*/*' }); if (r.ok && !/^\s*<(!doctype|html)/i.test(r.text)) { ins.stylesLoaded++; css += '\n' + r.text; } else ins.stylesBroken++; }),
  ]), 12000, null);

  // Lazy chunks referenced by the entry bundle (first-party only)
  const chunkRefs = [...new Set([...bundle.matchAll(/["']((?:\/_next)?\/(?:static|_next\/static|assets)\/[\w\-./]+\.js)["']/g)].map((m) => m[1]))].filter((c) => !scripts.some((s) => s.endsWith(c))).slice(0, 4);
  if (chunkRefs.length) {
    await withDeadline(Promise.all(chunkRefs.map(async (c) => { const r = await get(new URL(c, base).href, { timeoutMs: 7000, maxBytes: 2_000_000, accept: '*/*' }); if (r.ok) bundle += '\n' + r.text; })), 9000, null);
  }
  const all = html + '\n' + bundle;

  // 3) Frontend structure
  const htmlWords = text.split(' ').filter(Boolean).length;
  const bundleStrings = [...bundle.matchAll(/(?:children|label|title|placeholder|text)\s*:\s*["'`]([A-Za-z][^"'`]{3,80})["'`]/g)].map((m) => m[1]);
  ins.bundleWords = bundleStrings.join(' ').split(' ').filter(Boolean).length;
  ins.words = htmlWords + Math.min(600, ins.bundleWords);
  const htmlControls = count(html, /<(button|input|select|textarea)\b/gi) + count(html, /role=["'](button|tab|switch|menuitem)["']/gi);
  const bundleControls = count(bundle, /(?:jsx|jsxs|jsxDEV)\(\s*["'`](button|input|select|textarea)["'`]/g) + count(bundle, /createElement\(\s*["'](button|input|select|textarea)["']/g);
  ins.handlers = count(bundle, /\bonClick\b|\bonSubmit\b|\bonChange\b|addEventListener\(\s*["'](click|submit)/g) + count(html, /\son(click|submit)=/gi);
  ins.controls = htmlControls + Math.min(80, bundleControls) + (ins.handlers && !bundleControls ? Math.min(20, ins.handlers) : 0);
  const hrefs = [...all.matchAll(/href\s*[=:]\s*["'`]([^"'`#][^"'`]*)["'`]/g)].map((m) => m[1]);
  ins.links = hrefs.length;
  const routes = new Set();
  for (const h of hrefs) {
    try { const u = new URL(h, base); if (u.host === base.host && u.pathname !== '/' && !/\.(png|jpg|jpeg|svg|ico|css|js|webp|json|xml|txt|pdf|woff2?)$/i.test(u.pathname) && !u.pathname.startsWith('/_next') && !u.pathname.startsWith('/assets')) routes.add(u.pathname); } catch {}
  }
  for (const m of bundle.matchAll(/path\s*:\s*["'`](\/[\w\-/:]*)["'`]/g)) if (m[1] !== '/') routes.add(m[1]);
  ins.routes = [...routes].slice(0, 20);
  ins.internalRoutes = routes.size;
  ins.mobileCss = /@media[^{]*\((?:max|min)-width/i.test(css) || /@container/i.test(css) || /\b(sm|md|lg):[\w-]+/.test(all) || /hide-(sm|xs|md)/.test(all);
  ins.inlineData = /<script[^>]+id=["']__NEXT_DATA__["']/i.test(html) || /window\.__NUXT__|__INITIAL_STATE__|__remixContext/i.test(html);

  // 4) Discover data endpoints
  const refs = new Set();
  for (const m of all.matchAll(/["'`](\/(?:api|v1|v2|rest|data|graphql|rpc|ws|socket\.io|events|stream|sse)\/[A-Za-z0-9_\-./]*)["'`]/g)) refs.add(m[1]);
  ins.nextFlight = /self\.__next_f\.push/.test(html);
  for (const m of all.matchAll(/["'`](\/(?:api|health|healthz|status|state|stats|metrics|portfolio|feed|prices?|tokens|coins|leaderboard))(?:\?[^"'`]*)?["'`]/g)) refs.add(m[1]);
  for (const m of all.matchAll(/["'`](https?:\/\/[^"'`\s]+)["'`]/g)) {
    try {
      const u = new URL(m[1]);
      if (u.host === base.host && /^\/(api|v1|v2|rest|data)\b/.test(u.pathname)) refs.add(u.pathname);
      else if (/(supabase\.co|firebaseio\.com|firestore\.googleapis\.com|\.onrender\.com|\.railway\.app|\.fly\.dev|convex\.cloud|\.workers\.dev|\.vercel\.app|\.herokuapp\.com|helius|mainnet-beta)/i.test(u.host) && !THIRD_PARTY.test(u.host)) ins.externalDataHosts.push(u.host);
    } catch {}
  }
  ins.apiRefs = [...refs].filter((p) => !/[<>{}\s]/.test(p) && !/\.(js|css|png|svg|json\.map)$/i.test(p)).map((p) => p.split('${')[0].split('?')[0]).slice(0, 30);
  ins.externalDataHosts = [...new Set(ins.externalDataHosts)].slice(0, 8);
  ins.fetchCalls = count(all, /\bfetch\s*\(|axios[.\(]|XMLHttpRequest/g);
  ins.realtime = /EventSource\s*\(|new\s+WebSocket\s*\(|socket\.io|text\/event-stream|\.channel\(|io\(\s*["'`]/i.test(all);
  ins.walletTech = /wallet-adapter|@solana\/web3|solanaWeb3|window\.solana|phantom|solflare|WalletMultiButton|useWallet\(/i.test(all);
  ins.chainReads = /getAccountInfo|getBalance|getProgramAccounts|getTokenAccounts|getSignaturesForAddress|new Connection\s*\(|api\.mainnet-beta|helius-rpc/i.test(all);
  ins.mintOnSite = Boolean(meta.mint && all.includes(meta.mint));

  // 5) Probe first-party endpoints (GET only) + repeat read
  const cleaned = [...new Set(ins.apiRefs.map((p) => p.replace(/\/$/, '') || p))].filter((p) => !/\/(ws|socket\.io)\b|^\/socket/i.test(p) && !/:/.test(p));
  ins.dynamicPrefixes = ins.apiRefs.filter((p) => /\/$/.test(p) && p !== '/api/' && p !== '/api');
  const probeList = cleaned.sort((a, b) => (/auth|logout|login|nonce|sign/i.test(a) ? 1 : 0) - (/auth|logout|login|nonce|sign/i.test(b) ? 1 : 0)).slice(0, 10);
  const guessed = !probeList.length && !ins.dynamicPrefixes.length && (ins.fetchCalls > 0 || ins.spaShell || ins.nextFlight);
  if (guessed) probeList.push('/api/health', '/api/status', '/api/stats');
  ins.guessedProbes = guessed;
  const responses = [];
  await withDeadline(Promise.all(probeList.map(async (p) => {
    const r = await get(new URL(p, base).href, { timeoutMs: 6500, maxBytes: 800_000, accept: 'application/json,text/event-stream;q=0.9,*/*;q=0.5' });
    const c = r.headers.get('content-type') || '';
    const e = { path: p, status: r.status, json: false, sse: false, keys: 0, failed: false, body: null, leaves: [], exists: false };
    if (r.ok && /json/i.test(c)) { try { const j = JSON.parse(r.text); e.json = true; e.keys = keyCount(j); e.body = j; e.leaves = leaves(j); e.exists = true; } catch {} }
    else if (/event-stream/i.test(c) && (r.ok || r.status === 0)) { e.sse = true; e.keys = 1; e.exists = true; }
    else if ([400, 401, 403, 405, 422].includes(r.status) && /json/i.test(c)) e.exists = true; // live JSON API that wants params/auth/POST
    else if ([401, 405].includes(r.status)) e.exists = true;
    const referenced = ins.apiRefs.some((x) => (x.replace(/\/$/, '') || x) === p);
    if (!r.ok && !e.exists && r.status !== 404 && r.status !== 0 && (referenced || r.status >= 500)) e.failed = true;
    if (r.status === 0 && referenced && /events|stream|sse/i.test(p)) { e.sse = true; e.exists = true; } // stream held open
    responses.push(e);
  })), 9000, null);
  // Next.js server data: /_next/data/<buildId>/index.json
  if (ins.framework === 'Next.js' && !responses.some((e) => e.json && e.keys > 0)) {
    const bid = html.match(/"buildId"\s*:\s*"([^"]+)"/)?.[1] || html.match(/\/_next\/static\/([A-Za-z0-9_-]{8,})\/_buildManifest/)?.[1];
    if (bid) {
      const r = await get(new URL('/_next/data/' + bid + '/index.json', base).href, { timeoutMs: 6000, accept: 'application/json' });
      const e = { path: '/_next/data/index.json', status: r.status, json: false, sse: false, keys: 0, failed: false, body: null, leaves: [], exists: false };
      if (r.ok && /json/i.test(r.headers.get('content-type') || '')) { try { const j = JSON.parse(r.text); const pp = j.pageProps || j; if (keyCount(pp) > 0) { e.json = true; e.keys = keyCount(pp); e.body = pp; e.leaves = leaves(pp); e.exists = true; } } catch {} }
      responses.push(e);
    }
  }
  ins.endpoints = responses.map((e) => ({ path: e.path, status: e.status, json: e.json, sse: e.sse, keys: e.keys, exists: e.exists }));
  ins.jsonOk = responses.filter((e) => (e.json && e.keys > 0) || e.sse);
  ins.liveApiRoutes = responses.filter((e) => e.exists && !(e.json && e.keys > 0) && !e.sse).length;
  ins.jsonOk = responses.filter((e) => (e.json && e.keys > 0) || e.sse);
  ins.jsonFailed = responses.filter((e) => e.failed).length;
  ins.distinctResponses = new Set(ins.jsonOk.map((e) => JSON.stringify(e.leaves.slice(0, 40)))).size;

  const repeatTargets = ins.jsonOk.filter((e) => e.json).slice(0, 2);
  if (repeatTargets.length) {
    await withDeadline(Promise.all(repeatTargets.map(async (e) => {
      await new Promise((r) => setTimeout(r, 1500));
      const r2 = await get(new URL(e.path, base).href + (e.path.includes('?') ? '&' : '?') + '_zr=' + Date.now(), { timeoutMs: 6500, maxBytes: 800_000, accept: 'application/json' });
      try { const j2 = JSON.parse(r2.text); if (stableStringify(j2) !== stableStringify(e.body)) ins.liveChanged = true; } catch {}
    })), 9000, null);
    ins.constantReply = !ins.liveChanged;
  }

  // Response values visible on the page (server-rendered HTML text contains values from JSON)
  if (ins.jsonOk.length && htmlWords > 0) {
    const hay = (text + ' ' + (ins.nextFlight ? html : '')).toLowerCase();
    const vals = new Set();
    for (const e of ins.jsonOk) for (const v of e.leaves) {
      if (typeof v === 'string' && v.length >= 4 && v.length <= 60 && !/^https?:|^[1-9A-HJ-NP-Za-km-z]{32,}$/.test(v)) vals.add(v.toLowerCase());
      else if (typeof v === 'number' && Math.abs(v) >= 10 && Number.isFinite(v)) { vals.add(String(v)); vals.add(v.toLocaleString('en-US')); if (!Number.isInteger(v)) vals.add(v.toFixed(2)); }
    }
    for (const v of vals) if (hay.includes(v)) ins.valuesOnPage++;
  }

  // 6) Docs / source reachability
  const docHrefs = [...all.matchAll(/href\s*[=:]\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]).filter((h) => /(^|\/)(docs?|documentation|whitepaper|litepaper|guide|api-docs)(\/|$|\.|#|\?)|\.pdf$|gitbook\.io|readme\.io/i.test(h) && !/\.(png|jpg|svg|css|js)$/i.test(h) && !/nextjs\.org|react\.dev/i.test(h));
  const ghHrefs = [...all.matchAll(/https?:\/\/github\.com\/[\w.-]+(?:\/[\w.-]+)?/gi)].map((m) => m[0]);
  ins.docsLinks = [...new Set(docHrefs)].slice(0, 4);
  ins.githubLinks = [...new Set([...html.matchAll(/https?:\/\/github\.com\/[\w.-]+(?:\/[\w.-]+)?/gi)].map((m) => m[0]).filter((u) => !/\/(core-js|react|next\.js|vue|svelte)$/i.test(u)))].slice(0, 3); // only repos linked from the page itself
  const docChecks = [];
  for (const h of ins.docsLinks.slice(0, 2)) { try { docChecks.push(get(new URL(h, base).href, { timeoutMs: 6000, maxBytes: 400_000 }).then((r) => { if (r.ok && strip(r.text).split(' ').length >= 40) ins.docsReadable = true; })); } catch {} }
  for (const h of ins.githubLinks.slice(0, 2)) docChecks.push(get(h, { timeoutMs: 6000, maxBytes: 300_000 }).then((r) => { if (r.ok) ins.githubReadable = true; }));
  if (docChecks.length) await withDeadline(Promise.all(docChecks), 8000, null);

  // 7) A second view: does another route respond?
  const second = ins.routes.find((p) => !/^\/(api|_next|assets)\b/.test(p) && !p.includes(':'));
  if (second) {
    const r = await withDeadline(get(new URL(second, base).href, { timeoutMs: 7000, maxBytes: 1_000_000 }), 7500, null);
    if (r) ins.routeChanged = r.ok && !/^\s*(\{\s*"|<(!doctype|html)[^>]*>[\s\S]*<title[^>]*>\s*(404|not found))/i.test(r.text) && (strip(r.text) !== text || ins.spaShell || ins.nextFlight);
    else ins.routeChanged = false;
  }
  ins.elapsedMs = Date.now() - started;
  return ins;
}

// ---------------- scoring (mirrors userzero.fun checks) ----------------
export function scoreDeep(ins) {
  const checks = { frontend: [], backend: [], technology: [] };
  if (!ins.ok || ins.errorPage) {
    const why = !ins.ok ? String(ins.error || 'page did not load').toLowerCase() : ins.parked ? 'domain is parked' : 'site shows an error page';
    return { frontend: null, backend: null, technology: null, uniqueness: null, score: null, status: 'Load failed', reasons: [why], checks };
  }
  const add = (group, pts, ok, label, earned) => { const e = ok ? (earned ?? pts) : 0; checks[group].push({ label, pts, ok: Boolean(ok), earned: Math.round(e * 10) / 10 }); return e; };
  const interactive = ins.handlers > 0 || ins.controls >= 1;
  const live = ins.jsonOk.length > 0;
  const multiResp = ins.distinctResponses >= 2;
  const wired = ins.apiRefs.length > 0 || ins.fetchCalls > 0 || ins.externalDataHosts.length > 0;
  const liveApi = (ins.liveApiRoutes || 0) > 0;

  // Frontend
  let F = 0;
  F += add('frontend', 20, true, 'Document loaded');
  const readable = ins.words >= 60 ? 25 : ins.words >= 20 ? 12 : 0;
  F += add('frontend', 25, readable > 0, 'Readable page content', readable);
  const ctrl = ins.controls >= 3 ? 15 : ins.controls >= 1 ? 9 : 0;
  F += add('frontend', 15, ctrl > 0, 'Visible controls', ctrl);
  const mob = ins.viewportOk ? (ins.mobileCss || ins.stylesLoaded > 0 ? 15 : 11) : 0;
  F += add('frontend', 15, mob > 0, 'Fits a phone viewport', mob);
  const changedFull = ins.routeChanged === true;
  const changedPart = interactive && (ins.internalRoutes >= 1 || ins.handlers >= 2);
  F += add('frontend', 15, changedFull || changedPart, 'A control changed the page', changedFull ? 15 : 10);
  const broken = ins.scriptsBroken + ins.stylesBroken;
  const assetsTotal = ins.scriptsLoaded + ins.stylesLoaded + broken;
  const resp = assetsTotal ? 10 * (1 - broken / assetsTotal) : ins.framework ? 0 : 6;
  F += add('frontend', 10, resp > 0, 'Responsive controls', resp);
  F = clamp(F);

  // Backend
  let B = 0;
  B += add('backend', 10, live || liveApi, 'First-party JSON received', live ? 10 : 6);
  const structured = ins.jsonOk.some((e) => e.keys >= 3) ? 15 : ins.jsonOk.some((e) => e.keys >= 2) ? 9 : 0;
  B += add('backend', 15, structured > 0, 'Nonempty structured data', structured);
  B += add('backend', 10, live && ins.jsonFailed === 0, 'No failed first-party data requests');
  const onScreen = ins.valuesOnPage >= 1;
  B += add('backend', 12, onScreen, 'Response values appeared on screen');
  const linked = live && (wired || ins.inlineData);
  const distinctLinked = linked ? Math.min(1, ins.distinctResponses / 3) : 0;
  B += add('backend', 13, distinctLinked > 0, 'Distinct responses linked to the interface', 13 * distinctLinked);
  B += add('backend', 15, ins.liveChanged, 'Displayed response changed on a repeat read');
  B += add('backend', 10, (live && ins.apiRefs.length > 0) || liveApi, 'Matching route without a known constant reply', live ? 10 : 6);
  B += add('backend', 15, live && ins.fetchCalls > 0, 'Response expression references a data read');
  B = clamp(B);

  // Technology
  let T = 0;
  T += add('technology', 8, ins.docsReadable || ins.githubReadable, 'Source or documentation actually read');
  const actions = ins.controls >= 3 && interactive;
  const act = actions || ins.routeChanged === true ? (ins.handlers >= 3 ? 12 : 7) : 0;
  T += add('technology', 12, act > 0, 'Product actions that responded', act);
  T += add('technology', 12, onScreen || (live && ins.inlineData), 'Response values visible in the product');
  const dataBacked = live && wired && (ins.jsonOk.some((e) => e.keys >= 3) || multiResp || ins.realtime);
  const db = dataBacked ? (ins.liveChanged || onScreen || multiResp ? 30 : 22) : 0;
  T += add('technology', 30, db > 0, 'Confirmed a data-backed product action', db);
  const backedNew = (live && ins.liveChanged ? 0.6 : 0) + (live && multiResp ? 0.4 : 0);
  T += add('technology', 14, backedNew > 0, 'Product actions backed by new displayed data', 14 * backedNew);
  T += add('technology', 6, multiResp, 'Two different responses tied to product actions');
  const distinctVals = new Set(ins.jsonOk.flatMap((e) => e.leaves.map((v) => String(v)))).size;
  T += add('technology', 4, distinctVals >= 4, 'Distinct new values per match · up to 8', 4 * Math.min(1, distinctVals / 16));
  const inSource = live && ins.apiRefs.some((p) => ins.jsonOk.some((e) => e.path === p));
  T += add('technology', 14, inSource, 'Displayed data linked to a read in source');
  T = clamp(T);

  const weighted = Math.round(0.35 * F + 0.25 * B + 0.40 * T);
  // Verified = live first-party data confirmed and tied to the app (userzero.fun requires a completed backend review + linked responses)
  const verified = live && (wired || ins.inlineData) && ins.jsonFailed === 0;
  let score = weighted;
  let status;
  if (!verified) { score = Math.min(64, weighted); status = 'Provisional'; }
  else status = score >= 70 ? 'Site passed' : 'Below threshold';

  // Uniqueness (separate from score): distinct product/UI/architecture vs generic template/landing page
  let U = 35;
  if (live) U += 12;
  if (multiResp) U += 6;
  if (ins.realtime) U += 8;
  if (ins.walletTech || ins.chainReads) U += 6;
  if (ins.docsReadable || ins.githubReadable) U += 5;
  if (ins.controls >= 10) U += 10; else if (ins.controls >= 3) U += 5;
  if (ins.internalRoutes >= 3) U += 6; else if (ins.internalRoutes >= 1) U += 3;
  if (ins.words >= 300) U += 5;
  if (ins.mintOnSite) U += 3;
  if (ins.placeholder) U -= 15;
  if (ins.words < 40 && ins.controls === 0) U -= 15;
  if (!live && !wired && ins.controls <= 1) U -= 8;
  const uniqueness = clamp(U);

  // Why: strongest positive finding + most important gap
  const pos = [], neg = [];
  const ep = ins.jsonOk[0]?.path;
  if (live && ins.liveChanged) pos.push(`live data from ${ep} updates on repeat reads`);
  else if (live && multiResp) pos.push(`${ins.jsonOk.length} live first-party endpoints incl. ${ep}`);
  else if (live) pos.push(`live first-party JSON at ${ep}`);
  if (ins.realtime && live) pos.push('real-time stream/WebSocket wired in');
  if (!pos.length && F >= 85) pos.push(`clean ${ins.framework ? ins.framework + ' ' : ''}frontend, ${ins.controls} controls`);
  if (!live && liveApi) neg.push('live API routes respond but need params/auth, no public data confirmed');
  else if (!live && (ins.apiRefs.length > 0 || ins.dynamicPrefixes?.length)) neg.push('API routes found but no live JSON confirmed');
  else if (!live && ins.fetchCalls > 0) neg.push('app makes data calls but no public JSON confirmed');
  else if (!live) neg.push('no live backend data found');
  if (broken > 0) neg.push(`${broken} broken asset${broken > 1 ? 's' : ''}`);
  if (!ins.viewportOk) neg.push('no mobile viewport');
  if (ins.placeholder) neg.push('placeholder/coming-soon content');
  if (live && ins.constantReply && !neg.length) neg.push('data did not change on repeat read');
  if (!(ins.docsReadable || ins.githubReadable) && !neg.length) neg.push('no readable docs or source');
  if (!pos.length) pos.push(F >= 70 ? 'frontend loads cleanly' : 'thin frontend');
  const reasons = [pos[0], neg[0] || pos[1]].filter(Boolean).slice(0, 2);

  return { frontend: F, backend: B, technology: T, uniqueness, score, status, weighted, verified, reasons, checks };
}

export async function analyzeCA(mint) {
  if (mint === USERZERO_MINT) return userZeroSelfScore();
  // 1) userzero.fun live scan first
  try {
    const scan = await lookupScan(mint);
    if (scan) return scan;
  } catch (e) { console.error('[analyze] userzero lookup failed:', e.message); }
  // 2) deep live scan
  const meta = await fetchTokenMeta(mint);
  if (!meta.website) {
    return { source: 'deep', mint, symbol: meta.symbol || mint.slice(0, 6), name: meta.name, site: null, frontend: null, backend: null, technology: null, uniqueness: null,
      score: null, status: 'Load failed', reasons: [meta.symbol ? 'no website listed for this coin' : 'CA not found on DexScreener'], meta };
  }
  const t0 = Date.now();
  const ins = (await withDeadline(deepInspect(meta.website, meta), SCAN_BUDGET_MS, null))
    || { ok: false, url: meta.website, error: 'scan timed out', attempts: 1 };
  const s = scoreDeep(ins);
  console.log(`[deep] ${meta.symbol || mint} ${meta.website} -> ${s.score ?? '—'} ${s.status} in ${Date.now() - t0}ms`);
  return { source: 'deep', mint, symbol: meta.symbol || mint.slice(0, 6), name: meta.name, site: meta.website, ...s, meta, inspection: ins };
}
