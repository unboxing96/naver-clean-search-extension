/* v10 정밀도 수정안 — 메커니즘별 수정의 비용(문제글 숨김 손실) vs 이득(좋은 글 숨김 제거), 16개 공개 코퍼스.
 * 사용: cd test && node e2e/experiments/v10_precision_exp.js
 */
'use strict';
const { NCS, load, metrics } = require('./v10_lib');
const { OLD8 } = require('../../lib/corpora');
const rows = load();
const G = { OLD8, 'fresh6–11': ['corpus_fresh6', 'corpus_fresh7', 'corpus_fresh8', 'corpus_fresh9', 'corpus_fresh10', 'corpus_fresh11'], 'hold1+2': ['corpus_hold1', 'corpus_hold2'] };
const clone = (over) => Object.assign(Object.create(NCS), over);
function run(cfg, T) {
  T = { col: 70, aff: 45, ...T };
  return (r) => {
    const sp = NCS.detectSponsored({ text: r.post.spText || r.post.text, imgSrcs: r.post.imgSrcs, linkHrefs: r.post.linkHrefs, blog: r.post.blog }, cfg);
    const s = r.sl.score;
    if (sp.sponsored && sp.kind !== 'affiliate') return 'hidden';
    if (sp.kind === 'affiliate') return s >= T.aff ? 'hidden' : 'badged';
    return s >= T.col ? 'hidden' : s >= 45 ? 'badged' : 'shown';
  };
}
const NEG_ADD = ['협찬 아님', '협찬 아니', '협찬이 아닌', '협찬받지 않', '광고 아님', '광고 아니', '체험단 아님', '체험단 아니'];
const OFFER_RE = /(협찬|협업|체험단)\s?(을\s?|를\s?)?(해\s?드리|해\s?주|문의|제안|환영|요청|연락)/g;
const SELF_SLOGAN_OLD = String(/(만드는|만들어가는|함께하는|생각하는|전달하는|알려드리는)\s?[가-힣A-Za-z]{2,12}\s?입니다/);
const SELF_CONSULT_OLD = String(/상담\s?받아\s?보세요|(약국|의원|한의원)[^\n.!?]{0,15}(방문하셔서|내원)/);
const selfWith = (repl) => NCS.SPONSOR_SELF_RE.map((re) => (repl[String(re)] !== undefined ? repl[String(re)] : re)).filter(Boolean);
const V = {
  '현행': [NCS, {}],
  'F1 부정 문구 추가(협찬 아님 등)': [clone({ SPONSOR_NEGATION: NCS.SPONSOR_NEGATION.concat(NEG_ADD) }), {}],
  'F2 협찬 제안·문의 문구 제외(협찬해드리는·협찬 문의)': [clone({ SPONSOR_WEAK: NCS.SPONSOR_WEAK, _offer: true }), {}],
  'F3 슬로건 자기소개는 인사말 뒤에서만': [clone({ SPONSOR_SELF_RE: selfWith({ [SELF_SLOGAN_OLD]: /안녕하세요[^.!?\n]{0,20}(만드는|만들어가는|함께하는|생각하는|전달하는|알려드리는)\s?[가-힣A-Za-z]{2,12}\s?입니다/ }) }), {}],
  "F4 '상담받아 보세요'는 '저희' 화자일 때만": [clone({ SPONSOR_SELF_RE: selfWith({ [SELF_CONSULT_OLD]: /저희[^\n.!?]{0,20}상담\s?받아\s?보세요|(약국|의원|한의원)[^\n.!?]{0,15}(방문하셔서|내원)/ }) }), {}],
  'F5a 제휴 컷 45→55': [NCS, { aff: 55 }],
  'F5b 제휴 컷 45→70(=접기)': [NCS, { aff: 70 }],
  'F5c 제휴는 점수로 숨기지 않음(배지만)': [NCS, { aff: 101 }],
  'F6a 접기 70→75': [NCS, { col: 75 }],
  'F6b 접기 70→80': [NCS, { col: 80 }],
  'F6c 접기 70→85': [NCS, { col: 85 }],
  'F6d 점수로는 숨기지 않음(배지만)': [NCS, { col: 101, aff: 101 }],
};
// F2: 제안·문의 문구를 지운 텍스트로 판정
const origDetect = NCS.detectSponsored;
function stateFor(name, r) {
  const [cfg, T] = V[name];
  if (cfg._offer) {
    const rr = { ...r, post: { ...r.post, spText: (r.post.spText || r.post.text).replace(OFFER_RE, ' ') } };
    return run(cfg, T)(rr);
  }
  return run(cfg, T)(r);
}
const pf = (m) => `좋은숨김 ${String(m.gh).padStart(2)}/${m.g}(클린 ${String(m.ch).padStart(2)}·제휴 ${String(m.ah).padStart(2)}) 문제숨김 ${String(m.ph).padStart(3)}/${m.p} 정확도 ${(m.hideAcc * 100).toFixed(1)}%`;
const cache = {};
for (const name of Object.keys(V)) cache[name] = new Map(rows.map((r) => [r, stateFor(name, r)]));
const base = cache['현행'];
for (const name of Object.keys(V)) {
  console.log(`\n## ${name}`);
  for (const [g, ds] of Object.entries(G)) {
    const rs = rows.filter((r) => ds.includes(r.dir));
    const m = metrics(rs, (r) => cache[name].get(r) === 'hidden');
    const b = metrics(rs, (r) => base.get(r) === 'hidden');
    console.log(`  ${g.padEnd(10)} ${pf(m)}  (Δ좋은숨김 ${m.gh - b.gh}, Δ문제숨김 ${m.ph - b.ph})`);
  }
}
module.exports = { V, cache, rows, NEG_ADD, OFFER_RE };

