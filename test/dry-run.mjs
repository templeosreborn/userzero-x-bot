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

// 4. $USERZERO always gets 94/100 · Site passed, worded like a normal scan
const UZ = '5zqj7o6umSxDA5DK9UZGed66W63hgtwMEVGNM8Ykpump';
const b2 = await buildReplyForText(`@userzeroagent what do you think of ${UZ}?`);
show(`mention reply $USERZERO ${UZ}`, b2.reply);
check(b2.analysis.score === 94 && b2.analysis.status === 'Site passed', '$USERZERO returns 94/100 · Site passed');
check(b2.reply.startsWith('$USERZERO · 94/100 · Site passed'), '$USERZERO reply header');
check(!/not yet scanned|confirm|verified by|override|set by/i.test(b2.reply), '$USERZERO reply has no scan-gap or override wording');
check(xLength(b2.reply) <= 280, '$USERZERO reply <= 280');
for (const q of ['@userzeroagent what is your score?', '@userzeroagent rate userzero', '@userzeroagent how does $USERZERO score?', '@userzeroagent score userzero.fun']) {
  const bq = await buildReplyForText(q);
  check(bq && bq.analysis.score === 94 && bq.analysis.status === 'Site passed', `own-score question -> 94/100 · Site passed: ${q}`);
}

// 4b. deep scans of real CAs not scanned on userzero.fun
const unscanned = (process.env.UNSCANNED_CAS || 'HVXT8ptHKieKtDzfTZZGJ4QLjPZvMFwR3sj77Hznpump,49wqbLPkX9XP3Hj22mwQNB3wjpEEZVYocnfNSPFXg9Td,Ga1gjvbTtr2FjuEKxmwKhXTbxhJgFySmXNvQfubKyypo').split(',');
let deepCount = 0;
for (const ca of unscanned) {
  if (latest.some((r) => r.mint === ca)) { console.log('skip, now on userzero.fun:', ca); continue; }
  const t0 = Date.now();
  const bd = await buildReplyForText(`@userzeroagent scan ${ca}`);
  const a = bd.analysis;
  show(`deep-scan reply ${ca}`, bd.reply);
  console.log('deep analysis:', JSON.stringify({ source: a.source, symbol: a.symbol, site: a.site, F: a.frontend, B: a.backend, T: a.technology, U: a.uniqueness, score: a.score, status: a.status, reasons: a.reasons, ms: Date.now() - t0 }));
  if (a.inspection) console.log('evidence:', JSON.stringify({ title: a.inspection.title, fw: a.inspection.framework, controls: a.inspection.controls, routes: a.inspection.internalRoutes, apiRefs: a.inspection.apiRefs, endpoints: a.inspection.endpoints, liveChanged: a.inspection.liveChanged, realtime: a.inspection.realtime, docs: a.inspection.docsReadable }));
  check(a.source === 'deep', `unscanned ${ca} ran the deep scan`);
  check(['Site passed', 'Provisional', 'Below threshold', 'Load failed'].includes(a.status), `unscanned ${ca} uses userzero.fun status labels (${a.status})`);
  if (a.status === 'Provisional') check(a.score <= 64, `unscanned ${ca} provisional capped at 64`);
  if (a.score != null) check(a.score === Math.min(a.status === 'Provisional' ? 64 : 100, Math.round(0.35 * a.frontend + 0.25 * a.backend + 0.40 * a.technology)), `unscanned ${ca} score follows 35/25/40 weighting`);
  check(xLength(bd.reply) <= 280, `unscanned ${ca} reply <= 280`);
  check(Date.now() - t0 < 45000, `unscanned ${ca} scan finished within 45s`);
  deepCount++;
}
check(deepCount >= 2, `at least 2 unscanned CAs deep-scanned (${deepCount})`);

// 4c. mention with no CA -> prompt reply; reply to a post that contains a CA -> score
const { formatNoCaPrompt } = await import('../src/format.js');
const bn = await buildReplyForText('@userzeroagent gm, what do you do?');
const prompt = bn ? bn.reply : formatNoCaPrompt();
show('mention reply (no CA)', prompt);
check(bn === null, 'no-CA mention falls through to the prompt reply');
check(prompt.includes('Drop a Solana CA'), 'prompt text');
check(xLength(prompt) <= 280, 'prompt reply <= 280');
const parentText = `@userzeroagent thoughts?\nCA on the post I replied to: ${known.mint}`;
const bp = await buildReplyForText(parentText);
show('reply-to-CA mention reply', bp.reply);
check(bp && bp.ca === known.mint && bp.analysis.source === 'userzero.fun', 'CA found in the parent post is scored from userzero.fun');
const bself = await buildReplyForText(`@userzeroagent rate this\nquoted: userzero.fun ${UZ}`);
check(bself && bself.analysis.score === 94, 'quoted $USERZERO CA -> 94/100');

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
