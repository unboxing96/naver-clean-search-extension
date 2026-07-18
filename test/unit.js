/* 판정 로직 단위/회귀 테스트 — node test/unit.js */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const NCS = require('./lib/env');

let pass = 0, fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ok', name);
  } catch (e) {
    fail++;
    console.log('  FAIL', name, '—', e.message);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert');
}

function corpusHtml(idPrefix) {
  const dir = path.join(__dirname, 'corpus', 'html');
  const f = fs.readdirSync(dir).find((n) => n.startsWith(idPrefix));
  assert(f, '픽스처 없음: ' + idPrefix);
  return zlib.gunzipSync(fs.readFileSync(path.join(dir, f))).toString();
}

// 유효한 경험 표지가 없는 800자 이상의 판정 가능 본문을 만든다
const FILLER = '이 제품의 특징과 장점을 살펴보면 다음과 같습니다. 여러 기준을 비교해 정리했습니다. '.repeat(15);

console.log('# extractPost');

t('쇼핑커넥트 수수료 고지 배너(컨테이너 밖)를 텍스트에 포함한다', () => {
  const html = corpusHtml('2-04_hongdahlia');
  const post = NCS.extractPost(html);
  assert(post.text.includes('수수료를 받습니다'), '배너 문구 누락');
});

t('본문 이미지 src 목록(imgSrcs)을 반환한다', () => {
  const html = corpusHtml('0-01_lovpamin');
  const post = NCS.extractPost(html);
  assert(Array.isArray(post.imgSrcs), 'imgSrcs 없음');
  assert(post.imgSrcs.some((s) => /revu\.net/i.test(s)), 'revu 배너 src 누락');
});

t('본문 링크 href 목록(linkHrefs)을 반환한다', () => {
  const html = corpusHtml('3-01_qkqn007');
  const post = NCS.extractPost(html);
  assert(Array.isArray(post.linkHrefs), 'linkHrefs 없음');
  assert(post.linkHrefs.some((s) => /link\.coupang\.com|coupa\.ng/i.test(s)), '쿠팡 링크 누락');
});

console.log('# detectSponsored — 신규 신호');

t('체험단 플랫폼 배너 이미지 → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '맛있게 잘 먹었습니다. 또 오고 싶네요. 다녀왔어요.',
    imgSrcs: ['https://www.revu.net/campaign/img.php?p=abc'],
  });
  assert(sp.sponsored, '미판정');
});

t('공정위 배너 경로(gongjeong) → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '급여 후기입니다.',
    imgSrcs: ['https://reviewnote.cloud/gongjeong/v1/image.webp?applyId=1'],
  });
  assert(sp.sponsored, '미판정');
});

t('쿠팡 파트너스 링크 → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '가성비 좋아요.',
    linkHrefs: ['https://link.coupang.com/a/xyz'],
  });
  assert(sp.sponsored, '미판정');
});

t('범용 단축링크 반복 + 구매 유도 문구 → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '최저가 할인 혜택받기! 아래 구매 링크를 눌러주세요. 지금이 기회입니다.',
    linkHrefs: ['https://naver.me/a1', 'https://naver.me/b2', 'https://naver.me/c3'],
  });
  assert(sp.sponsored, '미판정');
});

t('지도 공유 한 건은 협찬 아님(오탐 가드)', () => {
  const sp = NCS.detectSponsored({
    text: '위치는 아래 지도로 남겨요. 정말 맛있게 먹고 왔습니다.',
    linkHrefs: ['https://naver.me/mapshare'],
  });
  assert(!sp.sponsored, '오탐');
});

t('앱 공유 추적 링크(onelink) 단독은 협찬 아님(오탐 가드)', () => {
  const sp = NCS.detectSponsored({
    text: '내돈내산으로 직접 머물렀던 곳이에요. 최저가로 예약했어요.',
    linkHrefs: ['https://yeogi.onelink.me/abc', 'https://yeogi.onelink.me/abc'],
  });
  assert(!sp.sponsored, '오탐');
});

