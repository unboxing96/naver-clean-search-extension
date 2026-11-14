/* 라벨 코퍼스 목록 — 평가(product_eval)·학습(train_v2)·실험이 모두 여기서 읽는다.
 * 새 코퍼스를 학습/기본 평가에 넣을 때는 OPEN에 한 줄 추가하면 된다.
 *
 * 규칙
 *  - 봉인 홀드아웃(corpus_hold3, corpus_hold4)은 절대 여기에 넣지 않는다(읽지도 평가하지도 않음).
 *  - 새로 들어온 코퍼스는 먼저 PENDING_UNEXPOSED에 두고 '미노출 점검'으로 한 번 측정(오류 사례는 보지 않음)
 *    → 결과 보고 후 OPEN으로 옮겨 학습에 편입한다.
 */
'use strict';
const OLD8 = ['corpus', 'corpus_val', 'corpus_final', 'corpus_fresh', 'corpus_fresh2', 'corpus_fresh3', 'corpus_fresh4', 'corpus_fresh5'];
const OPEN = [...OLD8, 'corpus_fresh6', 'corpus_fresh7', 'corpus_fresh8', 'corpus_fresh9', 'corpus_fresh10', 'corpus_fresh11', 'corpus_hold1', 'corpus_hold2'];
// 라벨이 끝났지만 아직 열어 보지 않은(미노출 점검 대기) 코퍼스 — 기본 평가·학습에서 제외
const PENDING_UNEXPOSED = [];
// hold1·hold2는 1회 봉인 평가(2026-11) 뒤 공개 개발 데이터로 전환. 새 봉인 홀드아웃은 hold3·hold4.
const SEALED = ['corpus_hold3', 'corpus_hold4'];
// 봉인 해제 평가(조정자가 최종 1회 실행)만 NCS_ALLOW_SEALED=1로 허용한다. 학습 스크립트(train_v2)는 이 값과 무관하게 거부.
function assertNotSealed(dirs, { training = false } = {}) {
  for (const d of dirs)
    if (SEALED.includes(d) && (training || process.env.NCS_ALLOW_SEALED !== '1'))
      throw new Error(`봉인 홀드아웃(${d})은 평가/학습 금지`);
  return dirs;
}
module.exports = { OLD8, OPEN, PENDING_UNEXPOSED, SEALED, assertNotSealed };
