// @userzeroagent bot: HTTP server (/health, OAuth 2.0 PKCE) + mention-reply loop + auto-tweet loop.
import http from 'node:http';
import crypto from 'node:crypto';
import { config, redirectUri } from './config.js';
import { loadState, getState, saveState, markReplied, hasReplied, bumpPostsToday, postsToday } from './state.js';
import { auth, authorizeUrl, newVerifier, challengeOf, exchangeCode, refreshAccessToken, currentRefreshToken, getMe, getMentions, postTweet, RateLimitError } from './x.js';
import { fetchState, fetchReport, latestByMint, normalizeReport, siteScoreOf } from './userzero.js';
import { analyzeCA, extractCAs, asksUserZeroScore, userZeroSelfScore } from './analyze.js';
import { formatReply, formatAutoTweet, formatPulse, formatNoCaPrompt, xLength } from './format.js';

loadState();

const status = {
  mode: 'standby',
  startedAt: new Date().toISOString(),
  loopsRunning: false,
  lastMentionPoll: null,
  lastMentionError: null,
  lastAutoCheck: null,
  lastAutoError: null,
  repliesSent: 0,
  autoTweetsSent: 0,
  mentionsSeen: 0,
};

const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let stopping = false;
const backoff = { mentions: 0, auto: 0 };

function hasClient() { return Boolean(config.clientId && config.clientSecret); }

function computeMode() {
  if (config.dryRun) return 'dry-run';
  if (status.loopsRunning) return 'active';
  if (hasClient()) return 'standby-oauth';
  return 'standby';
}

// ---------------- mention replies ----------------
function mentionText(m, includes) {
  const full = (t) => {
    let x = t.note_tweet?.text || t.text || '';
    for (const u of t.entities?.urls || []) x += '\n' + (u.expanded_url || u.unwound_url || '');
    return x;
  };
  const parts = [full(m)];
  const refs = [...(m.referenced_tweets || [])].sort((a, b) => (a.type === 'replied_to' ? 0 : 1) - (b.type === 'replied_to' ? 0 : 1));
  for (const ref of refs) {
    if (ref.type !== 'replied_to' && ref.type !== 'quoted') continue; // parent tweet + quoted tweet
    const t = (includes?.tweets || []).find((x) => x.id === ref.id);
    if (t) parts.push(full(t));
  }
  return parts.join('\n');
}

export async function buildReplyForText(text) {
  const cas = extractCAs(text);
  // $USERZERO itself, or a question about User Zero's own score with no other CA -> confirmed 94/100.
  const others = cas.filter((c) => c !== userZeroSelfScore().mint);
  if (cas.includes(userZeroSelfScore().mint) || (!others.length && asksUserZeroScore(text))) {
    const a = userZeroSelfScore();
    return { ca: a.mint, analysis: a, reply: formatReply(a) };
  }
  for (const ca of cas) {
    const a = await analyzeCA(ca);
    if (a.status === 'Not found' && cas.length > 1) continue;
    return { ca, analysis: a, reply: formatReply(a) };
  }
  return null;
}

async function pollMentions() {
  const s = getState();
  const me = s.botUserId || config.botUserId;
  status.lastMentionPoll = new Date().toISOString();
  const res = await getMentions(me, s.mentionsSinceId);
  const mentions = res.data || [];
  if (res.meta?.newest_id) { s.mentionsSinceId = res.meta.newest_id; saveState(); }
  // oldest first
  for (const m of [...mentions].reverse()) {
    status.mentionsSeen += 1;
    if (m.author_id === me) continue;            // never reply to itself
    if ((m.referenced_tweets || []).some((r) => r.type === 'retweeted')) continue; // ignore retweets
    if (hasReplied(m.id)) continue;              // dedupe
    const text = mentionText(m, res.includes);
    let built = null;
    try { built = await buildReplyForText(text); } catch (e) { log('[mentions] analysis failed', m.id, e.message); }
    if (!built) built = { ca: null, analysis: { source: 'prompt' }, reply: formatNoCaPrompt() }; // reply to every mention
    if (postsToday() >= config.maxPostsPerDay) { log('[mentions] daily post cap reached, holding reply', m.id); break; }
    const out = await postTweet(built.reply, m.id);
    markReplied(m.id);
    bumpPostsToday();
    status.repliesSent += 1;
    log(`[mentions] replied to ${m.id} about ${built.ca || 'no CA (prompt)'} (${built.analysis.source}) -> ${out?.id}`);
  }
}