t('기관명+입니다 자기소개(병원) → 협찬', () => {
  const sp = NCS.detectSponsored({ text: '청담 우리들병원입니다. ' + FILLER });
  assert(sp.sponsored, '미판정');
});

t('직함+이름 자기소개(세무사) → 협찬', () => {
  const sp = NCS.detectSponsored({ text: '종합소득세 신고대행 전문 세무사 공셈입니다. ' + FILLER });
  assert(sp.sponsored, '미판정');
});

t('동일 외부 도메인 3회 반복 + 구매 유도 → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '구매는 아래 링크에서 가능하다. 최저가 확인. ' + FILLER,
    linkHrefs: ['https://moregen.kr/a', 'https://moregen.kr/b', 'https://moregen.kr/c'],
  });
  assert(sp.sponsored, '미판정');
});

t('공식 홈페이지 반복이라도 구매 유도 없으면 협찬 아님(오탐 가드)', () => {
  const sp = NCS.detectSponsored({
    text: '자세한 정보는 공식 홈페이지 참고. 즐겁게 다녀왔어요.',
    linkHrefs: ['https://somebrand.kr/a', 'https://somebrand.kr/b', 'https://somebrand.kr/c'],
  });
  assert(!sp.sponsored, '오탐');
});

t('단축링크 4회 + 화살표 유도 문구 → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '가성비 좋은 숙소 예약하기 👇 아래에서 확인하세요.',
    linkHrefs: [
      'https://m.site.naver.com/a',
      'https://m.site.naver.com/b',
      'https://m.site.naver.com/c',
      'https://m.site.naver.com/d',
    ],
  });
  assert(sp.sponsored, '미판정');
});

t('업체 셀프홍보 인사말(치과) → 협찬', () => {
  const sp = NCS.detectSponsored({ text: '안녕하세요, 세이프플란트치과입니다. ' + FILLER });
  assert(sp.sponsored, '미판정');
});

t('기업 공식 블로그 인사말 → 협찬', () => {
  const sp = NCS.detectSponsored({ text: '안녕하세요,삼성생명 공식 블로그입니다. ' + FILLER });
  assert(sp.sponsored, '미판정');
});

t('문자열 인자 하위호환', () => {
  const sp = NCS.detectSponsored('소정의 원고료를 지급받아 작성했습니다.');
  assert(sp.sponsored, '기존 경로 회귀');
});

t('내돈내산 후기는 협찬 아님(기존 동작 유지)', () => {
  const sp = NCS.detectSponsored('내돈내산 후기입니다. 협찬 아니에요. 정말 맛있었습니다.');
  assert(!sp.sponsored, '오탐');
});

console.log('# scoreSlop — 신규 신호');

t('마크다운 잔재(**) → md_residue 신호', () => {
  const sl = NCS.scoreSlop({ text: FILLER + ' **BMW 드라이빙 존**은 예약 필수. **핵심 포인트**를 정리하면.', imageCount: 5 });
  assert(sl.signals.some((s) => s.id === 'md_residue' && s.pts > 0), '신호 없음');
});

t('GPT 템플릿 구조 마커 2종 이상 → llm_structure 신호', () => {
  const sl = NCS.scoreSlop({ text: FILLER + ' 이 글의 핵심 요약입니다. 자주 묻는 질문 Q1. 언제 받나요?', imageCount: 5 });
  assert(sl.signals.some((s) => s.id === 'llm_structure' && s.pts > 0), '신호 없음');
});

t('출처 캡션 반복 → copied_media 신호', () => {
  const sl = NCS.scoreSlop({ text: FILLER + ' 출처: 티스토리 블로그 사진입니다. 출처: Getty Images. 출처: 인스타그램.', imageCount: 5 });
  assert(sl.signals.some((s) => s.id === 'copied_media' && s.pts > 0), '신호 없음');
});

t('구조 마커 1종만으로는 llm_structure 미발화(오탐 가드)', () => {
  const sl = NCS.scoreSlop({ text: FILLER + ' 방문 전 체크리스트 하나만 남겨요.', imageCount: 5 });
  assert(!sl.signals.some((s) => s.id === 'llm_structure'), '오탐');
});

