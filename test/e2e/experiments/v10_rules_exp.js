/* v10 규칙 후보 오버레이 — src를 바꾸지 않고 판정 결과 위에 후보 규칙을 얹어 코퍼스별 증감을 본다.
 * 표본 내 수치는 '이 사례를 보고 만든 규칙'이므로 낙관적이다. 일반화 판단은 좋은 글 쪽 발화 수
 * (오탐 위험)와 코퍼스별 고른 분포, (가능한 것은) LOCO로 한다.
 * 사용: cd test && node e2e/experiments/v10_rules_exp.js
 */
'use strict';
const { NCS, DIRS, OLD8, NEW2, load, metrics } = require('./v10_lib');
const rows = load();
const ids = (r) => r.sl.signals.map((s) => s.id);
const noExp = (r) => ids(r).includes('no_experience') || ids(r).includes('persona_only');
const damp = (r) => ids(r).includes('experience_damp');

function stateWith(r, o) {
  const s = r.sl.score;
  let sp = r.sp.sponsored, kind = r.sp.kind;
  if (o.extraProvided && o.extraProvided(r)) { sp = true; kind = 'provided'; }
  if (sp && kind !== 'affiliate') return 'hidden';
  if (kind === 'affiliate') {
    const cut = o.affCut ? o.affCut(r) : 45;
    return s >= cut ? 'hidden' : 'badged';
  }
  const sc = s + (o.bonus ? o.bonus(r) : 0);
  if (sc >= 70) return 'hidden';
  if (sc >= 45 || (o.extraBadge && o.extraBadge(r))) return 'badged';
  return 'shown';
}
const M = (rs, o) => metrics(rs, (r) => stateWith(r, o) === 'hidden', (r) => stateWith(r, o) === 'badged');
const pf = (m) => `좋은숨김 ${m.gh}(클린 ${m.ch}) 문제숨김 ${m.ph}/${m.p} 미탐 ${m.miss} 정확도 ${(m.hideAcc * 100).toFixed(1)}%`;
const base = M(rows, {});
function report(name, o) {
  const m = M(rows, o);
  const per = DIRS.map((d) => { const rs = rows.filter((r) => r.dir === d); const a = M(rs, {}), b = M(rs, o); return `${d.replace('corpus_', '').replace('corpus', 'c0')} ${b.ph - a.ph >= 0 ? '+' : ''}${b.ph - a.ph}/${b.gh - a.gh}/${b.miss - a.miss}`; });
  const sub = (ds) => { const rs = rows.filter((r) => ds.includes(r.dir)); const a = M(rs, {}), b = M(rs, o); return `Δ문제숨김 ${b.ph - a.ph} · Δ좋은숨김 ${b.gh - a.gh}(클린 ${b.ch - a.ch}) · Δ미탐 ${b.miss - a.miss} · 정확도 ${(a.hideAcc * 100).toFixed(1)}→${(b.hideAcc * 100).toFixed(1)}%`; };
  console.log(`\n## ${name}\n  전체 ${pf(m)}\n  OLD8: ${sub(OLD8)}\n  fresh6+7: ${sub(NEW2)}\n  코퍼스별 Δ문제숨김/Δ좋은숨김/Δ미탐: ${per.join(' · ')}`);
}
console.log(`# 기준: ${pf(base)}`);

