// X API v2 client using OAuth 2.0 Authorization Code + PKCE (confidential client) with refresh tokens.
// All calls to api.x.com are blocked when DRY_RUN=true.
import crypto from 'node:crypto';
import { config, redirectUri } from './config.js';
import { getState, saveState } from './state.js';

const TOKEN_URL = 'https://api.x.com/2/oauth2/token';
const API = 'https://api.x.com/2';
export const SCOPES = 'tweet.read tweet.write users.read offline.access';

export const auth = {
  accessToken: null,
  expiresAt: 0,
  refreshing: null,
  lastError: null,
  authorizedUser: null,
};

export const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const newVerifier = () => b64url(crypto.randomBytes(48));
export const challengeOf = (verifier) => b64url(crypto.createHash('sha256').update(verifier).digest());

export function currentRefreshToken() {
  // Prefer the most recently rotated token saved on disk, else the one from the environment.
  return getState().refreshToken || config.refreshToken || null;
}

export function authorizeUrl({ state, challenge }) {
  const p = new URLSearchParams({
    response_type: 'code',
    client_id: config.clientId,
    redirect_uri: redirectUri(),
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return `https://x.com/i/oauth2/authorize?${p.toString()}`;
}

function basicHeader() {
  return 'Basic ' + Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`).toString('base64');
}

async function tokenRequest(params) {
  if (config.dryRun) throw new Error('DRY_RUN: refusing to call api.x.com');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { authorization: basicHeader(), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) {
    const err = new Error(`token endpoint HTTP ${res.status}: ${json.error || ''} ${json.error_description || text.slice(0, 200)}`.trim());
    err.status = res.status;
    throw err;
  }
  return json;
}

function storeTokens(json) {
  auth.accessToken = json.access_token;
  auth.expiresAt = Date.now() + (Number(json.expires_in) || 7200) * 1000;
  auth.lastError = null;
  if (json.refresh_token) {
    const s = getState();
    s.refreshToken = json.refresh_token;
    s.refreshTokenUpdatedAt = new Date().toISOString();
    saveState();
  }
}

export async function exchangeCode(code, verifier) {
  const json = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(), code_verifier: verifier, client_id: config.clientId });
  storeTokens(json);
  return json;
}

export async function refreshAccessToken() {
  if (auth.refreshing) return auth.refreshing;
  auth.refreshing = (async () => {
    const rt = currentRefreshToken();
    if (!rt) throw new Error('no refresh token');
    const json = await tokenRequest({ grant_type: 'refresh_token', refresh_token: rt, client_id: config.clientId });
    storeTokens(json);
    console.log('[auth] access token refreshed, expires in', Math.round((auth.expiresAt - Date.now()) / 60000), 'min');
    return json;
  })().finally(() => { auth.refreshing = null; });
  return auth.refreshing;
}

export async function getAccessToken() {
  if (!auth.accessToken || Date.now() > auth.expiresAt - 5 * 60_000) await refreshAccessToken();
  return auth.accessToken;
}

export class RateLimitError extends Error {
  constructor(resetAt) { super('rate limited'); this.resetAt = resetAt; }
}

async function api(method, path, { query, body, retry = true } = {}) {
  if (config.dryRun) throw new Error('DRY_RUN: refusing to call api.x.com');
  const token = await getAccessToken();
  const url = new URL(API + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (res.status === 401 && retry) { auth.accessToken = null; return api(method, path, { query, body, retry: false }); }
  if (res.status === 429) {
    const reset = Number(res.headers.get('x-rate-limit-reset'));
    throw new RateLimitError(reset ? reset * 1000 : Date.now() + 15 * 60_000);
  }
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch {}
  if (!res.ok) { const e = new Error(`X API ${method} ${path} HTTP ${res.status}: ${text.slice(0, 300)}`); e.status = res.status; throw e; }
  return json;
}

export async function getMe() {
  const j = await api('GET', '/users/me');
  auth.authorizedUser = j.data || null;
  return j.data;
}

export async function getMentions(userId, sinceId) {
  return api('GET', `/users/${userId}/mentions`, {
    query: {
      max_results: 20,
      since_id: sinceId || undefined,
      'tweet.fields': 'author_id,created_at,conversation_id,referenced_tweets,entities,note_tweet',
      expansions: 'referenced_tweets.id,author_id',
    },
  });
}

export async function postTweet(text, replyToId) {
  const body = { text };
  if (replyToId) body.reply = { in_reply_to_tweet_id: replyToId };
  const j = await api('POST', '/tweets', { body });
  return j.data;
}