t('klook 제휴 링크 → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '입장권 예약 방법입니다.',
    linkHrefs: ['https://affiliate.klook.com/redirect?aid=1'],
  });
  assert(sp.sponsored, '미판정');
});

console.log('# scoreSlop — 이미지 짜깁기 클래스 신호');

t('OTA 링크 + 유도 문구 → 협찬(예약 퍼널)', () => {
  const sp = NCS.detectSponsored({
    text: '최저가 예약 바로가기 클릭! ' + FILLER,
    linkHrefs: ['https://www.agoda.com/ko-kr/hotel'],
  });
  assert(sp.sponsored, '미판정');
});

t('OTA 링크 3회 반복 → 협찬(유도 문구 없어도)', () => {
  const sp = NCS.detectSponsored({
    text: FILLER,
    linkHrefs: [
      'https://www.trip.com/h/1',
      'https://www.trip.com/h/2',
      'https://www.trip.com/h/3',
    ],
  });
  assert(sp.sponsored, '미판정');
});

t('OTA 링크 1회 + 유도 문구 없음은 협찬 아님(진성 공유 가드)', () => {
  const sp = NCS.detectSponsored({
    text: '숙소는 여기서 예약했어요. 정말 잘 묵었습니다. 다녀왔어요.',
    linkHrefs: ['https://www.agoda.com/ko-kr/hotel'],
  });
  assert(!sp.sponsored, '오탐');
});

t('반말 서술+합니다체 다수 공존 → translated_mix 신호', () => {
  const plain = '숙소 위치는 완벽했다. 방은 넓었다. 조식이 훌륭했다. 다시 오고 싶다. 가격도 쌌다. 뷰가 좋았다. 직원이 친절했다. ';
  const formal = '위치가 좋습니다. 청결합니다. 추천합니다. 편리합니다. 만족했습니다. 가깝습니다. 저렴합니다. 친절했습니다. 완벽합니다. 좋았습니다. ';
  const sl = NCS.scoreSlop({ text: (plain + formal).repeat(2), imageCount: 10 });
  assert(sl.signals.some((s) => s.id === 'translated_mix' && s.pts > 0), '신호 없음');
});

t('사진 클릭 유도 문구 → photo_click 신호', () => {
  const sl = NCS.scoreSlop({ text: FILLER + ' 사진 클릭하고 호텔 상세 정보 확인해주세요.', imageCount: 5 });
  assert(sl.signals.some((s) => s.id === 'photo_click' && s.pts > 0), '신호 없음');
});

t('광고 카피 청유문 남발 → ad_copy 신호', () => {
  const sl = NCS.scoreSlop({
    text: FILLER + ' 여행을 떠나보세요. 매력을 느껴보세요. 특가를 만나보세요. 지금 즐겨보세요.',
    imageCount: 10,
  });
  assert(sl.signals.some((s) => s.id === 'ad_copy' && s.pts > 0), '신호 없음');
});

t('한 문체로 쓴 진성 글은 translated_mix 미발화(오탐 가드)', () => {
  const sl = NCS.scoreSlop({
    text: '지난 주말에 다녀왔어요 ㅎㅎ 웨이팅 30분 했는데 먹어봤더니 맛있었어요!! 남편이랑 재방문 의사 있어요. '.repeat(10),
    imageCount: 10,
  });
  assert(!sl.signals.some((s) => s.id === 'translated_mix'), '오탐');
});

console.log('# 기존 동작 회귀 가드');

t('경험 많은 실후기는 저점 유지', () => {
  const sl = NCS.scoreSlop({
    text: '지난 주말에 남편이랑 다녀왔어요 ㅎㅎ 웨이팅 30분 하고 먹어봤는데 진짜 맛있었습니다 ㅠㅠ 재방문 의사 있어요!! 주문했던 메뉴는 카이센동. '.repeat(8),
    imageCount: 20,
  });
  assert(sl.score < 45, '실후기 점수 과다: ' + sl.score);
});