// R1. 제휴형 + 경험 표지 전무(no_experience/persona_only) → 점수와 무관하게 숨김
report('R1 제휴형 ∧ 경험 표지 전무 → 숨김', { affCut: (r) => (noExp(r) ? 0 : 45) });
// R2. 제휴형 + 경험 상쇄(damp) → 컷 70(실후기 구제)
report('R2 제휴형 ∧ 경험 상쇄(damp) → 제휴 컷 70', { affCut: (r) => (damp(r) ? 70 : 45) });
report('R1+R2 경험 기반 제휴 컷(전무 0 / 상쇄 70 / 그 외 45)', { affCut: (r) => (noExp(r) ? 0 : damp(r) ? 70 : 45) });
// R3. 체험단 배너 도메인 추가(모두의블로그), 여행사 파트너 코드, 중개사무소 서명 → provided
const R3 = (r) => (r.post.imgSrcs || []).some((s) => /modublog\.co\.kr\/img\/sponser/i.test(s)) || (r.post.linkHrefs || []).some((h) => /[?&]site_cd=/i.test(h));
report('R3 모두의블로그 배너·여행사 site_cd 링크 → provided', { extraProvided: R3 });
const R3b = (r) => /공인중개사(무소)?\s?[가-힣]{0,10}\s?(대표|입니다)|중개사무소/.test(r.post.text);
report('R3b 공인중개사무소 서명 → provided(전세 키워드 1개에서만 관측 — 일반화 근거 약함)', { extraProvided: R3b });
// R4. 생성 잔재 보강: 프롬프트 자리표시 '[주제 : …]' +25, ⸻와 ** 동시 출현 시 +25
const R4 = (r) => (/\[\s?주제\s?[:：]/.test(r.post.text) ? 25 : 0) + ((r.post.text.match(/⸻/g) || []).length >= 2 && (r.post.text.match(/\*\*/g) || []).length >= 2 ? 25 : 0);
report('R4 생성 잔재 보강(프롬프트 자리표시·⸻+** 동시)', { bonus: R4 });
// R5. 페이지 단위: 같은 키워드 묶음에서 다른 블로거 2명+와 같은 상품 ID 링크 공유 → '캠페인 의심' 배지(숨김 아님)
const { res } = (() => { try { return { res: null }; } catch (e) { return { res: null }; } })();
const prodIds = (r) => { const o = new Set(); for (const h of r.post.linkHrefs || []) { let u; try { u = new URL(h, 'https://blog.naver.com'); } catch (e) { continue; } const m = u.pathname.match(/\/products\/(\d{6,})/); if (m && /naver\.com$|coupang\.com$/.test(u.hostname)) o.add(m[1]); const cp = u.searchParams.get('channelProductNo'); if (cp) o.add(cp); } return o; };
const groups = {};
for (const r of rows) (groups[r.dir + '|' + r.keyword] = groups[r.dir + '|' + r.keyword] || []).push(r);
const shared = new Set();
for (const g of Object.values(groups)) {
  const own = {};
  for (const r of g) for (const p of prodIds(r)) (own[p] = own[p] || new Set()).add(r.blogId);
  for (const r of g) if ([...prodIds(r)].some((p) => own[p].size >= 2)) shared.add(r);
}
report('R5 페이지 단위 상품 링크 공유(블로거 2명+) → 배지만', { extraBadge: (r) => shared.has(r) });
report('R5b 같은 조건 → 숨김(참고: 정밀도 위험)', { bonus: (r) => (shared.has(r) ? 100 : 0) });
report('R1+R2+R3+R4+R5(배지) 결합', { affCut: (r) => (noExp(r) ? 0 : damp(r) ? 70 : 45), extraProvided: R3, bonus: R4, extraBadge: (r) => shared.has(r) });

// ---- fresh6/7 오류를 보고 만든 사전·버그 수정 후보(→ fresh6/7에서는 표본 내, OLD8에서는 오탐 위험 확인용) ----
const W_NO_COMM = ['협찬', '체험단', '서포터즈', '앰버서더', '초대받아', '지원받아 작성', '대가로 작성', '대가성', '제작지원'];
// R6: 강한 근거가 제휴뿐이어도 공지 위치의 약한 대가 문구(협찬·체험단…, '제공받' 제외)가 있으면 provided
const R6 = (r) => r.sp.kind === 'affiliate' && r.sp.positional && !r.sp.negation && r.sp.matches.some((m) => W_NO_COMM.includes(m));
// R7: 구글 지도/드라이브 링크가 '외부 판매 링크 반복'으로 잡히는 버그(COMMON_LINK_HOSTS_RE의 google\.$ 앵커) — 그 근거만으로 제휴가 된 글은 제휴 해제
const onlyGoogle = (r) => r.sp.kind === 'affiliate' && r.sp.matches.every((m) => /goo\.gl|google/.test(m) || W_NO_COMM.includes(m));
// R8: 캠페인·체험단 추적 파라미터 확장(utm_medium=sponsored, utm_source=reviewnote 등), 체험단 배너(포포몬), [제품제공] 괄호 고지, '로부터 … 지원받'
const R8 = (r) => (r.post.linkHrefs || []).some((h) => /[?&]utm_medium=sponsored|[?&]utm_source=(reviewnote|revu|seoulouba|dinnerqueen|mrblog|cloudreview)/i.test(h)) ||
  (r.post.imgSrcs || []).some((h) => /popomon\.com\/bottomImgView|modublog\.co\.kr\/img\/sponser/i.test(h)) ||
  /\[\s?(제품\s?제공|제품\s?협찬|협찬|광고|체험단)\s?\]|로부터[^.!?\n]{0,20}(제공|지원|협찬)\s?받/.test(r.post.spText || r.post.text);
// R9: 매장·업체 직원 화자(셀프 홍보) — 좁은 형태만
const R9 = (r) => /(점장|실장)\s?[가-힣]{1,6}\s?(입니다|인사드립니다)|제가\s?(근무|운영)하는\s?(매장|가게|샵|학원|지점|센터)|(상담|예약)\s?문의\s?[:：]?\s?0\d|문의하러\s?가기/.test(r.post.text);
// R10: 사진 지시 프롬프트 잔재('[사진 29, 30: …]')·'[주제 : …]' → +25
const R10 = (r) => (/\[(사진|이미지)\s?\d+(,\s?\d+)*\s?[:：]|\[\s?주제\s?[:：]/.test(r.post.text) ? 25 : 0);
const prov = (r) => R6(r) || R8(r) || R9(r) || (onlyGoogle(r) && r.sp.positional && !r.sp.negation);
report('R6 제휴 판정 + 공지 위치 약한 대가 문구 → provided', { extraProvided: R6 });
report('R7 구글 지도 링크 오인 수정(+약한 문구 있으면 provided)', { extraProvided: (r) => onlyGoogle(r) && r.sp.positional && !r.sp.negation });
report('R8 추적 파라미터·배너·괄호 고지·\'로부터 지원받\' 사전 확장', { extraProvided: R8 });
report('R9 매장 직원 화자·상담 문의 셀프 홍보(좁은 형태)', { extraProvided: R9 });
report('R10 사진/주제 프롬프트 잔재 +25', { bonus: R10 });
const cafe = (r) => (r.post.linkHrefs || []).some((h) => /cafe\.naver\.com\/[^/]+\/\d+/.test(h));
report('R11 네이버 카페 글 링크 → 배지만(참고)', { extraBadge: cafe });
report('사전 묶음 R3+R6+R7+R8+R9+R10', { extraProvided: (r) => prov(r) || R3(r), bonus: (r) => R4(r) + R10(r) });
report('전체 묶음 + 경험 기반 제휴 컷(25/75/35) + 페이지 배지', { extraProvided: (r) => prov(r) || R3(r), bonus: (r) => R4(r) + R10(r), affCut: (r) => (noExp(r) ? 25 : damp(r) ? 75 : 35), extraBadge: (r) => shared.has(r) });

// LOCO: 제휴 컷 3단(전무/상쇄/그 외)을 7개에서 골라 1개에 적용
console.log('\n# LOCO — 경험 기반 제휴 컷(전무 cN · 상쇄 cD · 그 외 cO)을 7개 코퍼스에서 선택');
const tot = { b: [0, 0, 0], l: [0, 0, 0] };
for (const test of DIRS) {
  const tr = rows.filter((r) => r.dir !== test), te = rows.filter((r) => r.dir === test);
  const bt = M(tr, {});
  let best = null;
  for (const cN of [0, 25, 35, 45]) for (const cD of [45, 55, 65, 75]) for (const cO of [35, 45, 55]) {
    const o = { affCut: (r) => (noExp(r) ? cN : damp(r) ? cD : cO) };
    const m = M(tr, o);
    if (m.ch > bt.ch || m.gh > bt.gh) continue;
    const dist = Math.abs(cN - 45) + Math.abs(cD - 45) + Math.abs(cO - 45);
    if (!best || m.ph > best.m.ph || (m.ph === best.m.ph && (m.gh < best.m.gh || (m.gh === best.m.gh && dist < best.dist)))) best = { cN, cD, cO, m, o, dist };
  }
  const a = M(te, {}), b = M(te, best.o);
  console.log(`  ${test.padEnd(14)} 선택 cN ${best.cN} · cD ${best.cD} · cO ${best.cO}  → 현행 문제숨김 ${a.ph}/좋은숨김 ${a.gh}  vs  선택 ${b.ph}/${b.gh}`);
  tot.b[0] += a.ph; tot.b[1] += a.gh; tot.l[0] += b.ph; tot.l[1] += b.gh;
}
console.log(`  합계: 현행 문제숨김 ${tot.b[0]}·좋은숨김 ${tot.b[1]}  vs  LOCO 선택 ${tot.l[0]}·${tot.l[1]}`);
