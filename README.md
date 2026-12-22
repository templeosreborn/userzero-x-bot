# userzero-x-bot

Auto-tweet + mention-reply bot for [@userzeroagent](https://x.com/userzeroagent), connected to the live scanner at [userzero.fun](https://www.userzero.fun/).

Runs as a Render **web service** (Node 20+) so it has a public HTTPS URL for `/health` and the X **OAuth 2.0 Authorization Code + PKCE** flow (X apps created on/after Dec 1, 2026 cannot use OAuth 1.0a).

## What it does

- **Mention replies** (every `MENTION_POLL_SEC`, default 45s): reads @userzeroagent mentions, finds a Solana CA in the mention or the post it replies to, and replies with a score.
  - If userzero.fun already scanned the CA, the reply uses its exact live Frontend / Backend / Uniqueness / Site score and status (Site passed, Provisional, Below threshold, Load failed).
  - Otherwise it runs a live analysis: DexScreener (pump.fun API as fallback) for name/ticker/website, then inspects the website HTML, JS bundles, mobile viewport, controls, docs links and first-party JSON endpoints. Score = 35% Frontend + 25% Backend + 40% Technology, the same weighting as userzero.fun's Evidence score v2. Ratings: Site passed 70+ (needs confirmed first-party JSON), Provisional 45-69, Weak 25-44, Fail <25.
  - Never replies to itself, dedupes replied mention ids (memory + `data/state.json`), backs off on 429.
- **Auto-tweets** (checks every `AUTOTWEET_CHECK_SEC`, default 180s; at most one per `AUTOTWEET_MIN_GAP_MIN`, default 25 min): posts newly passed screens from userzero.fun (and notable high/low scans), one tweet per coin ever. If nothing new passed for `PULSE_HOURS` (default 4), posts a desk pulse.
- On first start it marks scans older than 2h as already covered and ignores mentions older than startup, so it never dumps a backlog.

## userzero.fun data source

Public JSON used by the site's own frontend:
- `GET https://www.userzero.fun/api/state?since=` → `reports[]` with `mint, symbol, site, frontend, backend, technology, unique.value, total, siteScore, scoreStatus, sitePassed, finished, id`
- `GET https://www.userzero.fun/api/report/<id>` → full report with per-check results (used for the "why" line)
- `GET https://www.userzero.fun/api/portfolio` → desk positions / P&L

The site's columns are Frontend, Backend, Technology, Uniqueness, Site score. Uniqueness is "separate from score". Site score = 35% Frontend + 25% Backend + 40% Technology. Provisional scores are capped at 64.

## Setup on Render

1. Environment variables: `X_CLIENT_ID`, `X_CLIENT_SECRET` (OAuth 2.0 Client ID / Secret from the X app's "Keys and tokens").
2. In the X app, set the callback URL / redirect URI to `https://<service>.onrender.com/oauth/callback` and the website URL to the service URL. App permissions: Read and write. Type: Web App (confidential client).
3. Open `https://<service>.onrender.com/oauth/start` in a browser logged in as @userzeroagent and approve.
4. Copy `X_REFRESH_TOKEN` from the confirmation page into Render Environment so the connection survives redeploys (Render's disk is ephemeral). X rotates refresh tokens; the bot stores the newest one on disk and uses it while the instance lives.

Without credentials the service stays up in standby:
- no client id/secret → `Waiting for X_CLIENT_ID and X_CLIENT_SECRET in Render Environment`
- client set, no refresh token → `Ready for OAuth: open <url>/oauth/start in your browser as @userzeroagent`

## Local

```bash
npm install
DRY_RUN=true npm test     # real userzero.fun data, no calls to api.x.com
DRY_RUN=true node scripts/analyze.mjs <CA>
```

## Endpoints

- `GET /health` → JSON status (mode standby / standby-oauth / active, last polls, counts)
- `GET /oauth/start` → redirect to X authorize
- `GET /oauth/callback` → token exchange, starts loops, shows refresh token

## Deep scan for unscanned CAs

Coins not in userzero.fun `/api/state` get a deep scan modeled on userzero.fun Evidence score v2 checks: frontend structure, bundles/assets, controls, routes, mobile viewport; first-party API discovery in HTML/JS (including param/auth JSON routes, SSE, Next.js data) with repeat reads; docs/GitHub links on the page; uniqueness kept separate. Same 35/25/40 weighting and labels (Site passed, Provisional capped at 64, Below threshold, Load failed). Scans have per-request timeouts, a 32s budget, and block private/localhost URLs.

$USERZERO (5zqj7o6umSxDA5DK9UZGed66W63hgtwMEVGNM8Ykpump), or a question about User Zero's own score with no other CA, always returns 94/100 · Site passed.

Every mention gets a reply: the CA is looked for in the mention, the parent post and any quoted post; with no CA the bot replies with a short prompt asking for a Solana CA.