t('본문 200자 미만은 판정 보류', () => {
  const sl = NCS.scoreSlop({ text: '짧은 글', imageCount: 0 });
  assert(sl.score === 0 && sl.signals[0].id === 'too_short', '보류 규칙 회귀');
});

// ---- 사용자 신고 실사례 회귀 (원본 HTML 픽스처 기반) ----
// corpus_report/: '미야히라 호텔' 슬롭 신고 / corpus_report2/: 슬롭 4 + 진성 오탐 5
function judgeFixture(dir, idPrefix) {
  const d = path.join(__dirname, dir, 'html');
  if (!fs.existsSync(d)) return null;
  const f = fs.readdirSync(d).find((n) => n.startsWith(idPrefix));
  if (!f) return null;
  const html = zlib.gunzipSync(fs.readFileSync(path.join(d, f))).toString();
  const p = NCS.extractPost(html);
  const sp = NCS.detectSponsored({ text: p.text, imgSrcs: p.imgSrcs, linkHrefs: p.linkHrefs });
  const sl = NCS.scoreSlop({ text: p.text, imageCount: p.imageCount, title: p.title, imgSrcs: p.imgSrcs });
  return { sp, sl };
}
const FIXTURES_OK = fs.existsSync(path.join(__dirname, 'corpus_report2', 'html'));
if (FIXTURES_OK) {
  console.log('# 사용자 신고 회귀 — 진성 글은 접히면 안 됨');
  for (const id of [
    'hosem_224198939083',
    'hosem_224023391992',
    'hosem_224134580959',
    'hosem_224075488596',
    'kireina34_223413174556',
  ]) {
    t(`진성: ${id} — 협찬 아님 & 접기점수 미만`, () => {
      const r = judgeFixture('corpus_report2', id);
      assert(r, '픽스처 없음');
      assert(!r.sp.sponsored, '협찬 오판: ' + r.sp.matches.join(','));
      assert(r.sl.score < 70, '접기 점수 도달: ' + r.sl.score);
    });
  }
  console.log('# 사용자 신고 회귀 — 확정 슬롭/광고는 잡혀야 함');
  for (const [dir, id] of [
    ['corpus_report', 'suite_seeker'],
    ['corpus_report', 'mongquges'],
    ['corpus_report', 'annatomo'],
    ['corpus_report', '448686'],
    ['corpus_report2', 'owoonplatform'],
    ['corpus_report2', 'lojjah519'],
  ]) {
    t(`광고 퍼널: ${id} — 협찬 판정`, () => {
      const r = judgeFixture(dir, id);
      assert(r, '픽스처 없음');
      assert(r.sp.sponsored, '미판정');
    });
  }
  t('번역 짜깁기: kjeijf34 — 표시 이상(접힘 또는 배지)', () => {
    const r = judgeFixture('corpus_report', 'kjeijf34');
    assert(r, '픽스처 없음');
    assert(r.sp.sponsored || r.sl.score >= 45, '무표시: ' + r.sl.score);
  });
}

// corpus_report3/: 매장 영수증 리뷰 이벤트 서비스를 받은 내돈내산 후기가
// "리뷰이벤트로 받~" 문구 때문에 협찬 오판된 신고 2건 (2026-07-18)
if (fs.existsSync(path.join(__dirname, 'corpus_report3', 'html'))) {
  console.log('# 사용자 신고 회귀 — 매장 리뷰이벤트 사은품은 협찬 아님');
  for (const id of ['sh_blog96_224338936011', 'oldnewdiff_224343626413']) {
    t(`진성: ${id} — 협찬 아님 & 접기점수 미만`, () => {
      const r = judgeFixture('corpus_report3', id);
      assert(r, '픽스처 없음');
      assert(!r.sp.sponsored, '협찬 오판: ' + r.sp.matches.join(','));
      assert(r.sl.score < 70, '접기 점수 도달: ' + r.sl.score);
    });
  }
}

console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
