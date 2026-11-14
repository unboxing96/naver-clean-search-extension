/* v10 오류 분류 — 현행 기본 설정(70/45, 제휴 quality)의 오류를 근본 원인별로 묶는다.
 * 오류 = (1) 클린 숨김 (2) 괜찮은 제휴 글 숨김 (3) 문제글 무표시 (4) 문제글 배지만.
 * 1차 분류는 판정 결과·신호·라벨 노트로 규칙 기반, 아래 MANUAL에서 사례를 직접 읽고 덮어쓴 것.
 * 사용: cd test && node e2e/experiments/v10_taxonomy.js [--list]
 */
'use strict';
const { load, NEW2 } = require('./v10_lib');
const rows = load();
const LIST = process.argv.includes('--list');
const key = (r) => `${r.dir.replace('corpus_', '')}/${r.id.slice(0, 4)}`;

const CAT = {
  H1: ['괜찮은 제휴 실후기인데 판매 카피·AI 문체 점수가 제휴 컷(45) 초과', 'b'],
  H2: ['캠페인 추적 링크(정책상 provided=무조건 숨김) vs 라벨 affiliate', 'c'],
  H3: ['경계 사례: 무경험 고밀도 정보·큐레이션 / 카피 비중 큰 실후기(라벨 medium·low)', 'c'],
  P1: ['고지 없는 브랜드 캠페인·위장 원고 — 내용도 저품질(글 단위 근거 없음)', 'd'],
  P1b: ['고지 없는 업체 원고·셀프 홍보 — 실경험 있어 slop 아님(여행사·학원·매장, 글 단위 근거 없음)', 'd'],
  P2: ['제휴 판정됐지만 점수 < 45 → \'제휴 링크\' 배지만', 'a'],
  P3: ['협찬 경로 누락: 본문/링크에 객관 근거가 있는데 사전·규칙이 못 잡음(셀프 홍보 화자·체험단 배너·추적 파라미터·괄호 고지 등)', 'a'],
  P4: ['링크 미리보기(다른 글)의 고지·라벨 유형 불일치', 'c'],
  P5: ['생성 잔재가 있는데 규칙이 못 잡음/가중 부족', 'a'],
  P6: ['내용 오류(할루시네이션·오변환·기계 리라이팅)로만 판별 가능', 'd'],
  P7: ['남의 사진·룩북 모음 큐레이션(퍼온 이미지가 네이버 CDN에 재업로드)', 'b'],
  P8: ['무경험 정보·SEO 글, 점수 45~69(배지 — 접기 근처)', 'b'],
  P9: ['무경험 정보·SEO 글, 점수 < 45, 사람 말투·경험 상쇄로 감점', 'b'],
  P10: ['무경험 정보·SEO 글, 점수 < 45, 발화 신호 자체가 약함', 'b'],
};
// 사례를 직접 읽고 정한 분류(규칙 분류를 덮어씀)
const MANUAL = {
  'fresh4/6-10': 'H3', // 제휴 s=98, 노트: 판매 카피 비중 커 품질 후기로 부족
  'fresh3/5-07': 'H3', 'fresh4/3-01': 'H3', 'fresh5/0-09': 'H3',
  'fresh3/2-06': 'H2', 'fresh4/6-12': 'H2',
  'fresh2/1-01': 'P4', 'corpus/7-10': 'P4', 'fresh3/2-12': 'P4',
  'fresh5/6-11': 'P3', 'fresh5/6-01': 'P3', 'val/4-11': 'P3', 'fresh4/1-07': 'P3', 'fresh5/3-10': 'P3',
  'fresh2/0-12': 'P5', 'fresh/0-01': 'P5', 'fresh/4-12': 'P5', 'fresh3/4-09': 'P5',
  'final/2-09': 'P6', 'fresh/2-12': 'P6', 'val/5-11': 'P6', 'fresh2/1-12': 'P6',
  'fresh4/2-03': 'P7', 'fresh4/2-10': 'P7', 'fresh4/2-07': 'P7', 'fresh4/2-06': 'P7', 'fresh3/1-10': 'P7', 'fresh2/0-01': 'P7', 'fresh4/2-02': 'P7',
  'fresh5/5-01': 'P1', 'corpus/6-07': 'P1',
  // fresh6/7 (사례를 읽고 분류)
  'fresh6/6-02': 'H3', 'fresh7/7-12': 'H3', 'fresh7/7-09': 'H3',
  'fresh6/2-04': 'P3', 'fresh6/5-07': 'P3', 'fresh6/4-08': 'P3', 'fresh7/4-05': 'P3', 'fresh7/0-12': 'P3', 'fresh7/0-06': 'P3',
  'fresh7/7-05': 'P3', 'fresh7/4-04': 'P3', 'fresh6/4-04': 'P3', 'fresh6/3-06': 'P3', 'fresh7/3-09': 'P3', 'fresh7/6-08': 'P3', 'fresh7/5-06': 'P3',
  'fresh7/3-03': 'P5',
  'fresh/0-11': 'P8', 'fresh2/1-08': 'P8', // 노트의 '광고 카피체'는 문체 묘사일 뿐 캠페인 근거 아님
};
const CAMPAIGN_RE = /캠페인|위장|바이럴|브랜드 (원고|카피|마케팅)|홍보 원고|광고 카피|광고문|제품명을 숨긴|제품명 없이|페르소나형 광고|원고 의심|대행사|업체 정보 상세|브랜드 스토리텔링|브랜드 슬로건|브랜드 고유 마케팅/;
function classify(r) {
  const k = key(r);
  if (MANUAL[k]) return MANUAL[k];
  if (r.cls === 'aff') return 'H1';
  if (r.cls === 'clean') return 'H3';
  if (r.sp.kind === 'affiliate') return 'P2';
  if (['campaign', 'self_promo'].includes(r.label.sponsored_type)) return r.label.slop ? 'P1' : 'P1b';
  if (CAMPAIGN_RE.test(r.label.notes || '')) return r.label.slop ? 'P1' : 'P1b';
  const s = r.sl.score;
  if (s >= 45) return 'P8';
  const hv = r.sl.signals.find((x) => x.id === 'human_voice');
  const damp = r.sl.signals.some((x) => x.id === 'experience_damp');
  if (hv || damp) return 'P9';
  return 'P10';
}
const err = rows.filter((r) => (r.good && r.outcome === 'hidden') || (r.prob && r.outcome !== 'hidden'));
const by = {};
for (const r of err) {
  const c = classify(r);
  const kind = r.cls === 'clean' ? 'clean_hidden' : r.cls === 'aff' ? 'aff_hidden' : r.outcome === 'shown' ? 'prob_shown' : 'prob_badged';
  const b = (by[c] = by[c] || { n: 0, clean_hidden: 0, aff_hidden: 0, prob_shown: 0, prob_badged: 0, low: 0, fresh45: 0, new2: 0, new2shown: 0, ex: [] });
  b.n++; b[kind]++; if (r.label.confidence !== 'high') b.low++; if (/fresh[45]/.test(r.dir)) b.fresh45++; if (NEW2.includes(r.dir)) { b.new2++; if (kind === 'prob_shown') b.new2shown++; }
  b.ex.push(`${k(r)}`);
}
function k(r) { return `${key(r)}(${r.cls},${r.sl.score}${r.sp.sponsored ? ',' + r.sp.kind : ''},${r.label.confidence[0]})`; }
console.log(`# 오류 ${err.length}건 분류 (클린숨김 ${err.filter((r) => r.cls === 'clean').length} · 제휴숨김 ${err.filter((r) => r.cls === 'aff').length} · 문제 무표시 ${err.filter((r) => r.prob && r.outcome === 'shown').length} · 문제 배지만 ${err.filter((r) => r.prob && r.outcome === 'badged').length})`);
console.log('| 코드 | 원인 | 처방 | 합(10개) | OLD8 | fresh6·7 | 클린숨김 | 제휴숨김 | 무표시 | 배지만 | 라벨 medium/low | fresh4·5 | fresh6·7 무표시 |');
for (const c of Object.keys(CAT)) {
  const b = by[c]; if (!b) continue;
  console.log(`| ${c} | ${CAT[c][0]} | ${CAT[c][1]} | ${b.n} | ${b.n - b.new2} | ${b.new2} | ${b.clean_hidden} | ${b.aff_hidden} | ${b.prob_shown} | ${b.prob_badged} | ${b.low} | ${b.fresh45} | ${b.new2shown} |`);
}
for (const c of Object.keys(CAT)) if (by[c]) console.log(`  ${c}: ${LIST ? by[c].ex.join(' ') : by[c].ex.slice(0, 4).join(' ')}`);
module.exports = { classify, err };
