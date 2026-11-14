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

console.log('# v8 — 문체 지문·재가중');

const AI_PARA =
  '실손보험은 가입 시기에 따라 보장 구조가 달라질 수 있습니다. 특히 자기부담률이 다르다는 점이 중요합니다. ' +
  '따라서 기존 계약을 먼저 확인하는 것이 좋습니다. 어떤 기준으로 비교해야 할까요? 갱신 주기도 달라질 수 있습니다. ';
const HUMAN_PARA =
  '어제 친구랑 다녀왔는데 진짜 맛있더라구요ㅋㅋ 웨이팅이 좀 길었어요ㅠ 그래도 또 갈 거예요~ 사장님도 친절하셨구요~~ ' +
  '국물이 진하고 면이 쫄깃했어요.. 다음엔 다른 메뉴도 먹어볼래요.. ';

t('생성문 상투구 밀집 → ai_style 가점', () => {
  const sl = NCS.scoreSlop({ text: AI_PARA.repeat(6), imageCount: 3 });
  const s = sl.signals.find((x) => x.id === 'ai_style');
  assert(s && s.pts >= 20, 'ai_style 부족: ' + JSON.stringify(s));
});

t('사람 구어 표기 2종 이상 → human_voice 감점', () => {
  const sl = NCS.scoreSlop({ text: HUMAN_PARA.repeat(4), imageCount: 12 });
  const s = sl.signals.find((x) => x.id === 'human_voice');
  assert(s && s.pts < 0, 'human_voice 없음');
});

t('구어 표기 1회 우연 출현은 human_voice 미발화', () => {
  const sl = NCS.scoreSlop({ text: FILLER + ' 정말 좋았어요~ ', imageCount: 5 });
  assert(!sl.signals.some((x) => x.id === 'human_voice'), '과민 발화');
});

t("'좋은 점·아쉬운 점'(사람 후기 표현)은 ‘~라는 점’ 신호가 아님", () => {
  const body = '이 집의 좋은 점은 양이 많다는 거예요. 아쉬운 점이 있다면 주차예요. 불편한 점도 없었어요. ';
  const st = NCS.styleProfile(body.repeat(3));
  assert(!st.aiTop.includes('‘~라는 점’'), '오탐: ' + st.aiTop.join(','));
});

t('짧은 글의 1~2회 출현은 과대평가하지 않음(밀도 사전 길이)', () => {
  const body = '특히 좋았던 건 조식이었다. '.padEnd(600, ' ') + '특히 두부가 맛있었다.';
  const st = NCS.styleProfile(body);
  assert(st.aiPts < 20, '짧은 글 과대평가: ' + st.aiPts);
});

t('판정은 검색어와 무관(캐시 일관성) — 제목 기준 키워드 반복', () => {
  const input = { text: ('강남 맛집 우니도 방문 후기입니다. 우니도 사케동이 맛있어요. ' + FILLER).repeat(2), title: '우니도 사케동 후기', imageCount: 8 };
  const a = NCS.scoreSlop({ ...input, query: '강남 맛집' });
  const b = NCS.scoreSlop({ ...input, query: '사케동 추천' });
  assert(a.score === b.score, `검색어에 따라 점수 다름: ${a.score} vs ${b.score}`);
});

t('카테고리 수(farm_topics)는 더 이상 가점하지 않음', () => {
  const sl = NCS.scoreSlop({ text: FILLER, imageCount: 5, rss: { postsPerDay: 1.2, categoryCount: 12 } });
  assert(!sl.signals.some((x) => x.id === 'farm_topics'), 'farm_topics 잔존');
});

t('강남맛집 체험단 배지 이미지 → 협찬', () => {
  const sp = NCS.detectSponsored({
    text: '맛있게 먹고 왔어요. 또 가고 싶네요.',
    imgSrcs: ['https://xn--939au0g4vj8sq.net/_sp/wgs.php?ctf=MTEzMzc3fDIxOTM3NDF8YWRt'],
  });
  assert(sp.sponsored, '미판정');
});

