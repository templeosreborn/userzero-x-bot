// userzero.fun live data. Public JSON endpoints used by the site's own frontend:
//   GET /api/state?since=   -> { feed, now, queue, stats, pinned, reports[] }
//   GET /api/report/<id>    -> full report for one inspection (checks, log, obs)
//   GET /api/portfolio      -> desk wallet positions and P&L
import { config } from './config.js';

const UA = 'userzero-x-bot/1.0 (+https://www.userzero.fun)';

async function getJson(url, timeoutMs = 12000) {
  const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.json();
}

let cache = { at: 0, data: null };

export async function fetchState({ maxAgeMs = 20000 } = {}) {
  if (cache.data && Date.now() - cache.at < maxAgeMs) return cache.data;
  const data = await getJson(`${config.siteBase}/api/state?since=`);
  cache = { at: Date.now(), data };
  return data;
}

export async function fetchReport(id) {
  try { return await getJson(`${config.siteBase}/api/report/${encodeURIComponent(id)}`); } catch { return null; }
}

export async function fetchPortfolio() {
  try { return await getJson(`${config.siteBase}/api/portfolio`); } catch { return null; }
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// Mirrors the site's own helpers (wr / Tr / j in the userzero.fun bundle).
export function siteScoreOf(r) {
  if (finite(r.total)) return r.total;
  if (![r.frontend, r.backend, r.technology].some(finite)) return null;
  const c = (v) => (finite(v) ? Math.max(0, Math.min(100, v)) : 0);
  return Math.min(64, Math.round((35 * c(r.frontend) + 25 * c(r.backend) + 40 * c(r.technology)) / 100));
}

export function sitePassedOf(r) {
  const br = r.obs?.backendReview ?? r.backendReview;
  const linked = r.obs?.source?.linked ?? r.linked;
  const records = r.obs?.records ?? r.responses;
  return !r.error && !r.missingBackend && finite(r.total) && r.total >= 70 && r.total <= 100 && finite(r.backend)
    && br?.completed === true && br.samples >= 3 && linked > 0 && records > 0;
}

export function statusOf(r) {
  if (!finite(r.total)) return siteScoreOf(r) == null ? 'Load failed' : 'Provisional';
  return sitePassedOf(r) ? 'Site passed' : 'Below threshold';
}

// Latest finished report per mint.
export function latestByMint(reports = []) {
  const map = new Map();
  for (const r of reports) {
    if (!r?.mint) continue;
    const prev = map.get(r.mint);
    if (!prev || (r.finished || 0) > (prev.finished || 0)) map.set(r.mint, r);
  }
  return map;
}

const CHECK_PHRASES = [
  [/confirmed a data-backed product action/i, 'product actions backed by live data', 'no data-backed product action confirmed'],
  [/product actions that responded/i, 'product controls responded', 'product controls did not respond'],
  [/response values appeared on screen|response values visible/i, 'backend data shown on screen', 'backend data not shown on screen'],
  [/first-party json received/i, 'first-party JSON received', 'no first-party JSON received'],
  [/nonempty structured data/i, 'structured backend data', 'no structured backend data'],
  [/source or documentation/i, 'docs/source reviewed', 'docs/source not readable'],
  [/displayed response changed/i, 'live data updates on repeat reads', 'data did not change on repeat reads'],
  [/displayed data linked to a read/i, 'displayed data traced to source', 'displayed data not traced to source'],
  [/distinct responses linked/i, 'responses linked to the interface', 'responses not linked to the interface'],
  [/fits a phone viewport/i, 'fits mobile', 'not mobile friendly'],
  [/visible controls/i, 'visible controls', 'no visible controls'],
];

function phrase(label, ok) {
  for (const [re, good, bad] of CHECK_PHRASES) if (re.test(label)) return ok ? good : bad;
  const l = label.toLowerCase();
  return ok ? l : 'no ' + l.replace(/^no /, '');
}

function reasonFromReport(r, detail) {
  if (r.error) return [String(r.error).toLowerCase()];
  const reasons = [];
  const checks = detail?.checks || r.checks;
  if (Array.isArray(checks) && checks.length) {
    const passed = [], failed = [];
    for (const c of checks) for (const it of c.items || []) (it[1] ? passed : failed).push({ group: c.label, label: String(it[2] || '').replace(/\s*·.*$/, '') });
    const goodOrder = [/data-backed product action/i, /response values/i, /first-party json/i, /product actions that responded/i];
    for (const re of goodOrder) { const p = passed.find((x) => re.test(x.label)); if (p) { reasons.push(phrase(p.label, true)); break; } }
    const badOrder = [/source or documentation/i, /displayed data linked/i, /displayed response changed/i, /.*/];
    for (const re of badOrder) { const f = failed.find((x) => re.test(x.label)); if (f) { reasons.push(phrase(f.label, false)); break; } }
  }
  if (!reasons.length && r.missingBackend) reasons.push(String(r.missingBackend).toLowerCase());
  return reasons.slice(0, 2);
}

export function normalizeReport(r, detail = null) {
  const score = siteScoreOf(r);
  const status = statusOf(r);
  const u = r.unique || detail?.unique || null;
  return {
    source: 'userzero.fun',
    mint: r.mint,
    symbol: r.symbol || r.name || r.mint.slice(0, 6),
    name: r.name || r.symbol,
    site: r.site || null,
    frontend: finite(r.frontend) ? r.frontend : null,
    backend: finite(r.backend) ? r.backend : null,
    technology: finite(r.technology) ? r.technology : null,
    uniqueness: finite(u?.value) ? u.value : null,
    score,
    status,
    passed: status === 'Site passed',
    reasons: reasonFromReport(r, detail),
    finished: r.finished || null,
    reportId: r.id ?? null,
    category: r.category || null,
  };
}

// Find the newest finished userzero.fun scan for a mint (case-sensitive base58).
export async function lookupScan(mint) {
  const st = await fetchState();
  const reports = (st.reports || []).filter((r) => r.mint === mint && r.finished);
  if (!reports.length) return null;
  reports.sort((a, b) => (b.finished || 0) - (a.finished || 0));
  const r = reports[0];
  const detail = r.id != null ? await fetchReport(r.id) : null;
  return normalizeReport(r, detail && !detail.error?.message ? detail : null);
}