// ---------------- auto tweets ----------------
async function deskStats() {
  const st = await fetchState({ maxAgeMs: 0 });
  const latest = [...latestByMint(st.reports || []).values()].map((r) => normalizeReport(r));
  const passed = latest.filter((r) => r.passed);
  const avgPass = passed.length ? passed.reduce((a, r) => a + (r.score || 0), 0) / passed.length : null;
  const top = [...passed].sort((a, b) => b.score - a.score)[0] || null;
  return { scanned: latest.length, passed: passed.length, avgPass, top, latest };
}

export async function pickAutoTweet() {
  const s = getState();
  const { latest } = await deskStats();
  const fresh = latest
    .filter((r) => r.finished && !s.tweetedCoins[r.mint])
    .sort((a, b) => (b.finished || 0) - (a.finished || 0));
  const passed = fresh.find((r) => r.passed);
  if (passed) return { coin: passed, kind: 'passed' };
  if (config.autotweetNotable) {
    const notable = fresh.find((r) => r.score != null && (r.score >= config.notableHigh || (r.status !== 'Load failed' && r.score <= config.notableLow)));
    if (notable) return { coin: notable, kind: 'notable' };
  }
  return null;
}

async function seedAutoTweets() {
  const s = getState();
  if (s.autotweetSeeded) return;
  const st = await fetchState({ maxAgeMs: 0 });
  const now = Date.now();
  // Don't dump the backlog: mark scans finished more than 2h ago as already covered.
  for (const r of latestByMint(st.reports || []).values()) {
    if (!r.finished || now - r.finished > 2 * 3600_000) s.tweetedCoins[r.mint] = { at: null, kind: 'seed' };
  }
  s.autotweetSeeded = true;
  s.lastPassedScreenAt ||= new Date().toISOString();
  saveState();
  log('[auto] seeded', Object.keys(s.tweetedCoins).length, 'older scans as already covered');
}

async function checkAutoTweets() {
  const s = getState();
  status.lastAutoCheck = new Date().toISOString();
  await seedAutoTweets();
  const gapMs = config.autotweetMinGapMin * 60_000;
  const sinceLast = s.lastAutoTweetAt ? Date.now() - Date.parse(s.lastAutoTweetAt) : Infinity;
  if (sinceLast < gapMs) return;
  if (postsToday() >= config.maxPostsPerDay) { log('[auto] daily post cap reached'); return; }

  const pick = await pickAutoTweet();
  if (pick) {
    const raw = ((await fetchState()).reports || []).find((r) => r.mint === pick.coin.mint && r.id === pick.coin.reportId);
    const detail = pick.coin.reportId != null ? await fetchReport(pick.coin.reportId) : null;
    const text = formatAutoTweet(raw ? normalizeReport(raw, detail) : pick.coin, pick.kind);
    const out = await postTweet(text);
    s.tweetedCoins[pick.coin.mint] = { at: new Date().toISOString(), kind: pick.kind, score: pick.coin.score };
    s.lastAutoTweetAt = new Date().toISOString();
    if (pick.kind === 'passed') s.lastPassedScreenAt = s.lastAutoTweetAt;
    saveState();
    bumpPostsToday();
    status.autoTweetsSent += 1;
    log(`[auto] tweeted ${pick.coin.symbol} ${pick.coin.score}/100 (${pick.kind}) -> ${out?.id}`);
    return;
  }
  // Desk pulse if nothing new for PULSE_HOURS
  if (config.pulseHours > 0) {
    const lastNew = Math.max(Date.parse(s.lastPassedScreenAt || 0) || 0, Date.parse(s.lastPulseAt || 0) || 0);
    if (Date.now() - lastNew >= config.pulseHours * 3600_000) {
      const stats = await deskStats();
      const text = formatPulse(stats);
      const out = await postTweet(text);
      s.lastPulseAt = new Date().toISOString();
      s.lastAutoTweetAt = s.lastPulseAt;
      saveState();
      bumpPostsToday();
      status.autoTweetsSent += 1;
      log('[auto] desk pulse posted ->', out?.id);
    }
  }
}

// ---------------- loops ----------------
async function loop(name, fn, intervalSec, key) {
  while (!stopping) {
    let wait = intervalSec * 1000;
    try {
      await fn();
      backoff[key] = 0;
      if (key === 'mentions') status.lastMentionError = null; else status.lastAutoError = null;
    } catch (e) {
      if (key === 'mentions') status.lastMentionError = e.message; else status.lastAutoError = e.message;
      if (e instanceof RateLimitError) {
        wait = Math.max(60_000, e.resetAt - Date.now() + 2000);
        log(`[${name}] rate limited, backing off ${Math.round(wait / 1000)}s`);
      } else {
        backoff[key] = Math.min((backoff[key] || intervalSec * 1000) * 2, 30 * 60_000);
        wait = backoff[key];
        log(`[${name}] error: ${e.message}; retry in ${Math.round(wait / 1000)}s`);
      }
    }
    await sleep(wait);
  }
}

