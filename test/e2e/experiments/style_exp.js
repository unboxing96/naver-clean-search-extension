/* 문체 신호 실험 — 파싱 캐시 + 현행 scoreSlop 위에 문체 가감점을 얹어 LOCO(코퍼스 제외) 검증 */
'use strict';
const fs = require('fs');
const path = require('path');
const NCS = require('../../lib/env');
const ROOT = path.join(__dirname, '..', '..');
const cacheFile = fs.readdirSync(path.join(ROOT, '.cache')).find((f) => f.startsWith('parsed_'));
const cache = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache', cacheFile), 'utf8'));
const DIRS = ['corpus', 'corpus_val', 'corpus_final', 'corpus_fresh', 'corpus_fresh2', 'corpus_fresh3'];

function loadLabels(dir) {
  const labels = new Map();
  for (let b = 0; b < 10; b++) {
    const p = path.join(ROOT, dir, `labels_${b}.json`);
    if (!fs.existsSync(p)) continue;
    for (const l of JSON.parse(fs.readFileSync(p, 'utf8'))) labels.set(l.id, l);
  }
  const ov = path.join(ROOT, dir, 'labels_overrides.json');
  if (fs.existsSync(ov))
    for (const o of JSON.parse(fs.readFileSync(ov, 'utf8'))) {
      const base = labels.get(o.id) || { id: o.id, slop: false, confidence: 'high' };
      labels.set(o.id, { ...base, ...o });
    }
  return labels;
}

const AI = {
  suit: /수 있(습니다|어요|죠|는데요)/g,
  jeom: /(다는|라는|는|은|한|된) 점(이|을|에서|입니다|이에요|도|은|,)/g,
  teuk: /특히/g,
  advice: /(것이|게|걸) (좋습니다|좋아요|좋겠습니다|중요합니다|중요해요|필요합니다|필요해요|바람직|현명)/g,
  q: /(인가요|을까요|ㄹ까요|나요)\?/g,
  ttara: /따라서|이처럼|이렇듯|이와 같이/g,
};
const HU = {
  laugh: /ㅋㅋ|ㅎㅎ|ㅠㅠ|ㅜㅜ|ㅋ_ㅋ|ㅎ_ㅎ|ㅠ_ㅠ|ㅜ_ㅜ/g,
  dots: /[가-힣]\.{2,}(?!\s?(?:m\.)?[a-z0-9-]+\.(?:naver|com|co|kr|net))/g,
  multi: /!!|!\?|\?!|\?\?/g,
  gugyo: /(더라|했|하|있|좋|먹|갔|왔|됐|였|었|았|겠|같)구(요|욧|용|여)/g,
  emot: /\^\^|\^_\^|;;|ㅠ|ㅜ|:\)|:D|:>/g,
  tilde: /[가-힣!?]~+(?![0-9])/g,
  cute: /(어|아|했|었|았|겠|네|있|없|좋|싶)(용|당|닷|쥬|염)(?=[\s.!~,?)]|$)|해(용|닷|쥬|염)(?=[\s.!~,?)]|$)/g,
};

function styleFeats(body) {
  const k = Math.max(body.length, 1) / 1000;
  const f = {};
  for (const [n, re] of Object.entries(AI)) f['a_' + n] = (body.match(re) || []).length / k;
  for (const [n, re] of Object.entries(HU)) f['h_' + n] = (body.match(re) || []).length;
  f.k = k;
  return f;
}

const rows = [];
for (const dir of DIRS) {
  const labels = loadLabels(dir);
  const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'corpus.json'), 'utf8')).filter((r) => !r.error);
  for (const r of corpus) {
    const l = labels.get(r.id);
    if (!l) continue;
    const p = cache[dir + '/' + r.id];
    const sp = NCS.detectSponsored({ text: p.text, imgSrcs: p.imgSrcs, linkHrefs: p.linkHrefs });
    const sl = NCS.scoreSlop({ text: p.text, imageCount: p.imageCount, title: p.title, query: r.keyword, imgSrcs: p.imgSrcs, rss: r.rss });
    const prob = !!(l.sponsored || l.slop);
    rows.push({ dir, id: r.id, prob, cls: l.sponsored && l.slop ? 'sp+slop' : l.sponsored ? 'sp' : l.slop ? 'slop' : 'clean', conf: l.confidence, sp: sp.sponsored, base: sl.score, damp: sl.signals.some((s) => s.id === 'experience_damp'), f: styleFeats(p.bodyText || p.text), len: p.text.length });
  }
}
module.exports = { rows, AI, HU, styleFeats };

if (require.main === module) {
  const L = Math.log1p;
  // 파라미터화된 가감점
  function adj(r, P) {
    const f = r.f;
    if (r.len < 200) return 0;
    let ai =
      P.w_suit * L(f.a_suit) + P.w_jeom * L(f.a_jeom) + P.w_teuk * L(f.a_teuk) +
      P.w_adv * L(f.a_advice) + P.w_q * L(f.a_q) + P.w_ttara * L(f.a_ttara);
    ai = Math.max(0, ai - P.ai_off);
    ai = Math.min(ai, P.ai_cap);
    // 사람 표지: 종류 수(최소 횟수 충족)
    const fam = ['laugh', 'dots', 'multi', 'gugyo', 'emot', 'tilde', 'cute'].filter((n) => f['h_' + n] >= (P.minc[n] || 1));
    let hu = fam.length >= 3 ? P.h3 : fam.length === 2 ? P.h2 : fam.length === 1 ? P.h1 : 0;
    return Math.round(ai) - hu;
  }
  function evalP(P, rs, T) {
    let ch = 0, c = 0, ph = 0, p = 0, cb = 0, pmiss = 0;
    for (const r of rs) {
      const s = Math.min(100, Math.max(0, r.base + adj(r, P)));
      const hide = r.sp || s >= T;
      const badge = !hide && s >= 45;
      if (r.prob) { p++; ph += hide; pmiss += !hide && !badge; } else { c++; ch += hide; cb += badge; }
    }
    return { ch, c, ph, p, cb, pmiss };
  }
  const base = { w_suit: 29, w_jeom: 32, w_teuk: 23, w_adv: 22, w_q: 22, w_ttara: 17, ai_off: 15, ai_cap: 30, h1: 0, h2: 10, h3: 20, minc: { dots: 2, tilde: 2, multi: 2 } };
  const show = (name, P) => {
    const e = evalP(P, rows, 70);
    const per = DIRS.map((d) => { const x = evalP(P, rows.filter((r) => r.dir === d), 70); return `${d.replace('corpus_', '').replace('corpus', 'c0')}:${x.ch}/${x.c},${x.ph}/${x.p}`; }).join(' ');
    console.log(`${name.padEnd(28)} 클린숨김 ${e.ch}/${e.c} 클린배지 ${e.cb} 문제숨김 ${e.ph}/${e.p} (${(e.ph / e.p * 100).toFixed(1)}%) 미탐 ${e.pmiss} | ${per}`);
  };
  show('baseline(가감 없음)', { ...base, w_suit: 0, w_jeom: 0, w_teuk: 0, w_adv: 0, w_q: 0, w_ttara: 0, h2: 0, h3: 0 });
  show('LR-port off15 cap30', base);
  for (const off of [10, 15, 20, 25]) for (const cap of [20, 30, 40]) show(`off${off} cap${cap}`, { ...base, ai_off: off, ai_cap: cap });
  for (const [h1, h2, h3] of [[0, 10, 20], [5, 15, 25], [0, 15, 30], [10, 20, 30]]) show(`hu ${h1}/${h2}/${h3}`, { ...base, h1, h2, h3 });
}
