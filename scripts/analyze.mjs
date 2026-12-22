process.env.DRY_RUN = 'true';
const { analyzeCA } = await import('../src/analyze.js');
const { formatReply } = await import('../src/format.js');
for (const ca of process.argv.slice(2)) {
  const t0 = Date.now();
  const r = await analyzeCA(ca);
  const i = r.inspection || {};
  console.log(JSON.stringify({ ca, source: r.source, symbol: r.symbol, site: r.site, F: r.frontend, B: r.backend, T: r.technology, U: r.uniqueness, score: r.score, status: r.status, reasons: r.reasons, ms: Date.now() - t0,
    ev: r.inspection ? { title: i.title, fw: i.framework, words: i.words, controls: i.controls, handlers: i.handlers, routes: i.internalRoutes, routeChanged: i.routeChanged, viewport: i.viewportOk, broken: i.scriptsBroken + i.stylesBroken, apiRefs: i.apiRefs, ext: i.externalDataHosts, endpoints: i.endpoints, liveChanged: i.liveChanged, valuesOnPage: i.valuesOnPage, realtime: i.realtime, wallet: i.walletTech, docs: i.docsReadable, gh: i.githubReadable, err: i.error } : undefined }));
  if (r.checks) for (const g of Object.keys(r.checks)) console.log('   ', g, r.checks[g].map((c) => `${c.ok ? '+' : '-'}${c.earned}/${c.pts} ${c.label}`).join(' | '));
  const rep = formatReply(r);
  console.log('--- reply ---\n' + rep + '\n');
}