export async function startLoops(reason) {
  if (status.loopsRunning) return;
  status.loopsRunning = true;
  log('[bot] starting mention + auto-tweet loops:', reason);
  try {
    const me = await getMe();
    if (me?.id) {
      const s = getState();
      s.botUserId = me.id;
      saveState();
      log(`[bot] authorized as @${me.username} (${me.id})`);
      if (me.username && me.username.toLowerCase() !== config.botHandle.toLowerCase()) log(`[bot] WARNING: authorized account is @${me.username}, expected @${config.botHandle}`);
      if (!s.mentionsSinceId && !config.replyToOldMentions) {
        const r = await getMentions(me.id, null);
        if (r.meta?.newest_id) { s.mentionsSinceId = r.meta.newest_id; saveState(); log('[mentions] baseline set at', s.mentionsSinceId, '(older mentions ignored)'); }
        else { s.mentionsSinceId = String((BigInt(Date.now() - 1288834974657) << 22n)); saveState(); }
      }
    }
  } catch (e) { log('[bot] could not read authorized user:', e.message); }
  loop('mentions', pollMentions, config.mentionPollSec, 'mentions');
  loop('auto', checkAutoTweets, config.autotweetCheckSec, 'auto');
}

// ---------------- OAuth helpers ----------------
const pending = new Map(); // state -> { verifier, at }
function prunePending() { for (const [k, v] of pending) if (Date.now() - v.at > 15 * 60_000) pending.delete(k); }

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;background:#0f1115;color:#e8eaed;font:15px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{background:#171a21;border:1px solid #262b36;border-radius:16px;padding:28px 30px;max-width:620px;width:92%}h1{font-size:20px;margin:0 0 10px}
code,textarea{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}textarea{width:100%;box-sizing:border-box;background:#0f1115;color:#9fe870;border:1px solid #262b36;border-radius:10px;padding:10px;font-size:13px}
button,a.btn{display:inline-block;margin-top:10px;background:#9fe870;color:#0f1115;border:0;border-radius:10px;padding:9px 14px;font-weight:600;cursor:pointer;text-decoration:none}.muted{color:#9aa3b2;font-size:13px}</style></head>
<body><div class="card">${body}</div></body></html>`;
}

function setupAllowed(url) {
  if (!config.oauthSetupKey) return true;
  return url.searchParams.get('key') === config.oauthSetupKey;
}

// ---------------- HTTP ----------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const send = (code, type, body) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
  try {
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/healthz')) {
      status.mode = computeMode();
      const s = getState();
      return send(200, 'application/json', JSON.stringify({
        ok: true, mode: status.mode, dryRun: config.dryRun, loopsRunning: status.loopsRunning,
        clientConfigured: hasClient(), refreshTokenPresent: Boolean(currentRefreshToken()),
        authorizedUser: auth.authorizedUser ? { id: auth.authorizedUser.id, username: auth.authorizedUser.username } : null,
        authError: auth.lastError, startedAt: status.startedAt,
        mentions: { lastPoll: status.lastMentionPoll, seen: status.mentionsSeen, repliesSent: status.repliesSent, lastError: status.lastMentionError, sinceId: s.mentionsSinceId },
        autoTweet: { lastCheck: status.lastAutoCheck, sent: status.autoTweetsSent, lastTweetAt: s.lastAutoTweetAt, trackedCoins: Object.keys(s.tweetedCoins).length, lastError: status.lastAutoError },
        postsToday: postsToday(),
      }));
    }
    if (req.method === 'GET' && url.pathname === '/') {
      status.mode = computeMode();
      return send(200, 'text/html; charset=utf-8', page('User Zero X bot', `<h1>User Zero X bot</h1><p>Status: <b>${esc(status.mode)}</b></p><p class="muted">@${esc(config.botHandle)} · <a href="/health" style="color:#9fe870">/health</a></p>`));
    }
    if (req.method === 'GET' && url.pathname === '/oauth/start') {
      if (!hasClient()) return send(503, 'text/html; charset=utf-8', page('Not configured', '<h1>Waiting for X_CLIENT_ID and X_CLIENT_SECRET</h1><p>Add them in the Render Environment tab, then reload this page.</p>'));
      if (!setupAllowed(url)) return send(403, 'text/plain', 'Forbidden');
      prunePending();
      const state = newVerifier().slice(0, 32);
      const verifier = newVerifier();
      pending.set(state, { verifier, at: Date.now() });
      res.writeHead(302, { location: authorizeUrl({ state, challenge: challengeOf(verifier) }), 'cache-control': 'no-store' });
      return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/oauth/callback') {
      const err = url.searchParams.get('error');
      if (err) return send(400, 'text/html; charset=utf-8', page('Authorization cancelled', `<h1>Authorization not completed</h1><p>${esc(err)}: ${esc(url.searchParams.get('error_description') || '')}</p><a class="btn" href="/oauth/start">Try again</a>`));
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const p = state && pending.get(state);
      if (!code || !p) return send(400, 'text/html; charset=utf-8', page('Invalid callback', '<h1>Invalid or expired OAuth state</h1><a class="btn" href="/oauth/start">Start again</a>'));
      pending.delete(state);
      if (config.dryRun) return send(200, 'text/plain', 'DRY_RUN: token exchange skipped');
      try {
        await exchangeCode(code, p.verifier);
      } catch (e) {
        auth.lastError = e.message;
        log('[oauth] code exchange failed:', e.message);
        return send(502, 'text/html; charset=utf-8', page('Token exchange failed', `<h1>Token exchange failed</h1><p class="muted">${esc(e.message)}</p><a class="btn" href="/oauth/start">Try again</a>`));
      }
      let me = null;
      try { me = await getMe(); } catch {}
      startLoops('oauth callback').catch((e) => log('[bot] start failed', e.message));
      const rt = getState().refreshToken || '';
      log('[oauth] authorized', me ? '@' + me.username : '', '- refresh token issued (shown only on the callback page)');
      return send(200, 'text/html; charset=utf-8', page('Connected', `<h1>Connected${me ? ' as @' + esc(me.username) : ''}</h1>
<p>Mention replies and auto-tweets are now running.</p>
<p>Copy this refresh token and save it in Render → Environment as <code>X_REFRESH_TOKEN</code> so the bot stays connected after redeploys. Keep it private.</p>
<textarea id="rt" rows="4" readonly>${esc(rt)}</textarea>
<button onclick="navigator.clipboard.writeText(document.getElementById('rt').value);this.textContent='Copied'">Copy X_REFRESH_TOKEN</button>
<p class="muted">Callback URL: <code>${esc(redirectUri())}</code></p>`));
    }
    return send(404, 'application/json', JSON.stringify({ error: 'not found' }));
  } catch (e) {
    return send(500, 'application/json', JSON.stringify({ error: e.message }));
  }
});

// ---------------- startup ----------------
async function main() {
  await new Promise((r) => server.listen(config.port, '0.0.0.0', r));
  log(`[http] listening on :${config.port}`);
  const base = config.externalUrl || `http://localhost:${config.port}`;
  log(`[oauth] callback URL: ${redirectUri()}`);

  if (config.dryRun) { status.mode = 'dry-run'; log('[bot] DRY_RUN=true: no calls to api.x.com will be made'); return; }

  if (!hasClient()) {
    status.mode = 'standby';
    log('Waiting for X_CLIENT_ID and X_CLIENT_SECRET in Render Environment');
  } else if (!currentRefreshToken()) {
    status.mode = 'standby-oauth';
    log(`Ready for OAuth: open ${base}/oauth/start in your browser as @${config.botHandle}`);
  } else {
    try {
      await refreshAccessToken();
      await startLoops('refresh token');
      status.mode = 'active';
    } catch (e) {
      auth.lastError = e.message;
      status.mode = 'standby-oauth';
      log('[auth] refresh failed:', e.message);
      log(`Ready for OAuth: open ${base}/oauth/start in your browser as @${config.botHandle}`);
    }
  }

  // Keep watching for configuration changes / retry refresh without crash-looping.
  setInterval(async () => {
    if (stopping || status.loopsRunning || config.dryRun || !hasClient()) return;
    if (!currentRefreshToken()) return;
    try { await refreshAccessToken(); await startLoops('refresh token retry'); status.mode = 'active'; }
    catch (e) { auth.lastError = e.message; }
  }, 5 * 60_000).unref();
}

function shutdown(sig) {
  if (stopping) return;
  stopping = true;
  log(`[bot] ${sig} received, shutting down`);
  saveState();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => log('[bot] unhandled rejection:', e?.message || e));

main().catch((e) => { console.error('[bot] fatal startup error:', e); /* stay alive for logs */ });

export { xLength, formatReply, formatAutoTweet };
