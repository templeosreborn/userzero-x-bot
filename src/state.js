import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const FILE = path.join(config.stateDir, 'state.json');

const defaults = () => ({
  refreshToken: null,
  refreshTokenUpdatedAt: null,
  botUserId: null,
  mentionsSinceId: null,
  repliedMentions: [],
  tweetedCoins: {},        // mint -> { at, kind, score }
  autotweetSeeded: false,
  lastAutoTweetAt: null,
  lastPassedScreenAt: null,
  lastPulseAt: null,
  postsToday: { day: null, count: 0 },
});

let state = defaults();

export function loadState() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    state = { ...defaults(), ...JSON.parse(raw) };
  } catch { state = defaults(); }
  return state;
}

export function getState() { return state; }

export function saveState() {
  try {
    fs.mkdirSync(config.stateDir, { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('[state] save failed:', e.message);
  }
}

export function markReplied(id) {
  if (!state.repliedMentions.includes(id)) state.repliedMentions.push(id);
  if (state.repliedMentions.length > 5000) state.repliedMentions = state.repliedMentions.slice(-4000);
  saveState();
}

export function hasReplied(id) { return state.repliedMentions.includes(id); }

export function bumpPostsToday() {
  const day = new Date().toISOString().slice(0, 10);
  if (state.postsToday.day !== day) state.postsToday = { day, count: 0 };
  state.postsToday.count += 1;
  saveState();
}

export function postsToday() {
  const day = new Date().toISOString().slice(0, 10);
  return state.postsToday.day === day ? state.postsToday.count : 0;
}