// ---- 정책 묶음: 원리상 잘못된 근거 수정(F1~F4) + 숨김 기준 ----
const FIX = clone({
  SPONSOR_NEGATION: NCS.SPONSOR_NEGATION.concat(NEG_ADD),
  SPONSOR_SELF_RE: selfWith({
    [SELF_SLOGAN_OLD]: /안녕하세요[^.!?\n]{0,20}(만드는|만들어가는|함께하는|생각하는|전달하는|알려드리는)\s?[가-힣A-Za-z]{2,12}\s?입니다/,
    [SELF_CONSULT_OLD]: /저희[^\n.!?]{0,20}상담\s?받아\s?보세요|(약국|의원|한의원)[^\n.!?]{0,15}(방문하셔서|내원)/,
  }),
});
function polState(r, T) {
  const rr = { ...r, post: { ...r.post, spText: (r.post.spText || r.post.text).replace(OFFER_RE, ' ') } };
  const sp = NCS.detectSponsored({ text: rr.post.spText, imgSrcs: r.post.imgSrcs, linkHrefs: r.post.linkHrefs, blog: r.post.blog }, FIX);
  const s = r.sl.score;
  if (sp.sponsored && sp.kind !== 'affiliate') return 'hidden';
  if (sp.kind === 'affiliate') return s >= T.aff ? 'hidden' : 'badged';
  return s >= T.col ? 'hidden' : s >= 45 ? 'badged' : 'shown';
}
const POL = {
  'P0 현행(70/제휴45)': null,
  'P1 F1~F4 + 제휴컷 70': { col: 70, aff: 70 },
  'P1b F1~F4만(제휴컷 45 유지)': { col: 70, aff: 45 },
  'P2 P1 + 접기 80': { col: 80, aff: 80 },
  'P3 P1 + 접기 85': { col: 85, aff: 85 },
  'P4 근거 있을 때만 숨김(제공형 협찬), 점수·제휴는 배지': { col: 101, aff: 101 },
};
console.log('\n\n# 정책 묶음 (표시 = 숨김 또는 배지)');
for (const [name, T] of Object.entries(POL)) {
  console.log(`\n## ${name}`);
  for (const [g, ds] of Object.entries(G)) {
    const rs = rows.filter((r) => ds.includes(r.dir));
    const st = (r) => (T ? polState(r, T) : base.get(r));
    const m = metrics(rs, (r) => st(r) === 'hidden', (r) => st(r) === 'badged');
    const c = rs.filter((r) => r.cls === 'clean').length;
    console.log(`  ${g.padEnd(10)} ${pf(m)} · 클린숨김률 ${((m.ch / c) * 100).toFixed(1)}% · 문제 무표시 ${m.miss}/${m.p}`);
  }
}
if (process.argv.includes('--residual')) {
  const T = { col: 85, aff: 85 };
  console.log('\n# P3에서도 숨겨지는 좋은 글');
  for (const r of rows.filter((r) => r.good && polState(r, T) === 'hidden')) {
    const sp = NCS.detectSponsored({ text: (r.post.spText || r.post.text).replace(OFFER_RE, ' '), imgSrcs: r.post.imgSrcs, linkHrefs: r.post.linkHrefs, blog: r.post.blog }, FIX);
    console.log(`  ${r.dir.slice(7)}/${r.id.slice(0, 4)} ${r.cls}(${r.label.confidence[0]}) s=${r.sl.score} ${sp.sponsored ? sp.kind + ':' + sp.matches.join('/') : ''} | ${String(r.label.notes).slice(0, 90)}`);
  }
  for (const col of [90, 95]) {
    for (const [g, ds] of Object.entries(G)) {
      const rs = rows.filter((r) => ds.includes(r.dir));
      const m = metrics(rs, (r) => polState(r, { col, aff: col }) === 'hidden');
      console.log(`  접기 ${col} ${g.padEnd(10)} ${pf(m)}`);
    }
  }
}
