process.env.DRY_RUN = 'true';
const { analyzeCA } = await import('../src/analyze.js');
const { formatReply, formatAutoTweet } = await import('../src/format.js');
const ca = process.argv[2];
const r = await analyzeCA(ca);
console.log(JSON.stringify({ ...r, inspection: r.inspection }, null, 1));
console.log(formatReply(r));
