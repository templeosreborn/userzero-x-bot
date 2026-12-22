// Runtime configuration from environment variables.
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && v !== undefined && v !== '' ? n : d; };
const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v)));

export const config = {
  port: num(process.env.PORT, 10000),
  externalUrl: (process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  dryRun: bool(process.env.DRY_RUN, false),
  clientId: (process.env.X_CLIENT_ID || '').trim(),
  clientSecret: (process.env.X_CLIENT_SECRET || '').trim(),
  refreshToken: (process.env.X_REFRESH_TOKEN || '').trim(),
  botHandle: (process.env.BOT_HANDLE || 'userzeroagent').replace(/^@/, ''),
  botUserId: (process.env.BOT_USER_ID || '2135373821553074177').trim(),
  siteBase: (process.env.USERZERO_BASE || 'https://www.userzero.fun').replace(/\/+$/, ''),
  siteLink: 'https://www.userzero.fun/',
  mentionPollSec: num(process.env.MENTION_POLL_SEC, 45),
  autotweetCheckSec: num(process.env.AUTOTWEET_CHECK_SEC, 180),
  autotweetMinGapMin: num(process.env.AUTOTWEET_MIN_GAP_MIN, 25),
  autotweetNotable: bool(process.env.AUTOTWEET_NOTABLE, true),
  notableHigh: num(process.env.NOTABLE_HIGH, 80),
  notableLow: num(process.env.NOTABLE_LOW, 30),
  pulseHours: num(process.env.PULSE_HOURS, 4),
  maxPostsPerDay: num(process.env.MAX_POSTS_PER_DAY, 40),
  replyToOldMentions: bool(process.env.REPLY_TO_OLD_MENTIONS, false),
  stateDir: process.env.STATE_DIR || './data',
  oauthSetupKey: (process.env.OAUTH_SETUP_KEY || '').trim(),
};

export function redirectUri() {
  const base = config.externalUrl || `http://localhost:${config.port}`;
  return `${base}/oauth/callback`;
}
