/* v10 hold1/2 진단 — 숨겨진 좋은 글(클린·괜찮은 제휴)과 미탐을 메커니즘별로. 2차 라벨(second/) 대조 포함.
 * 사용: cd test && node e2e/experiments/v10_hold_diag.js [--miss]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { load, ROOT } = require('./v10_lib');
const H = ['corpus_hold1', 'corpus_hold2'];
const rows = load(H);
const second = {};
for (const d of H) for (let b = 0; b < 10; b++) {
  const p = path.join(ROOT, d, 'second', `labels_${b}.json`);
  if (fs.existsSync(p)) for (const l of JSON.parse(fs.readFileSync(p, 'utf8'))) second[d + '/' + l.id] = l;
}
const cls2 = (l) => !l ? '?' : l.sponsored && l.slop ? 'sp+slop' : l.sponsored && l.sponsored_type === 'affiliate' ? 'aff' : l.sponsored ? 'sp' : l.slop ? 'slop' : 'clean';
const f = (r) => {
  const l2 = second[r.dir + '/' + r.id];
  return `[${r.dir.slice(7)}/${r.id.slice(0, 4)}] ${r.cls}/${r.label.sponsored_type}(${r.label.confidence[0]}) 2차=${cls2(l2)}/${l2 ? l2.sponsored_type : ''} s=${r.sl.score}` +
    `${r.sp.sponsored ? ' SP:' + r.sp.kind + ':' + r.sp.matches.join('/') : ''} kw=${r.keyword}\n  S:${r.sl.signals.filter((s) => s.pts || s.id === 'experience_damp').map((s) => s.id + ':' + s.pts).join(' ')}` +
    ` len=${r.post.text.length} img=${r.post.imageCount} ppd=${r.rss ? r.rss.postsPerDay : '-'}\n  N:${String(r.label.notes || '').slice(0, 220)}`;
};
if (process.argv.includes('--miss')) {
  for (const r of rows.filter((r) => r.prob && r.outcome !== 'hidden')) console.log(r.outcome, f(r));
} else {
  for (const r of rows.filter((r) => r.good && r.outcome === 'hidden')) console.log(f(r));
}
