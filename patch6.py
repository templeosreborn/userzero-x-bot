p='src/analyze.js'
L=open(p).read().split('\n')
def idx(sub, start=0):
    for i in range(start, len(L)):
        if sub in L[i]: return i
    raise SystemExit('missing ' + sub)
i=idx('Discover data endpoints')+2
print('disc line:', L[i][:160])
L[i] = L[i].replace('(?:\\?[^"\'`]*)?', '')
L.insert(i+1, '  ins.nextFlight = /self\\.__next_f\\.push/.test(html);')
i=idx('ins.apiRefs = [...refs].filter')
L[i] = L[i].replace('!/[<>{}$\\s]/.test(p)', '!/[<>{}\\s]/.test(p)').replace('.slice(0, 30)', ".map((p) => p.split('${')[0].split('?')[0]).slice(0, 30)")
print('apiRefs line:', L[i])

a=idx('const probeList = [...new Set(ins.apiRefs')
b=idx('const responses = [];', a)
probe = ['  const cleaned = [...new Set(ins.apiRefs.map((p) => p.replace(/\\/$/, \'\') || p))].filter((p) => !/\\/(ws|socket\\.io)\\b|^\\/socket/i.test(p) && !/:/.test(p));',
  '  ins.dynamicPrefixes = ins.apiRefs.filter((p) => /\\/$/.test(p) &' + '& p !== \'/api/\' &' + '& p !== \'/api\');',
  '  const probeList = cleaned.sort((a, b) => (/auth|logout|login|nonce|sign/i.test(a) ? 1 : 0) - (/auth|logout|login|nonce|sign/i.test(b) ? 1 : 0)).slice(0, 10);',
  '  const guessed = !probeList.length &' + '& !ins.dynamicPrefixes.length &' + '& (ins.fetchCalls > 0 || ins.spaShell || ins.nextFlight);',
  "  if (guessed) probeList.push('/api/health', '/api/status', '/api/stats');",
  '  ins.guessedProbes = guessed;']
L[a:b] = probe

i=idx('const e = { path: p, status: r.status, json: false, sse: false, keys: 0, failed: false, body: null, leaves: [] };')
L[i] = L[i].replace('leaves: [] };', 'leaves: [], exists: false };')
i=idx('if (r.ok &', i)
L[i] = L[i].replace('e.leaves = leaves(j); } catch {} }', 'e.leaves = leaves(j); e.exists = true; } catch {} }')
i=idx("else if (r.ok && /event-stream/i.test(c)) { e.sse = true; e.keys = 1; }", i)
L[i] = "    else if (/event-stream/i.test(c) && (r.ok || r.status === 0)) { e.sse = true; e.keys = 1; e.exists = true; }\n    else if ([400, 401, 403, 405, 422].includes(r.status) && /json/i.test(c)) e.exists = true; // live JSON API that wants params/auth/POST\n    else if ([401, 405].includes(r.status)) e.exists = true;"
i=idx('if (!r.ok &', i)
L[i] = "    const referenced = ins.apiRefs.some((x) => (x.replace(/\\/$/, '') || x) === p);\n    if (!r.ok && !e.exists && r.status !== 404 && r.status !== 0 && (referenced || r.status >= 500)) e.failed = true;\n    if (r.status === 0 && referenced && /events|stream|sse/i.test(p)) { e.sse = true; e.exists = true; } // stream held open"

i=idx('ins.endpoints = responses.map(')
nd = ['  // Next.js server data: /_next/data/<buildId>/index.json',
  "  if (ins.framework === 'Next.js' && !responses.some((e) => e.json && e.keys > 0)) {",
  '    const bid = html.match(/"buildId"\\s*:\\s*"([^"]+)"/)?.[1] || html.match(/\\/_next\\/static\\/([A-Za-z0-9_-]{8,})\\/_buildManifest/)?.[1];',
  '    if (bid) {',
  "      const r = await get(new URL('/_next/data/' + bid + '/index.json', base).href, { timeoutMs: 6000, accept: 'application/json' });",
  "      const e = { path: '/_next/data/index.json', status: r.status, json: false, sse: false, keys: 0, failed: false, body: null, leaves: [], exists: false };",
  "      if (r.ok && /json/i.test(r.headers.get('content-type') || '')) { try { const j = JSON.parse(r.text); const pp = j.pageProps || j; if (keyCount(pp) > 0) { e.json = true; e.keys = keyCount(pp); e.body = pp; e.leaves = leaves(pp); e.exists = true; } } catch {} }",
  '      responses.push(e);',
  '    }',
  '  }',
  '  ins.endpoints = responses.map((e) => ({ path: e.path, status: e.status, json: e.json, sse: e.sse, keys: e.keys, exists: e.exists }));',
  '  ins.jsonOk = responses.filter((e) => (e.json &' + '& e.keys > 0) || e.sse);',
  '  ins.liveApiRoutes = responses.filter((e) => e.exists &' + '& !(e.json &' + '& e.keys > 0) &' + '& !e.sse).length;']
L[i:i+1] = nd
i=idx('const hay = text.toLowerCase();')
L[i] = "    const hay = (text + ' ' + (ins.nextFlight ? html : '')).toLowerCase();"
i=idx('const docHrefs = ')
L[i] = L[i].replace('(\\/|$|\\.|#)', '(\\/|$|\\.|#|\\?)')
if L[i].endswith(';'): L[i] = L[i][:-1] + ' &'+'& !/nextjs\\.org|react\\.dev/i.test(h);'
open(p,'w').write('\n'.join(L))
print('stage2')