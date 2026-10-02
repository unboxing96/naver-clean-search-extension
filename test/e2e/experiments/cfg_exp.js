/* 설정 변형 실험 — NCS 설정 객체를 복제·수정해 scoreSlop을 그대로 돌리고 제품 지표를 비교한다.
 * 사용: node e2e/cfg_exp.js  (변형 목록은 아래 VARIANTS)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const NCS = require('../../lib/env');
const ROOT = path.join(__dirname, '..', '..');
const DIRS = ['corpus', 'corpus_val', 'corpus_final', 'corpus_fresh', 'corpus_fresh2', 'corpus_fresh3'];
const cacheFile = fs.readdirSync(path.join(ROOT, '.cache')).find((f) => f.startsWith('parsed_'));
const cache = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache', cacheFile), 'utf8'));
function loadLabels(dir) {
  const labels = new Map();
  for (let b = 0; b < 10; b++) {
    const p = path.join(ROOT, dir, `labels_${b}.json`);
    if (fs.existsSync(p)) for (const l of JSON.parse(fs.readFileSync(p, 'utf8'))) labels.set(l.id, l);
  }
  const ov = path.join(ROOT, dir, 'labels_overrides.json');
  if (fs.existsSync(ov)) for (const o of JSON.parse(fs.readFileSync(ov, 'utf8'))) labels.set(o.id, { ...(labels.get(o.id) || { slop: false, confidence: 'high' }), ...o });
  return labels;
}
const rows = [];
for (const dir of DIRS) {
  const L = loadLabels(dir);
  for (const r of JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'corpus.json'), 'utf8'))) {
    if (r.error || !L.has(r.id)) continue;
    const l = L.get(r.id), p = cache[dir + '/' + r.id];
    const sp = NCS.detectSponsored({ text: p.text, imgSrcs: p.imgSrcs, linkHrefs: p.linkHrefs });
    rows.push({ dir, id: r.id, r, p, prob: !!(l.sponsored || l.slop), conf: l.confidence, sp: sp.sponsored });
  }
}
function run(cfg, filter) {
  const out = { ch: 0, c: 0, cb: 0, ph: 0, p: 0, pm: 0, hc: 0, hch: 0, hp: 0, hph: 0 };
  const per = {};
  for (const x of rows) {
    if (filter && !filter(x)) continue;
    const sl = NCS.scoreSlop({ text: x.p.text, bodyText: x.p.bodyText, imageCount: x.p.imageCount, title: x.p.title, query: cfg.__noQuery ? '' : x.r.keyword, imgSrcs: x.p.imgSrcs, rss: x.r.rss }, cfg);
    const hide = x.sp || sl.score >= 70, badge = !hide && sl.score >= 45;
    per[x.dir] = per[x.dir] || { ch: 0, c: 0, ph: 0, p: 0 };
    if (x.prob) { out.p++; out.ph += hide; out.pm += !hide && !badge; per[x.dir].p++; per[x.dir].ph += hide; if (x.conf === 'high') { out.hp++; out.hph += hide; } }
    else { out.c++; out.ch += hide; out.cb += badge; per[x.dir].c++; per[x.dir].ch += hide; if (x.conf === 'high') { out.hc++; out.hch += hide; } }
  }
  out.per = Object.entries(per).map(([d, v]) => `${d.replace('corpus_', '').replace('corpus', 'c0')}:${v.ch}/${v.c},${v.ph}/${v.p}`).join(' ');
  return out;
}
function show(name, cfg) {
  const e = run(cfg);
  console.log(`${name.padEnd(34)} 클린숨김 ${e.ch}/${e.c} 배지 ${String(e.cb).padStart(2)} | 문제숨김 ${e.ph}/${e.p} (${(e.ph / e.p * 100).toFixed(1)}%) 미탐 ${String(e.pm).padStart(2)} | high: 클린숨김 ${e.hch}/${e.hc} 문제숨김 ${e.hph}/${e.hp} (${(e.hph / e.hp * 100).toFixed(1)}%) | ${e.per}`);
  return e;
}
const variant = (patch) => { const c = Object.create(NCS); Object.assign(c, patch); return c; };
module.exports = { rows, run, show, variant };
if (require.main === module) {
  show('현재 구현', NCS);
  const AI = NCS.STYLE_AI;
  const narrowJeom = AI.map((f) => (f.label === '‘~라는 점’' ? { ...f, re: /(다는|라는|이라는) 점(이|을|에서|입니다|이에요|도|은|,)/g } : f));
  show('jeom 좁힘(다는/라는)', variant({ STYLE_AI: narrowJeom }));
  show('질문형 넓힘', variant({ STYLE_AI: AI.map((f) => (f.label.startsWith('설의형') ? { ...f, re: /[가-힣](까요|나요|가요)\?/g } : f)) }));
  show('offset 10', variant({ STYLE_AI_OFFSET: 10 }));
  show('offset 15', variant({ STYLE_AI_OFFSET: 15 }));
  show('cap 25', variant({ STYLE_AI_CAP: 25 }));
  show('cap 35', variant({ STYLE_AI_CAP: 35 }));
  show('쿼리 제외(제목만 스터핑)', variant({ __noQuery: true }));
}
