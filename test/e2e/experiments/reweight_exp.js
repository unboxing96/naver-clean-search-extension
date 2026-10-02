/* 신호 재가중 + 문체 신호 LOCO 실험: 5개 코퍼스로 파라미터 탐색 → 남은 1개로 검증 */
'use strict';
const { rows: R0 } = require('./style_exp.js');
const NCS = require('../../lib/env');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const cacheFile = fs.readdirSync(path.join(ROOT, '.cache')).find((f) => f.startsWith('parsed_'));
const cache = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache', cacheFile), 'utf8'));
const corpusRows = {};
for (const d of ['corpus', 'corpus_val', 'corpus_final', 'corpus_fresh', 'corpus_fresh2', 'corpus_fresh3'])
  for (const r of JSON.parse(fs.readFileSync(path.join(ROOT, d, 'corpus.json'), 'utf8'))) corpusRows[d + '/' + r.id] = r;
// 신호 목록 부착
const rows = R0.map((r) => {
  const p = cache[r.dir + '/' + r.id];
  const cr = corpusRows[r.dir + '/' + r.id];
  const sl = NCS.scoreSlop({ text: p.text, imageCount: p.imageCount, title: p.title, query: cr.keyword, imgSrcs: p.imgSrcs, rss: cr.rss });
  const sig = {};
  for (const s of sl.signals) sig[s.id] = (sig[s.id] || 0) + s.pts;
  return { ...r, sig };
});
const L = Math.log1p;
function score(r, P) {
  if (r.len < 200) return 0;
  let s = 0;
  for (const [id, pts] of Object.entries(r.sig)) s += pts * (P.mult[id] != null ? P.mult[id] : 1);
  const f = r.f;
  let ai = P.aw * (29 * L(f.a_suit) + 32 * L(f.a_jeom) + 23 * L(f.a_teuk) + 22 * L(f.a_advice) + 22 * L(f.a_q) + 17 * L(f.a_ttara));
  ai = Math.min(P.acap, Math.max(0, ai - P.aoff));
  s += ai;
  const fam = ['laugh', 'dots', 'multi', 'gugyo', 'emot', 'tilde', 'cute'].filter((n) => f['h_' + n] >= (n === 'dots' || n === 'tilde' || n === 'multi' ? 2 : 1)).length;
  s -= fam >= 3 ? P.h3 : fam === 2 ? P.h2 : fam === 1 ? P.h1 : 0;
  return Math.max(0, Math.min(100, Math.round(s)));
}
function ev(P, rs, T = 70) {
  let ch = 0, c = 0, ph = 0, p = 0, cb = 0, miss = 0;
  for (const r of rs) {
    const s = score(r, P);
    const hide = r.sp || s >= T, badge = !hide && s >= 45;
    if (r.prob) { p++; ph += hide; miss += !hide && !badge; } else { c++; ch += hide; cb += badge; }
  }
  return { ch, c, ph, p, cb, miss };
}
// 목적함수: 클린 숨김 1건당 문제글 숨김 8건 가치(오탐 강하게 억제), 클린 배지 약한 페널티
const W = (process.env.OBJ || '8,0.5,0.3').split(',').map(Number);
const obj = (e) => e.ph - W[0] * e.ch - W[1] * e.cb - W[2] * e.miss;
const GRID = {
  stuff: [0, 0.25, 0.5, 1],
  ftop: [0, 0.5, 1],
  lowx: [0, 0.5, 1],
  fvol: [1, 1.3, 1.6],
  aw: [0, 0.5, 0.75, 1],
  aoff: [5, 15, 25],
  acap: [20, 30],
  hu: [[0, 0, 0], [0, 10, 20], [5, 15, 25]],
};
function* combos() {
  for (const stuff of GRID.stuff) for (const ftop of GRID.ftop) for (const lowx of GRID.lowx) for (const fvol of GRID.fvol)
    for (const aw of GRID.aw) for (const aoff of (aw ? GRID.aoff : [0])) for (const acap of (aw ? GRID.acap : [0])) for (const [h1, h2, h3] of GRID.hu)
      yield { mult: { stuffing: stuff, farm_topics: ftop, low_experience: lowx, farm_volume: fvol }, aw, aoff, acap, h1, h2, h3 };
}
const all = [...combos()];
console.log('조합 수', all.length);
const DIRS = ['corpus', 'corpus_val', 'corpus_final', 'corpus_fresh', 'corpus_fresh2', 'corpus_fresh3'];
let tot = { ch: 0, c: 0, ph: 0, p: 0, cb: 0, miss: 0 };
for (const test of DIRS) {
  const tr = rows.filter((r) => r.dir !== test), te = rows.filter((r) => r.dir === test);
  let best = null, bo = -1e9;
  for (const P of all) { const o = obj(ev(P, tr)); if (o > bo) { bo = o; best = P; } }
  const e = ev(best, te);
  for (const k in tot) tot[k] += e[k];
  console.log(`${test.padEnd(14)} test: 클린숨김 ${e.ch}/${e.c} 클린배지 ${e.cb} 문제숨김 ${e.ph}/${e.p} 미탐 ${e.miss} | best ${JSON.stringify(best)}`);
}
console.log(`LOCO 합계: 클린숨김 ${tot.ch}/${tot.c} 클린배지 ${tot.cb} 문제숨김 ${tot.ph}/${tot.p} (${(tot.ph / tot.p * 100).toFixed(1)}%) 미탐 ${tot.miss}`);
const base = { mult: {}, aw: 0, aoff: 0, acap: 0, h1: 0, h2: 0, h3: 0 };
const eb = ev(base, rows);
console.log(`현행: 클린숨김 ${eb.ch}/${eb.c} 클린배지 ${eb.cb} 문제숨김 ${eb.ph}/${eb.p} (${(eb.ph / eb.p * 100).toFixed(1)}%) 미탐 ${eb.miss}`);
let best = null, bo = -1e9;
for (const P of all) { const o = obj(ev(P, rows)); if (o > bo) { bo = o; best = P; } }
const ea = ev(best, rows);
console.log(`전체 최적: ${JSON.stringify(best)} → 클린숨김 ${ea.ch}/${ea.c} 클린배지 ${ea.cb} 문제숨김 ${ea.ph}/${ea.p} (${(ea.ph / ea.p * 100).toFixed(1)}%) 미탐 ${ea.miss}`);
module.exports = { rows, score, ev };
