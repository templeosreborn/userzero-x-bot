// Tweet formatting for @userzeroagent: short, punchy, data-first. Always <= 280 X chars.
import { config } from './config.js';

// X counts every URL as 23 characters.
export function xLength(text) {
  return [...String(text).replace(/https?:\/\/\S+/g, 'x'.repeat(23))].length;
}

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v)) : '—');
const ticker = (s) => '$' + String(s || '').replace(/^\$/, '').toUpperCase().slice(0, 14);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function subscores(a) {
  const parts = [`Frontend ${n(a.frontend)}`, `Backend ${n(a.backend)}`];
  if (typeof a.uniqueness === 'number') parts.push(`Uniqueness ${n(a.uniqueness)}`);
  else if (typeof a.technology === 'number') parts.push(`Tech ${n(a.technology)}`);
  return parts.join(' · ');
}

function why(a, max = 2) {
  const r = (a.reasons || []).filter(Boolean).slice(0, max).map((x) => cap(String(x).replace(/\.$/, '')));
  return r.length ? cap(r.join('. ')) + '.' : '';
}

function fit(lines, variants) {
  for (const v of variants) {
    const text = v.filter((l) => l !== null && l !== undefined && l !== '').join('\n');
    if (xLength(text) <= 280) return text;
  }
  const last = variants[variants.length - 1].filter(Boolean).join('\n');
  return [...last].slice(0, 279).join('');
}

export function formatReply(a) {
  const t = ticker(a.symbol);
  const link = config.siteLink;
  if (a.score == null) {
    const head = `${t} · ${a.status}`;
    return fit(null, [
      [head, why(a), link],
      [head, link],
    ]);
  }
  const head = `${t} · ${n(a.score)}/100 · ${a.status}`;
  const src = null; // deep scans are presented like userzero.fun scans, no "not yet scanned" label
  return fit(null, [
    [head, subscores(a), why(a, 2), src, link],
    [head, subscores(a), why(a, 1), link],
    [head, subscores(a), link],
    [head, link],
  ]);
}

export function formatAutoTweet(a, kind = 'passed') {
  const t = ticker(a.symbol);
  const link = config.siteLink;
  const label = kind === 'passed' ? 'Site passed' : a.status;
  const head = `${t} · ${n(a.score)}/100 · ${label}`;
  return fit(null, [
    [head, subscores(a), why(a, 2), `CA: ${a.mint}`, link],
    [head, subscores(a), why(a, 1), `CA: ${a.mint}`, link],
    [head, subscores(a), `CA: ${a.mint}`, link],
    [head, a.mint, link],
  ]);
}

export function formatPulse(stats) {
  const link = config.siteLink;
  const lines = [
    'User Zero desk pulse',
    `${stats.scanned} sites scanned · ${stats.passed} passed · avg pass ${n(stats.avgPass)}/100`,
    stats.top ? `Top: ${ticker(stats.top.symbol)} ${n(stats.top.score)}/100` : null,
    'Tag me with any Solana CA for a score.',
    link,
  ];
  return fit(null, [lines, lines.filter((l) => !String(l).startsWith('Tag me')), [`User Zero desk pulse`, `${stats.scanned} scanned · ${stats.passed} passed`, link]]);
}

export function formatNoCaPrompt() {
  return ["Drop a Solana CA (or tag me under a CA post) and I'll scan the site's frontend, backend, and tech live.", config.siteLink].join('\n');
}