t('extractPost: 링크 카드·지도 텍스트는 bodyText에서 제외', () => {
  const html =
    '<div class="se-main-container"><div class="se-component se-text"><p>직접 다녀온 후기예요.</p></div>' +
    '<div class="se-component se-oglink"><strong class="se-oglink-title">남의 글 제목</strong>' +
    '<p class="se-oglink-summary">요약 문장이 잘립니다...</p><p class="se-oglink-url">blog.naver.com</p></div>' +
    '<div class="se-component se-placesMap"><strong class="se-map-title">가게</strong>' +
    '<div class="checkin_button_wrap"><button>이 블로그의 체크인</button></div></div></div>';
  const p = NCS.extractPost(html);
  assert(p.text.includes('남의 글 제목') && p.text.includes('이 블로그의 체크인'), 'text는 전체 유지');
  assert(!p.bodyText.includes('남의 글 제목') && !p.bodyText.includes('체크인'), 'bodyText 오염');
  assert(p.bodyText.includes('직접 다녀온 후기'), '본문 누락');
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
  const sl = NCS.scoreSlop({ text: p.text, bodyText: p.bodyText, imageCount: p.imageCount, title: p.title, imgSrcs: p.imgSrcs });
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

console.log('# v9 — 협찬 종류(제공 vs 제휴)·제품 동작');
{
  const body = '직접 3개월 써본 후기입니다. '.repeat(20);
  t('쿠팡 파트너스 고지만 있으면 kind=affiliate', () => {
    const r = NCS.detectSponsored(body + ' 이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.');
    assert(r.sponsored && r.kind === 'affiliate', JSON.stringify(r));
  });
  t('쇼핑커넥트 수수료 고지 → affiliate', () => {
    const r = NCS.detectSponsored(body + ' 이 포스팅은 네이버 쇼핑 커넥트 활동의 일환으로, 판매 발생 시 수수료를 제공받습니다.');
    assert(r.kind === 'affiliate', JSON.stringify(r));
  });
  t('제휴 링크 도메인 → affiliate', () => {
    const r = NCS.detectSponsored({ text: body, linkHrefs: ['https://link.coupang.com/a/abc'] });
    assert(r.kind === 'affiliate', JSON.stringify(r));
  });
  t('제품 제공 + 쿠팡 링크 → provided 우선', () => {
    const r = NCS.detectSponsored({ text: '업체로부터 제품을 제공받아 작성한 후기입니다. ' + body, linkHrefs: ['https://link.coupang.com/a/abc'] });
    assert(r.kind === 'provided', JSON.stringify(r));
  });
  t('캠페인 추적 링크(nt_medium=viral_blog) → provided(브랜드 원고)', () => {
    const r = NCS.detectSponsored({ text: body, linkHrefs: ['https://brand.naver.com/x/products/1?nt_source=naver&nt_medium=viral_blog'] });
    assert(r.kind === 'provided', JSON.stringify(r));
  });
  t('해시태그 고지 #제품제공 → provided', () => {
    const r = NCS.detectSponsored(body + ' #제품제공 #베베숲물티슈 #아기물티슈');
    assert(r.sponsored && r.kind === 'provided', JSON.stringify(r));
  });
  t('#제공된 같은 일반 단어는 고지 아님', () => {
    assert(!NCS.detectSponsored(body + ' #제공된정보 #후기').sponsored);
  });
  t('브랜드 활동 기수(크리에디터 11기) → provided', () => {
    assert(NCS.detectSponsored('이번에 베베숲 크리에디터 11기로 활동하게 되면서 ' + body).kind === 'provided');
  });
  t('애드포스트 클릭 부탁은 구매 유도 아님', () => {
    const r = NCS.detectSponsored({
      text: body + ' 유익하셨다면 광고를 한 번 꾹~ 눌러주세요! 저에겐 큰 도움이 됩니다!!',
      linkHrefs: ['https://kor.mizuno.com/a', 'https://kor.mizuno.com/b', 'https://kor.mizuno.com/c'],
    });
    assert(!r.sponsored, JSON.stringify(r.matches));
  });
  const th = { collapse: 70, badge: 45 };
  const aff = { sponsored: true, kind: 'affiliate' };
  t('제휴 + 저품질 신호 적음 → 제휴 링크 표시(숨기지 않음)', () => {
    const d = NCS.decide(aff, { score: 20 }, th);
    assert(d.state === 'badged' && d.kind === 'affiliate', JSON.stringify(d));
  });
  t('v10: 제휴 + 배지 점수(45)만으로는 숨기지 않음 — 접기 점수 이상일 때만 숨김', () => {
    assert(NCS.decide(aff, { score: 45 }, th).state === 'badged');
    assert(NCS.decide(aff, { score: 69 }, th).state === 'badged');
    assert(NCS.decide(aff, { score: 70 }, th).state === 'hidden');
  });
  t('v10: 기본 필터 강도 보통 = 85/45, 이전 기본(70/45) 저장값도 보통으로 이전', () => {
    const D = NCS.DEFAULT_SETTINGS;
    assert(NCS.thresholds(D).level === 'normal' && NCS.thresholds(D).collapse === 85);
    const old = NCS.thresholds({ ...D, filterLevel: '', slopCollapseThreshold: 70, slopBadgeThreshold: 45 });
    assert(old.level === 'normal' && old.collapse === 85, JSON.stringify(old));
    const cust = NCS.thresholds({ ...D, filterLevel: '', slopCollapseThreshold: 65, slopBadgeThreshold: 40 });
    assert(cust.level === 'custom' && cust.collapse === 65);
    assert(NCS.thresholds({ ...D, filterLevel: 'strict' }).collapse === 70);
  });
  t('v10: 부정 "(협찬 아님)" → 약한 문구·제휴 승격 모두 취소', () => {
    const r = NCS.detectSponsored({ text: '남편 동료분께 물려받음 (협찬 아님) ' + FILLER + ' 이 포스팅은 쇼핑커넥트 활동으로 수수료를 받습니다.' });
    assert(r.sponsored && r.kind === 'affiliate', JSON.stringify(r));
    assert(!NCS.detectSponsored({ text: '(협찬 아님) ' + FILLER }).sponsored);
  });
  t('근접 음성: 부정 없는 "협찬" 고지는 그대로', () => {
    assert(NCS.detectSponsored({ text: '업체 협찬으로 작성 ' + FILLER }).sponsored);
  });
  t('v10: 협찬을 해 주는 쪽·문의 받는 문구("협찬해드리는", "협찬 문의 환영")는 고지 아님', () => {
    assert(!NCS.detectSponsored({ text: FILLER + ' 다양한 여행 컨텐츠를 협찬해드리는 TD투어도 운영중입니다.' }).sponsored);
    assert(!NCS.detectSponsored({ text: FILLER + ' 협찬 문의는 메일로 주세요.' }).sponsored);
  });
  t('근접 음성: 글 끝 "협찬받은 제품입니다"는 고지', () => {
    assert(NCS.detectSponsored({ text: FILLER + ' 본 글은 협찬받은 제품입니다.' }).sponsored);
  });
  t('v10: 슬로건 자기소개는 인사말 뒤에서만, 평서문 "…만드는 디테일입니다"는 아님', () => {
    assert(NCS.detectSponsored({ text: FILLER + ' 안녕하세요, 똑똑한 일상을 만드는 헤이홈입니다. ' + FILLER }).sponsored);
    assert(!NCS.detectSponsored({ text: FILLER + ' 이런 게 실제로 옷을 자주 입게 만드는 디테일입니다. ' + FILLER }).sponsored);
  });
  t("v10: '상담받아 보세요'는 '저희' 화자일 때만", () => {
    assert(NCS.detectSponsored({ text: FILLER + ' 저희 한의원에서 상담받아 보세요. ' + FILLER }).sponsored);
    assert(!NCS.detectSponsored({ text: FILLER + ' 접종 전에는 꼭 병원에서 상담받아 보세요! ' + FILLER }).sponsored);
  });
  t("제휴 + affiliateMode 'hide' → 항상 숨김", () => {
    assert(NCS.decide(aff, { score: 0 }, { ...th, affiliateMode: 'hide' }).state === 'hidden');
  });
  t('제휴 필터 끔 → 점수로만 판정', () => {
    assert(NCS.decide(aff, { score: 10 }, { ...th, filterAffiliate: false }).state === 'shown');
    assert(NCS.decide(aff, { score: 80 }, { ...th, filterAffiliate: false }).state === 'hidden');
  });
  t('제공형 협찬은 점수와 무관하게 숨김, kind 없는 옛 판정도 협찬 취급', () => {
    assert(NCS.decide({ sponsored: true, kind: 'provided' }, { score: 0 }, th).state === 'hidden');
    assert(NCS.decide({ sponsored: true }, { score: 0 }, th).kind === 'sponsored');
  });
  t('협찬 필터 끔 → 협찬 글도 점수로만', () => {
    assert(NCS.decide({ sponsored: true, kind: 'provided' }, { score: 0 }, { ...th, filterSponsored: false }).state === 'shown');
  });
  t('목록형 제목 신호', () => {
    const r = NCS.scoreSlop({ text: FILLER, title: '2026 무선이어폰 BEST 4 추천' });
    assert(r.signals.some((s) => s.id === 'listicle_title'), JSON.stringify(r.signals));
  });
}

console.log('\n# v10 협찬 근거 버그 수정·사전 확장 (양성 + 근접 음성)');
{
  const sp = (text, extra) => NCS.detectSponsored({ text: FILLER + text + FILLER, ...(extra || {}) });
  const sp1 = (text, extra) => NCS.detectSponsored({ text, ...(extra || {}) });
  const goo = ['https://maps.app.goo.gl/a', 'https://maps.app.goo.gl/b', 'https://maps.app.goo.gl/c'];
  t('버그: 구글 지도 링크 3회 + 유도문 → 외부 판매 링크로 보지 않음', () => {
    const r = sp(' 예약하러 가기 👇 ', { linkHrefs: goo });
    assert(!r.sponsored, JSON.stringify(r.matches));
  });
  t('근접 음성: 같은 조건의 업체 자사몰 3회는 여전히 판매 링크', () => {
    const r = sp(' 예약하러 가기 👇 ', { linkHrefs: ['https://shop.example.co.kr/a', 'https://shop.example.co.kr/b', 'https://shop.example.co.kr/c'] });
    assert(r.sponsored && r.kind === 'affiliate', JSON.stringify(r));
  });
  t('구글 호스트 제외는 www.google.com·drive.google.com도', () => {
    assert(NCS.COMMON_LINK_HOSTS_RE.test('www.google.com') && NCS.COMMON_LINK_HOSTS_RE.test('drive.google.com') && NCS.COMMON_LINK_HOSTS_RE.test('maps.app.goo.gl'));
    assert(!NCS.COMMON_LINK_HOSTS_RE.test('googleshop.example.com'));
  });
  const coupang = { linkHrefs: ['https://link.coupang.com/a/abc'] };
  t('버그: 제휴 링크 + 공지 위치 "체험단" → provided', () => {
    const r = sp1('오늘은 체험단으로 다녀온 곳입니다. ' + FILLER, coupang);
    assert(r.sponsored && r.kind === 'provided', JSON.stringify(r));
  });
  t('근접 음성: 제휴 링크 + 공지 위치 "수수료를 제공받"만 → affiliate 유지', () => {
    const r = sp1(FILLER + ' 이 포스팅은 쿠팡 파트너스 활동으로 일정액의 수수료를 제공받습니다.', coupang);
    assert(r.sponsored && r.kind === 'affiliate', JSON.stringify(r));
  });
  t('근접 음성: 제휴 링크 + "체험단" + 내돈내산 → affiliate 유지', () => {
    const r = sp1('내돈내산 후기, 체험단 아님. ' + FILLER, coupang);
    assert(r.sponsored && r.kind === 'affiliate', JSON.stringify(r));
  });
  t('괄호 고지 [제품제공] → provided', () => {
    const r = sp(' [제품제공] 매일 밤 호텔로 퇴근하는 방법 ');
    assert(r.sponsored && r.kind === 'provided', JSON.stringify(r));
  });
  t('근접 음성: [제품 소개] 괄호', () => {
    assert(!sp(' [제품 소개] 매일 밤 호텔로 퇴근하는 방법 ').sponsored);
  });
  t("'로부터 … 지원받' → provided", () => {
    const r = sp(' 이 글은 이상한영어로부터 체험 수업을 지원받아 직접 경험한 내용을 솔직하게 적었습니다. ');
    assert(r.sponsored && r.kind === 'provided', JSON.stringify(r));
  });
  t("근접 음성: '로부터 추천받아'·'로부터 지원금을 받아'", () => {
    assert(!sp(' 친구로부터 추천받아 가 본 곳이에요. ').sponsored);
    assert(!sp(' 국가로부터 지원금을 받아 이사했어요. ').sponsored);
  });
  t('매장 직원 화자 "직영점 점장 ○○입니다" → provided', () => {
    const r = sp(' 안녕하세요 이웃님들! 코웨이 직영점 점장 바니아빠입니다. ');
    assert(r.sponsored && r.kind === 'provided', JSON.stringify(r));
  });
  t('근접 음성: "점장님이 친절했어요"', () => {
    assert(!sp(' 점장님이 친절했어요. ').sponsored);
  });
  t('"제가 근무하는 매장" → provided', () => {
    assert(sp(' 오늘은 제가 근무하는 매장에 오신 손님 이야기예요. ').sponsored);
  });
  t('근접 음성: "제가 근무하는 회사 근처"', () => {
    assert(!sp(' 제가 근무하는 회사 근처라 자주 가요. ').sponsored);
  });
  t('상담 창구 유도 "상담 문의: 02-…" / "문의하러 가기" → provided', () => {
    assert(sp(' 상담 문의: 02-6014-8972 주소: 서울 ').sponsored);
    assert(sp(' ▼▼▼ 카톡으로 문의하러 가기 ▼▼▼ ').sponsored);
  });
  t('근접 음성: 맛집 정보 "예약 문의: 02-…", "문의해 봤어요"', () => {
    assert(!sp(' 예약 문의: 02-123-4567 영업시간 11시 ').sponsored);
    assert(!sp(' 전화로 문의해 봤어요. ').sponsored);
  });
  t('체험단 배너 이미지: 포포몬·모두의블로그 → provided', () => {
    assert(sp('', { imgSrcs: ['https://popomon.com/bottomImgView/336694/193353'] }).kind === 'provided');
    assert(sp('', { imgSrcs: ['https://www.modublog.co.kr/img/sponser_img.php?mb_mb=x&p_wr_wr=1'] }).kind === 'provided');
  });
  t('근접 음성: 포포몬 다른 이미지 경로', () => {
    assert(!sp('', { imgSrcs: ['https://popomon.com/event/banner.png'] }).sponsored);
  });
  t('추적 파라미터: utm_medium=sponsored · utm_source=reviewnote · site_cd=숫자 → provided', () => {
    for (const h of ['https://sleeper.co.kr/campaign/promotion.html?utm_source=naver&utm_medium=sponsored&utm_campaign=blog',
      'https://tour.example.kr/p?utm_source=reviewnote&x=1', 'https://japan.onlytour.co.kr/B2B_web/index.asp?site_cd=1070'])
      assert(sp('', { linkHrefs: [h] }).kind === 'provided', h);
  });
  t('근접 음성: utm_medium=social · utm_medium=sponsored_post가 아닌 값 · utm_source=naver · site_cd=main', () => {
    for (const h of ['https://a.kr/?utm_medium=social', 'https://a.kr/?utm_medium=sponsorship', 'https://a.kr/?utm_source=naver', 'https://a.kr/?site_cd=main'])
      assert(!sp('', { linkHrefs: [h] }).sponsored, h);
  });
  t('fresh8~11 편입분: 원장 자기소개·상담자 화자 → provided', () => {
    assert(sp(' 안녕하세요, MY 방배센터 고원장입니다. ').kind === 'provided');
    assert(sp(' 부산기초코딩학원에서 학부모 상담을 하다 보면 이야기가 모입니다. ').kind === 'provided');
  });
  t('근접 음성: "원장님이 친절", "상담을 받아 보니"', () => {
    assert(!sp(' 원장님이 친절하게 설명해 주셨어요. ').sponsored);
    assert(!sp(' 상담을 받아 보니 생각보다 저렴했어요. ').sponsored);
  });
  t('fresh8~11 편입분: 리뷰노트 새 이미지 호스트·스타일씨 푸터 배너·utm_medium=viral_monthly → provided', () => {
    assert(sp('', { imgSrcs: ['https://image.reviewnote.kr/ft/Gqhou2cYQB.webp'] }).kind === 'provided');
    assert(sp('', { imgSrcs: ['https://www.stylec.co.kr/blogFooter/159971/5910476?441'] }).kind === 'provided');
    assert(sp('', { linkHrefs: ['http://a.co.kr/landing.asp?utm_source=naver&utm_medium=viral_monthly&x=1'] }).kind === 'provided');
  });
  t('hold1·2 공개 후: 맘엔토리 체험단 배너 → provided, 다른 경로는 아님', () => {
    assert(sp('', { imgSrcs: ['https://review.mamentory.com/api/img?t=3625d6cbd59b'] }).kind === 'provided');
    assert(!sp('', { imgSrcs: ['https://www.mamentory.com/shop/item.jpg'] }).sponsored);
  });
  t('근접 음성: 스타일씨 다른 경로·utm_medium=blog', () => {
    assert(!sp('', { imgSrcs: ['https://www.stylec.co.kr/item/1.jpg'] }).sponsored);
    assert(!sp('', { linkHrefs: ['https://nomad.kr/p?utm_source=naver&utm_medium=blog'] }).sponsored);
  });
  t('생성 프롬프트 잔재 [사진 N: …]·[주제 : …] → prompt_residue', () => {
    for (const s of ['[사진 29, 30, 31: 밥과 장어를 섞어 한입]', '[주제 : 주택담보대출 금리 비교]'])
      assert(NCS.scoreSlop({ text: FILLER + s }).signals.some((x) => x.id === 'prompt_residue'), s);
  });
  t('근접 음성: [사진 출처: 공식몰]·[주제별 정리]', () => {
    for (const s of ['[사진 출처: 공식몰]', '[주제별 정리]'])
      assert(!NCS.scoreSlop({ text: FILLER + s }).signals.some((x) => x.id === 'prompt_residue'), s);
  });
  t('⸻ + ** 동반 → gpt_separator +25', () => {
    const a = NCS.scoreSlop({ text: FILLER + ' ⸻ **요약** ⸻ **정리** ' }).signals.find((x) => x.id === 'gpt_separator');
    const b = NCS.scoreSlop({ text: FILLER + ' ⸻ 요약 ⸻ 정리 ' }).signals.find((x) => x.id === 'gpt_separator');
    assert(a && a.pts === 43 && b && b.pts === 18, JSON.stringify([a, b]));
  });
}

console.log('\n# v10 블로그 정체성');
{
  const page = (name, nick, intro) =>
    `<html><head><meta property="og:title" content="제목"/><meta property="og:site_name" content="네이버 블로그 | ${name}"/>` +
    `<meta property="naverblog:nickname" content="${nick}"/></head><body><script>var x = JSON.parse("{\\"introduction\\":\\"${intro}\\"}")</script>` +
    `<div class="se-main-container"><p>${FILLER}</p></div></body></html>`;
  t('extractPost가 블로그 이름·닉네임·소개글(유니코드 이스케이프 해제)을 뽑는다', () => {
    const p = NCS.extractPost(page('노원 상계동 경희잘한다한의원', '경희잘한다한의원', '\\\\uD55C\\\\uC758\\\\uC6D0 02-123-4567'));
    assert(p.blog.name === '노원 상계동 경희잘한다한의원' && p.blog.nick === '경희잘한다한의원', JSON.stringify(p.blog));
    assert(p.blog.intro.includes('한의원') && p.blog.intro.includes('02-123-4567'), JSON.stringify(p.blog));
  });
  t('실제 코퍼스 HTML에서도 이름·닉네임 확보', () => {
    const p = NCS.extractPost(corpusHtml('2-04_hongdahlia'));
    assert(p.blog && (p.blog.name || p.blog.nick), JSON.stringify(p.blog));
  });
  const sp = (name, nick) => NCS.detectSponsored({ text: FILLER, blog: { name, nick, intro: '' } });
  t('블로그 이름이 상호+업종(○○한의원·○○학원·○○렌탈·○○부동산) → provided', () => {
    for (const [n, k] of [['노원 상계동 경희잘한다한의원', ''], ['브릭앤멘사영재학원', '고원장'], ['렌탈은 바니렌탈', ''], ['광교 해송부동산', ''], ['', '문현삼성공인중개사'], ['○○ 법률사무소', ''], ['', '광주 굿스마일치과']]) {
      const r = sp(n, k);
      assert(r.sponsored && r.kind === 'provided' && r.matches.some((m) => /업체 운영 블로그/.test(m)), n + k + JSON.stringify(r.matches));
    }
  });
  t('근접 음성: 주제형 이름(띄어 쓴 업종 명사)·정보센터·업종이 단어 일부', () => {
    for (const [n, k] of [['빌리지게이트의 부동산 및 주식 관련', '빌리지게이트'], ['AI 정보센터', ''], ['치과 치료 일기', '이빨요정'], ['학원 끝나고 먹는 간식', ''], ['병원놀이 하는 엄마', ''], ['렌탈하우스 리뷰', '']]) {
      const r = sp(n, k);
      assert(!r.sponsored, n + JSON.stringify(r.matches));
    }
  });
  t('소개글 연락처는 판정·배지에 쓰지 않는다(V2 특징으로만)', () => {
    const blog = { name: '낭만 있는 보험 갤러리', nick: '낭만저장소', intro: '보험설계사 010-1234-5678' };
    assert(!NCS.detectSponsored({ text: FILLER, blog }).sponsored);
    assert(NCS.blogIdentity(blog).phone === true && NCS.blogIdentity(blog).entity === null);
    const j = NCS.judgePost({ text: FILLER, bodyText: FILLER, imageCount: 3, title: 't', imgSrcs: [], linkHrefs: [], blog }, null);
    assert(NCS.decideVerdict(j, { collapse: 70, badge: 45 }).state === NCS.decide(j.sp, j.sl, { collapse: 70, badge: 45 }).state);
    assert(NCS.v2Features({ text: FILLER, blog }, null, {}, { signals: [] }).blog_phone === 1);
  });
}

console.log('\n# v10 페이지 단위 캠페인 신호');
{
  t('campaignTargets: 스마트스토어 main/스토어명 같은 상품 ID로 정규화, 지도·대형몰 제외, oy.run은 단축링크', () => {
    const a = NCS.campaignTargets(['https://smartstore.naver.com/main/products/13742270386']);
    const b = NCS.campaignTargets(['https://smartstore.naver.com/harubareun/products/13742270386?NaPm=x']);
    assert(a.includes('nprod:13742270386') && b.includes('nprod:13742270386') && b.includes('nstore:smartstore.naver.com/harubareun'), JSON.stringify([a, b]));
    assert(NCS.campaignTargets(['https://brandconnect.naver.com/affiliates/1?channelProductNo=5994612941']).includes('nprod:5994612941'));
    assert(NCS.campaignTargets(['https://maps.app.goo.gl/x', 'https://www.agoda.com/h', 'https://blog.naver.com/a/1', 'https://cafe.naver.com/c/1']).length === 0);
    assert(NCS.campaignTargets(['https://oy.run/abc']).includes('short:oy.run/abc'));
    assert(NCS.campaignTargets(['https://www.bobtour.kr/shop_view?idx=79']).includes('host:bobtour.kr'));
  });
  const P = (key, blogId, ct) => ({ key, blogId, ct });
  t('campaignMarks: 다른 블로거 2명이 같은 대상 → 둘 다 표시(others=1)', () => {
    const m = NCS.campaignMarks([P('a', 'x', ['nprod:1']), P('b', 'y', ['nprod:1', 'host:z.kr']), P('c', 'z', ['host:q.kr'])]);
    assert(m.a && m.b && !m.c && m.a.others === 1 && m.b.targets.join() === 'nprod:1', JSON.stringify(m));
  });
  t('근접 음성: 같은 블로거의 글 2개가 같은 대상 → 표시 안 함', () => {
    const m = NCS.campaignMarks([P('a', 'x', ['nprod:1']), P('b', 'x', ['nprod:1'])]);
    assert(!Object.keys(m).length, JSON.stringify(m));
  });
  const v = (sp, score) => ({ sp, sl: { score, signals: [] } });
  const o = { collapse: 70, badge: 45 };
  const mark = { targets: ['nprod:1'], others: 2 };
  t('decideVerdict: 표시 글 + 캠페인 표시 → 배지(campaign), 숨김 글은 그대로 숨김', () => {
    const a = NCS.decideVerdict(v({}, 10), o, mark);
    assert(a.state === 'badged' && a.kind === 'campaign' && a.campaign === mark, JSON.stringify(a));
    const b = NCS.decideVerdict(v({}, 90), o, mark);
    assert(b.state === 'hidden' && b.kind === 'slop' && b.campaign === mark, JSON.stringify(b));
    const c = NCS.decideVerdict(v({}, 50), o, mark);
    assert(c.state === 'badged' && c.kind === 'slop', JSON.stringify(c));
  });
  t('decideVerdict: 캠페인 배지는 절대 숨기지 않음, campaignBadge:false면 무시', () => {
    for (const s of [0, 30, 44]) assert(NCS.decideVerdict(v({}, s), o, mark).state !== 'hidden');
    assert(NCS.decideVerdict(v({}, 10), { ...o, campaignBadge: false }, mark).state === 'shown');
  });
  t('decideVerdict: 표시 없음 → decide와 동일', () => {
    for (const [sp, s] of [[{}, 10], [{}, 50], [{}, 80], [{ sponsored: true, kind: 'affiliate' }, 30], [{ sponsored: true, kind: 'provided' }, 0]])
      assert(NCS.decideVerdict(v(sp, s), o).state === NCS.decide(sp, { score: s }, o).state);
  });
}

console.log('\n# v10 학습형 점수기(V2, 도전자)');
{
  const M = NCS.V2_MODEL;
  t('모델 블록 형식', () => {
    assert(M && M.version && M.features.length === M.weights.length && M.mean.length === M.std.length && M.thresholds.hide > M.thresholds.badge - 1, 'model');
    assert(!M.trainedOn.some((d) => require('./lib/corpora').SEALED.includes(d)), '봉인 홀드아웃으로 학습됨');
  });
  const post = NCS.extractPost(corpusHtml('2-04_hongdahlia'));
  const j = NCS.judgePost(post, null);
  t('judgePost가 v2 점수(0~100)·모델 버전·캠페인 대상을 담는다', () => {
    assert(j.v2 && j.v2.score >= 0 && j.v2.score <= 100 && j.v2.mv === M.version, JSON.stringify(j.v2));
    assert(Array.isArray(j.ct), 'ct');
  });
  t('기본 설정(judgeModel hand)에서는 v2 점수를 쓰지 않는다', () => {
    assert(NCS.DEFAULT_SETTINGS.judgeModel === 'hand');
    const d = NCS.decideVerdict(j, { collapse: 70, badge: 45 });
    assert(d.scorer === 'hand' && d.score === j.sl.score, JSON.stringify(d));
  });
  t("judgeModel 'v2' → v2 점수·모델 임계값, 모델 버전이 다르면 손 점수로 폴백", () => {
    const hi = { sp: {}, sl: { score: 0 }, v2: { score: M.thresholds.hide, mv: M.version } };
    const d = NCS.decideVerdict(hi, { collapse: 70, badge: 45, judgeModel: 'v2' });
    assert(d.scorer === 'v2' && d.state === 'hidden', JSON.stringify(d));
    const old = { ...hi, v2: { score: 99, mv: 'v2-old' } };
    assert(NCS.decideVerdict(old, { collapse: 70, badge: 45, judgeModel: 'v2' }).scorer === 'hand');
  });
  t('decide: affCut 지정 시 제휴 컷은 배지 임계값과 별개', () => {
    const aff = { sponsored: true, kind: 'affiliate' };
    assert(NCS.decide(aff, { score: 50 }, { collapse: 70, badge: 45, affCut: 60 }).state === 'badged');
    assert(NCS.decide(aff, { score: 60 }, { collapse: 70, badge: 45, affCut: 60 }).state === 'hidden');
  });
}

console.log(`\n결과: ${pass} 통과, ${fail} 실패`);
process.exit(fail ? 1 : 0);
