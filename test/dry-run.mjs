// Local dry-run tests. DRY_RUN=true, and fetch is wrapped so any request to *.x.com fails the test.
process.env.DRY_RUN = 'true';
process.env.STATE_DIR = './data/test';
process.env.PORT = process.env.PORT || '18787';
process.env.RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || 'https://userzero-x-bot.onrender.com';

const xCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = typeof input === 'string' ? input : input?.url || String(input);
  if (/(^|\/\/|\.)x\.com\//i.test(u) || /api\.twitter\.com/i.test(u)) { xCalls.push(u); throw new Error('BLOCKED call to X: ' + u); }
  return realFetch(input, init);
};

import fs from 'node:fs';
fs.rmSync('./data/test', { recursive: true, force: true });

const { fetchState, latestByMint, normalizeReport, fetchReport } = await import('../src/userzero.js');
const { analyzeCA, extractCAs } = await import('../src/analyze.js');
const { formatReply, formatAutoTweet, formatPulse, xLength } = await import('../src/format.js');
const { authorizeUrl, challengeOf } = await import('../src/x.js');
const { buildReplyForText, pickAutoTweet } = await import('../src/index.js');
const { config } = await import('../src/config.js');

let failures = 0;
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) failures++; };
const show = (label, text) => console.log(`\n--- ${label} (${xLength(text)} X chars) ---\n${text}\n`);

// 1. userzero.fun live data
const st = await fetchState({ maxAgeMs: 0 });
const latest = [...latestByMint(st.reports || []).values()].map((r) => normalizeReport(r));
check(latest.length > 0, `userzero.fun /api/state returned ${latest.length} scanned coins`);
const passed = latest.filter((r) => r.passed).sort((a, b) => b.finished - a.finished);
console.log('statuses:', JSON.stringify(latest.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {})));

// status mapping matches site labels
for (const r of st.reports) {
  const n = normalizeReport(r);
  if (r.scoreStatus && n.status !== r.scoreStatus) { check(false, `status mismatch ${r.symbol}: ${n.status} vs site ${r.scoreStatus}`); break; }
}

// 2. auto-tweet formatting on real passed screens
for (const p of passed.slice(0, 3)) {
  const detail = p.reportId != null ? await fetchReport(p.reportId) : null;
  const full = normalizeReport(st.reports.find((r) => r.id === p.reportId) || p, detail);
  const text = formatAutoTweet(full, 'passed');
  show(`auto-tweet ${full.symbol} [${full.source}]`, text);
  check(xLength(text) <= 280, `auto-tweet ${full.symbol} <= 280`);
  check(text.includes(full.mint), `auto-tweet ${full.symbol} includes CA`);
}

// 3. mention reply for a coin already on userzero.fun
const known = passed[0] || latest[0];
const b1 = await buildReplyForText(`@userzeroagent score this https://pump.fun/coin/${known.mint} pls`);
show(`mention reply (on userzero.fun) ${known.mint}`, b1.reply);
check(b1.analysis.source === 'userzero.fun', 'known coin answered from userzero.fun live scan');
check(b1.analysis.score === known.score && b1.analysis.status === known.status, `known coin score/status match site (${known.score} ${known.status})`);
check(xLength(b1.reply) <= 280, 'known-coin reply <= 280');

// 4. mention reply for a fresh CA not scanned on userzero.fun (USERZERO itself)
const fresh = process.env.FRESH_CA || '5zqj7o6umSxDA5DK9UZGed66W63hgtwMEVGNM8Ykpump';
const onSite = latest.some((r) => r.mint === fresh);
const b2 = await buildReplyForText(`@userzeroagent what do you think of ${fresh}?`);
show(`mention reply (fresh CA) ${fresh}`, b2.reply);
console.log('fresh analysis:', JSON.stringify({ source: b2.analysis.source, symbol: b2.analysis.symbol, site: b2.analysis.site, F: b2.analysis.frontend, B: b2.analysis.backend, T: b2.analysis.technology, U: b2.analysis.uniqueness, score: b2.analysis.score, status: b2.analysis.status, reasons: b2.analysis.reasons }));
check(onSite || b2.analysis.source === 'live', onSite ? 'fresh CA is on userzero.fun now' : 'fresh CA used live fallback analysis');
check(xLength(b2.reply) <= 280, 'fresh-CA reply <= 280');

// 5. other statuses format cleanly
for (const r of latest.filter((x) => !x.passed).slice(0, 3)) {
  const text = formatReply(r);
  show(`reply ${r.symbol} (${r.status})`, text);
  check(xLength(text) <= 280, `reply ${r.symbol} <= 280`);
}

// 6. desk pulse
const passedAll = latest.filter((r) => r.passed);
const pulse = formatPulse({ scanned: latest.length, passed: passedAll.length, avgPass: passedAll.reduce((a, r) => a + r.score, 0) / (passedAll.length || 1), top: [...passedAll].sort((a, b) => b.score - a.score)[0] });
show('desk pulse', pulse);
check(xLength(pulse) <= 280, 'pulse <= 280');

// 7. CA extraction
check(extractCAs('check 5zqj7o6umSxDA5DK9UZGed66W63hgtwMEVGNM8Ykpump!')[0] === '5zqj7o6umSxDA5DK9UZGed66W63hgtwMEVGNM8Ykpump', 'extract bare CA');
check(extractCAs('https://pump.fun/coin/G64dLMoT5A5htswsZAKezvdJT8xUATjs7FvkJuLxpump')[0] === 'G64dLMoT5A5htswsZAKezvdJT8xUATjs7FvkJuLxpump', 'extract CA from pump.fun link');
check(extractCAs('hello @userzeroagent').length === 0, 'no false CA');

// 8. OAuth URL generation (no network)
const url = new URL(authorizeUrl({ state: 'st4te', challenge: challengeOf('verifier') }));
console.log('authorize URL:', url.origin + url.pathname, Object.fromEntries(url.searchParams));
check(url.origin + url.pathname === 'https://x.com/i/oauth2/authorize', 'authorize URL host/path');
check(url.searchParams.get('code_challenge_method') === 'S256' && url.searchParams.get('scope') === 'tweet.read tweet.write users.read offline.access', 'PKCE S256 + scopes');
check(url.searchParams.get('redirect_uri') === 'https://userzero-x-bot.onrender.com/oauth/callback', 'redirect_uri uses RENDER_EXTERNAL_URL');

check(config.dryRun === true, 'DRY_RUN active');
check(xCalls.length === 0, `zero calls to x.com (${xCalls.length})`);
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL TESTS PASSED');
process.exit(failures ? 1 : 0);
