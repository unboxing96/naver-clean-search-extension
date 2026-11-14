/* content.js 렌더링 테스트 — 판정 적용(숨김/배지/표시), 설정 즉시 반영, 숨긴 글 보기,
 * 칩 동작(숨기기·되돌리기·좋은 글), 페이지 요약, 제목 정리, 오프스크린 불가 시 폴백 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { JSDOM } = require('jsdom');

const SRC = path.join(__dirname, '..', '..', 'src');
let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const V = (over) => ({
  t: Date.now(),
  v: 8,
  title: '',
  sp: { sponsored: false, matches: [], negation: false },
  sl: { score: 10, signals: [] },
  ...over,
});
const VERDICTS = {
  'spon/223000000001': V({ title: '협찬 글', sp: { sponsored: true, matches: ['소정의 원고료'], negation: false } }),
  'slop/223000000002': V({ title: 'AI 글', sl: { score: 88, signals: [{ id: 'ai_style', pts: 30 }, { id: 'no_experience', pts: 28 }] } }),
  'mid/223000000003': V({ title: '중간 글', sl: { score: 50, signals: [{ id: 'farm_volume', pts: 25 }] } }),
  'clean/223000000004': V({ title: '좋은 글', sl: { score: 5, signals: [] } }),
};

// 데이터 처리 동의(config.js CONSENT_*) — 기본은 동의한 상태로 시작, noConsent: true면 동의 전
const CONSENT_V = Number(/CONSENT_VERSION = (\d+)/.exec(fs.readFileSync(path.join(SRC, 'config.js'), 'utf8'))[1]);
function makeChrome(backing, bgHandler) {
  if (!backing.noConsent && !('ncs:consent' in backing.local)) backing.local['ncs:consent'] = { v: CONSENT_V, at: 1 };
  backing.listeners = backing.listeners || [];
  backing.msgs = [];
  const notify = (area, changes) => backing.listeners.forEach((fn) => fn(changes, area));
  const c = {
    runtime: {
      id: 'test',
      lastError: undefined,
      sendMessage: (m, cb) => {
        backing.msgs.push(m);
        const r = bgHandler ? bgHandler(m) : null;
        setTimeout(() => cb && cb(r), 5);
      },
      onMessage: { addListener: (fn) => (backing.onMessage = fn) },
    },
    storage: {
      local: {
        get: (k, cb) =>
          setTimeout(() => {
            const out = {};
            for (const key of Array.isArray(k) ? k : [k]) if (key in backing.local) out[key] = backing.local[key];
            cb(out);
          }, 0),
        set: (o, cb) => {
          const changes = {};
          for (const k of Object.keys(o)) changes[k] = { newValue: o[k] };
          Object.assign(backing.local, JSON.parse(JSON.stringify(o)));
          setTimeout(() => {
            cb && cb();
            notify('local', changes);
          }, 0);
        },
        remove: (k, cb) => {
          const changes = {};
          for (const key of Array.isArray(k) ? k : [k]) {
            changes[key] = { oldValue: backing.local[key] };
            delete backing.local[key];
          }
          setTimeout(() => {
            cb && cb();
            notify('local', changes);
          }, 0);
        },
      },
      sync: {
        get: (d, cb) => setTimeout(() => cb({ ...d, ...backing.sync }), 0),
        set: (o, cb) => {
          const changes = {};
          for (const k of Object.keys(o)) changes[k] = { oldValue: backing.sync[k], newValue: o[k] };
          Object.assign(backing.sync, JSON.parse(JSON.stringify(o)));
          setTimeout(() => {
            cb && cb();
            notify('sync', changes);
          }, 0);
        },
      },
      onChanged: { addListener: (fn) => backing.listeners.push(fn) },
    },
  };
  return c;
}

const PAGE = `<!doctype html><html><body><ul>
  <li id="c1"><a href="https://blog.naver.com/spon/223000000001">협찬 글 제목<span class="blind">새 창 열림</span></a></li>
  <li id="c2"><a href="https://blog.naver.com/slop/223000000002">AI 글 제목</a></li>
  <li id="c3"><a href="https://blog.naver.com/mid/223000000003">중간 글 제목</a></li>
  <li id="c4"><a href="https://blog.naver.com/clean/223000000004">좋은 글 제목</a></li>
</ul></body></html>`;

async function newPage(backing, bgHandler) {
  const dom = new JSDOM(PAGE, {
    url: 'https://search.naver.com/search.naver?query=test',
    runScripts: 'outside-only',
  });
  const w = dom.window;
  w.chrome = makeChrome(backing, bgHandler);
  for (const f of ['config.js', 'parse.js', 'scoring.js', 'content.js'])
    w.eval(fs.readFileSync(path.join(SRC, f), 'utf8'));
  await w.__ncs.ready;
  await wait(60);
  return w;
}
const judgeFrom = (map) => (m) =>
  m && m.type === 'NCS_JUDGE'
    ? map[m.blogId + '/' + m.logNo]
      ? { ok: true, verdict: map[m.blogId + '/' + m.logNo] }
      : { ok: false, error: 'x' }
    : null;
const $ = (w, s) => w.document.querySelector(s);
const hidden = (w, id) => $(w, '#' + id).classList.contains('ncs-removed');
const click = (w, el) => el.dispatchEvent(new w.Event('click', { bubbles: true, cancelable: true }));

(async () => {
  // ===== 1. 판정 적용 =====
  const b = { local: {}, sync: {} };
  const w = await newPage(b, judgeFrom(VERDICTS));
  t('협찬 글 숨김', hidden(w, 'c1'));
  t('AI 88점 숨김', hidden(w, 'c2'));
  t('50점은 숨기지 않고 배지', !hidden(w, 'c3') && !!$(w, '#c3 > .ncs-note-badge'));
  t('배지 문구', ($(w, '#c3 .ncs-note-label') || {}).textContent === 'AI·저품질 의심');
  t('클린 글은 그대로', !hidden(w, 'c4') && !$(w, '#c4 > .ncs-note'));
  const items = w.__ncs.items();
  t('숨긴 글 목록 2건', items.length === 2);
  t("제목의 '새 창 열림' 제거", !items.some((i) => /새\s?창/.test(i.title)));
  t('페이지 요약 표시', !!$(w, '.ncs-pill') && !$(w, '.ncs-pill').hidden && /2건 숨김/.test($(w, '.ncs-pill-text').textContent));
  t('판정 요청에 제목 힌트 동봉', b.msgs.some((m) => m.type === 'NCS_JUDGE' && m.titleHint === '협찬 글 제목'));

  // ===== 2. 설정 즉시 반영(새로고침 없음) =====
  w.chrome.storage.sync.set({ filterSponsored: false });
  await wait(30);
  t('협찬 필터 끄면 즉시 다시 보임', !hidden(w, 'c1'));
  t('AI 글은 계속 숨김', hidden(w, 'c2'));
  w.chrome.storage.sync.set({ filterLevel: 'lenient' });
  await wait(30);
  t("필터 강도 '약하게'(배지 55↑)면 50점 배지 사라짐", !$(w, '#c3 > .ncs-note-badge') && !hidden(w, 'c3'));
  w.chrome.storage.sync.set({ filterLevel: 'strict' });
  await wait(30);
  t("'강하게'(숨김 60↑·배지 40↑)에서 50점은 배지", !hidden(w, 'c3') && !!$(w, '#c3 > .ncs-note-badge'));
  w.chrome.storage.sync.set({ filterLevel: 'normal', filterSponsored: true });
  await wait(30);
  t('협찬 필터 다시 켜면 즉시 숨김', hidden(w, 'c1'));
  w.chrome.storage.sync.set({ enabled: false });
  await wait(30);
  t('전체 끄면 모든 카드 원상복구', !hidden(w, 'c1') && !hidden(w, 'c2') && !w.document.querySelector('[data-ncs-ui]:not(.ncs-pill)'));
  w.chrome.storage.sync.set({ enabled: true });
  await wait(80);
  t('다시 켜면 즉시 재적용', hidden(w, 'c1') && hidden(w, 'c2'));

  // ===== 3. 숨긴 글 보기 =====
  click(w, $(w, '.ncs-pill-btn'));
  await wait(20);
  t('보기: 숨김 카드가 흐리게 드러남', !hidden(w, 'c1') && $(w, '#c1').classList.contains('ncs-revealed'));
  // v1.1: 사유 막대의 표지는 분류 이름(분류 색·아이콘), 근거는 쉬운 말 한 줄 + '자세히'
  t('보기: 사유 막대 표시(분류 표지)', ($(w, '#c1 > .ncs-note-hidden .ncs-note-label') || {}).textContent === '협찬·체험단' &&
    $(w, '#c1 > .ncs-note-hidden').classList.contains('ncs-k-sponsored'));
  t('보기: 쉬운 말 근거 한 줄', /원고료.*문구가 있어요/.test(($(w, '#c1 > .ncs-note-hidden .ncs-note-reason') || {}).textContent || ''));
  t('보기: 판정 근거는 자세히 목록 + 툴팁', !!$(w, '#c1 > .ncs-note-hidden .ncs-why .ncs-note-detail') && /원고료/.test($(w, '#c1 > .ncs-note-hidden').title));
  t('보기: 드러난 카드엔 호버 칩 대신 막대 버튼', /괜찮은 글이에요/.test(($(w, '#c1 .ncs-note-btn') || {}).textContent || ''));
  click(w, $(w, '#c1 .ncs-note-btn')); // 괜찮은 글이에요
  await wait(40);
  t("'괜찮은 글이에요' → 피드백 저장", (b.local['ncsfb:spon/223000000001'] || {}).label === 'good');
  t("'괜찮은 글이에요' → 숨김 해제", !$(w, '#c1').classList.contains('ncs-revealed') && !hidden(w, 'c1'));
  click(w, $(w, '.ncs-pill-btn'));
  await wait(20);
  t('다시 숨기기', hidden(w, 'c2') && !hidden(w, 'c1'));

  // ===== 4. 칩으로 숨기기 + 되돌리기 =====
  click(w, $(w, '#c4 .ncs-fb-hide'));
  await wait(40);
  t("'숨기기' 칩 → 즉시 숨김·'hide' 라벨 저장", hidden(w, 'c4') && (b.local['ncsfb:clean/223000000004'] || {}).label === 'hide');
  t('되돌리기 안내', /숨겼어요/.test($(w, '.ncs-pill-text').textContent));
  click(w, $(w, '.ncs-pill-btn'));
  await wait(40);
  t('되돌리기 → 다시 보임·라벨 취소', !hidden(w, 'c4') && !b.local['ncsfb:clean/223000000004']);

  // ===== 5. 다른 탭에서 바꾼 피드백 반영 =====
  w.chrome.storage.local.set({ 'ncsfb:mid/223000000003': { label: 'ad', blogId: 'mid', logNo: '223000000003', at: 1 } });
  await wait(40);
  t("다른 탭의 구버전 '광고(ad)' 표시 → 이 페이지도 숨김", hidden(w, 'c3'));
  t("구버전 'ad' 라벨도 '숨기기' 칩이 눌린 상태", $(w, '#c3 .ncs-fb-hide').classList.contains('ncs-on'));
  click(w, $(w, '#c3 .ncs-fb-hide')); // 구버전 라벨도 숨기기 재클릭으로 취소
  await wait(40);
  t("구버전 라벨 → '숨기기' 재클릭으로 취소", !hidden(w, 'c3') && !b.local['ncsfb:mid/223000000003']);
  w.__ncs.destroy();

  // ===== 6. 요약 끄기 설정 =====
  const b2 = { local: {}, sync: { showPageSummary: false } };
  const w2 = await newPage(b2, judgeFrom(VERDICTS));
  t('요약 끄면 알약 없음', !$(w2, '.ncs-pill') || $(w2, '.ncs-pill').hidden);
  w2.__ncs.destroy();

  // ===== 7. 오프스크린 불가 폴백 — 원문을 받아 페이지에서 판정 후 캐시 요청 =====
  const html = zlib
    .gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'corpus', 'html', fs.readdirSync(path.join(__dirname, '..', 'corpus', 'html')).find((n) => n.startsWith('0-01_lovpamin')))))
    .toString();
  const b3 = { local: {}, sync: {} };
  const w3 = await newPage(b3, (m) =>
    m && m.type === 'NCS_JUDGE' ? { ok: false, needsLocalParse: true, html, rssXml: null, rssStats: null, key: 'ncs:v8:' + m.blogId + ':' + m.logNo } : { ok: true }
  );
  await wait(100);
  t('폴백: 판정 후 캐시 요청 전송', b3.msgs.some((m) => m.type === 'NCS_STORE_VERDICT' && m.verdict && m.verdict.sp));
  t('폴백: 체험단 배너 글 숨김', hidden(w3, 'c1'));
  w3.__ncs.destroy();

  // ===== 8. 리뷰 반영 회귀 =====
  // 8-1 광고 요소가 카드 컨테이너이기도 할 때: 광고 숨김을 켜면 다시 그려도 숨김 유지
  const AD_PAGE = `<!doctype html><html><body><ul>
    <li id="ad1"><span>광고</span><a href="https://blog.naver.com/clean/223000000004">브랜드 콘텐츠 글</a></li>
    <li id="n1"><a class="title_link" href="https://blog.naver.com/mid/223000000003">중간 글 제목</a>
      <a class="dsc_link" href="https://blog.naver.com/mid/223000000003">이것은 훨씬 긴 본문 미리보기 문장입니다 제목보다 깁니다</a></li>
    <li id="n2"><div class="wrap"><div><div><a href="https://blog.naver.com/slop/223000000002">AI 글 제목</a></div></div></div></li>
  </ul></body></html>`;
  async function pageWith(html, backing, handler) {
    const dom = new JSDOM(html, { url: 'https://search.naver.com/search.naver?query=t', runScripts: 'outside-only' });
    const ww = dom.window;
    ww.chrome = makeChrome(backing, handler);
    for (const f of ['config.js', 'parse.js', 'scoring.js', 'content.js']) ww.eval(fs.readFileSync(path.join(SRC, f), 'utf8'));
    await ww.__ncs.ready;
    await wait(60);
    return ww;
  }
  const b8 = { local: {}, sync: { hideAds: false } };
  const w8 = await pageWith(AD_PAGE, b8, judgeFrom(VERDICTS));
  t('광고 숨김 꺼짐: 광고 카드 보임', !hidden(w8, 'ad1'));
  w8.chrome.storage.sync.set({ hideAds: true });
  await wait(40);
  t('광고 숨김 켬: 광고 카드 숨김', hidden(w8, 'ad1'));
  w8.__ncs.setReveal(true);
  w8.__ncs.setReveal(false);
  await wait(20);
  t('다시 그려도 광고 카드 숨김 유지', hidden(w8, 'ad1'));
  // 8-2 제목은 제목 앵커 우선(더 긴 미리보기 앵커가 아니라)
  t('제목 앵커 우선', b8.msgs.some((m) => m.type === 'NCS_JUDGE' && m.logNo === '223000000003' && m.titleHint === '중간 글 제목'));
  w8.__ncs.destroy();

  // 8-3 같은 글의 앵커가 중첩 요소로 잡혀도 칩·배지는 한 벌
  const NEST = `<!doctype html><html><body><div id="card" class="x"><div class="thumb"><div><div><div><div><div>
    <a href="https://blog.naver.com/mid/223000000003"><img></a></div></div></div></div></div></div>
    <a href="https://blog.naver.com/mid/223000000003">중간 글 제목</a></div></body></html>`;
  const w9 = await pageWith(NEST, { local: {}, sync: {} }, judgeFrom(VERDICTS));
  t('중첩 컨테이너 중복 등록 없음(칩 1벌)', w9.document.querySelectorAll('.ncs-fb').length === 1);
  t('배지도 1개', w9.document.querySelectorAll('.ncs-note-badge').length === 1);
  t('카드 전체(바깥 요소)에 부착', !!w9.document.querySelector('#card > .ncs-fb'));
  w9.__ncs.destroy();

  // 8-4 되돌리기 안내 중 닫아도 이후 요약이 다시 나올 수 있음 + 글 하나는 한 번만 집계
  const b10 = { local: {}, sync: {} };
  const w10 = await pageWith(PAGE, b10, judgeFrom(VERDICTS));
  click(w10, $(w10, '#c4 .ncs-fb-hide')); // 토스트 표시
  await wait(30);
  click(w10, $(w10, '.ncs-pill-x')); // 토스트 중 닫기
  w10.chrome.storage.sync.set({ showPageSummary: false });
  await wait(20);
  w10.chrome.storage.sync.set({ showPageSummary: true });
  await wait(30);
  t('토스트 중 닫은 뒤 설정 재적용 시 요약 복귀', !!$(w10, '.ncs-pill') && !$(w10, '.ncs-pill').hidden);
  click(w10, $(w10, '#c2 .ncs-fb-block')); // 슬롭으로 숨긴 글의 블로그를 차단 → 같은 글 재집계 금지
  await wait(1700);
  const deltas = b10.msgs.filter((m) => m.type === 'NCS_STATS_DELTA').map((m) => m.delta);
  const sum = deltas.reduce((a, d) => a + (d.sponsored || 0) + (d.affiliate || 0) + (d.slop || 0) + (d.mine || 0) + (d.blocked || 0), 0);
  t('숨긴 글 누적 집계는 글당 1회(3건)', sum === 3);
  w10.__ncs.destroy();

  // 8-5 전송 실패(null 응답)는 재시도해 결국 판정
  let calls = 0;
  const b11 = { local: {}, sync: {} };
  const w11 = await pageWith(PAGE, b11, (m) => {
    if (!m || m.type !== 'NCS_JUDGE') return null;
    calls += 1;
    return calls <= 4 ? null : judgeFrom(VERDICTS)(m); // 처음 4번은 전송 실패
  });
  await wait(3500);
  t('전송 실패 후 재시도로 판정', hidden(w11, 'c1') && hidden(w11, 'c2'));
  w11.__ncs.destroy();

  // ===== 8-6 제휴 링크(v11 규칙): 제휴 링크만으로는 숨기지 않는다 — AI·저품질 숨김 점수(보통 85) 이상일 때만 숨김.
  //      그 아래는 '제휴 링크' 정보 배지(경고 아님). '항상'이면 모두 숨김, 끄면 그대로 =====
  const AFF = {
    'affok/223000000005': V({ title: '제휴 후기', sp: { sponsored: true, kind: 'affiliate', matches: ['제휴 링크'], negation: false }, sl: { score: 10, signals: [] } }),
    'affmid/223000000006': V({ title: '제휴 중간', sp: { sponsored: true, kind: 'affiliate', matches: ['제휴 링크'], negation: false }, sl: { score: 60, signals: [{ id: 'farm_volume', pts: 30 }] } }),
    'afflow/223000000007': V({ title: '제휴 저품질', sp: { sponsored: true, kind: 'affiliate', matches: ['제휴 링크'], negation: false }, sl: { score: 90, signals: [{ id: 'ai_style', pts: 40 }, { id: 'farm_volume', pts: 30 }] } }),
  };
  const AFF_PAGE = `<!doctype html><html><body><ul>
    <li id="a1"><a href="https://blog.naver.com/affok/223000000005">제휴 후기 제목</a></li>
    <li id="a2"><a href="https://blog.naver.com/affmid/223000000006">제휴 중간 제목</a></li>
    <li id="a3"><a href="https://blog.naver.com/afflow/223000000007">제휴 저품질 제목</a></li>
  </ul></body></html>`;
  const b15 = { local: {}, sync: { filterSponsored: false, filterSlop: false } }; // 제휴 링크만 켠 상태
  const w15 = await pageWith(AFF_PAGE, b15, judgeFrom(AFF));
  t('제휴 링크만 켜도 판정 요청', b15.msgs.some((m) => m.type === 'NCS_JUDGE'));
  const aff = $(w15, '#a1 > .ncs-note-badge');
  t("품질 모드: 괜찮은 제휴 글은 '제휴 링크' 정보 배지", !hidden(w15, 'a1') && !!aff && aff.classList.contains('ncs-k-affiliate') &&
    aff.querySelector('.ncs-note-label').textContent === '제휴 링크');
  t('제휴 배지는 경고 아이콘이 아닌 링크 아이콘·근거 툴팁', !!aff.querySelector('.ncs-ico svg') && /제휴 링크/.test(aff.title));
  const mid = $(w15, '#a2 > .ncs-note-badge');
  t("v11: 60점 제휴 글은 숨기지 않고 '제휴 링크' 배지", !hidden(w15, 'a2') && !!mid && mid.querySelector('.ncs-note-label').textContent === '제휴 링크');
  t('v11: 숨김 점수(85) 이상 제휴 글만 숨김', hidden(w15, 'a3'));
  t('페이지 통계에 제휴 링크 집계(숨김 1·배지 2)', w15.__ncs.tabStats().affiliate === 1 && w15.__ncs.tabStats().badged === 2);
  t('요약 툴팁에 제휴 링크', /제휴 링크 1/.test($(w15, '.ncs-pill').title));
  w15.chrome.storage.sync.set({ affiliateMode: 'hide' });
  await wait(40);
  t("'항상 숨김'이면 괜찮은 제휴 글도 숨김", hidden(w15, 'a1') && hidden(w15, 'a2') && w15.__ncs.tabStats().affiliate === 3);
  w15.chrome.storage.sync.set({ filterAffiliate: false });
  await wait(40);
  t('제휴 링크 끄면 모두 그대로', !hidden(w15, 'a1') && !hidden(w15, 'a2') && !hidden(w15, 'a3') && !$(w15, '#a1 > .ncs-note'));
  await wait(1600);
  t('누적 통계 전송에 affiliate 포함', b15.msgs.some((m) => m.type === 'NCS_STATS_DELTA' && m.delta.affiliate >= 1));
  w15.__ncs.destroy();

  // ===== 9. 데이터 처리 동의 =====
  // 동의 전: 광고·글 모두 그대로, 판정 요청 없음, 안내 알약만 → 동의하면 새로고침 없이 시작 → 철회하면 원상 복구
  const b12 = { local: {}, sync: {}, noConsent: true };
  const w12 = await pageWith(AD_PAGE, b12, judgeFrom(VERDICTS));
  await wait(200);
  t('동의 전: 판정 요청 없음', !b12.msgs.some((m) => m.type === 'NCS_JUDGE'));
  t('동의 전: 광고·글 숨김 없음', !hidden(w12, 'ad1') && !hidden(w12, 'n2') && !w12.document.querySelector('.ncs-note, .ncs-fb'));
  const cp = $(w12, '.ncs-pill');
  t('동의 전: 시작 안내 알약', !!cp && !cp.hidden && /시작/.test(cp.querySelector('.ncs-pill-btn').textContent));
  click(w12, cp.querySelector('.ncs-pill-btn'));
  await wait(20);
  t('시작하기 → 설정(동의) 화면 열기 요청', b12.msgs.some((m) => m.type === 'NCS_OPEN_OPTIONS'));
  w12.chrome.storage.sync.set({ hideAds: true, filterLevel: 'strict' }); // 동의 전 설정 변경도 읽기를 시작하지 않음
  await wait(60);
  t('동의 전: 설정을 바꿔도 대기', !hidden(w12, 'ad1') && !b12.msgs.some((m) => m.type === 'NCS_JUDGE'));
  w12.chrome.storage.local.set({ 'ncs:consent': { v: CONSENT_V, at: Date.now() } });
  await wait(300);
  t('동의하면 새로고침 없이 시작(광고·AI 글 숨김)', hidden(w12, 'ad1') && hidden(w12, 'n2') && w12.__ncs.consent());
  t('동의 후: 안내 알약이 요약으로 바뀜', /숨김/.test($(w12, '.ncs-pill .ncs-pill-text').textContent));
  w12.chrome.storage.local.remove('ncs:consent');
  await wait(60);
  t('동의 철회: 원상 복구', !hidden(w12, 'ad1') && !hidden(w12, 'n2') && !w12.document.querySelector('.ncs-fb'));
  w12.__ncs.destroy();
  const b13 = { local: { 'ncs:consent': { v: 0, at: 1 } }, sync: {}, noConsent: true };
  const w13 = await pageWith(PAGE, b13, judgeFrom(VERDICTS));
  t('이전 버전 동의(v0)는 다시 물음', !w13.__ncs.consent() && !b13.msgs.some((m) => m.type === 'NCS_JUDGE'));
  w13.__ncs.destroy();
  const b14 = { local: {}, sync: { enabled: false }, noConsent: true };
  const w14 = await pageWith(PAGE, b14, judgeFrom(VERDICTS));
  t('꺼져 있으면 안내 알약도 없음', !$(w14, '.ncs-pill') || $(w14, '.ncs-pill').hidden);
  w14.__ncs.destroy();

  // 8-5 네이버 날씨 '주간 예보' 박스 안의 공식 블로그 도움말 링크(link_temperature)를 결과 카드로 잡지 않음
  //     (2026-10 실제 DOM: div.api_subject_bx._weekly_weather_wrap > .weekly_forecast_area._toggle_panel)
  const WEATHER = `<!doctype html><html><body>
    <div id="wx" class="api_subject_bx _weekly_weather_wrap"><h2>주간예보</h2>
      <div class="weekly_forecast_area _toggle_panel"><ul><li>오늘 맑음 13° / 22°</li></ul>
        <a class="link_temperature" href="https://blog.naver.com/naver_weather/222199399966">기온 그래프 안내</a></div></div>
    <ul><li id="n2"><a href="https://blog.naver.com/slop/223000000002">AI 글 제목</a></li></ul></body></html>`;
  const bWx = { local: {}, sync: {} };
  const wWx = await pageWith(WEATHER, bWx, judgeFrom({ ...VERDICTS, 'naver_weather/222199399966': VERDICTS['slop/223000000002'] }));
  t('날씨 주간 예보는 숨기지 않음', !hidden(wWx, 'wx') && !$(wWx, '#wx .ncs-fb'));
  t('날씨 도움말 링크는 판정 요청 안 함', !bWx.msgs.some((m) => m.type === 'NCS_JUDGE' && m.blogId === 'naver_weather'));
  t('같은 페이지 블로그 글은 그대로 판정', hidden(wWx, 'n2'));
  wWx.__ncs.destroy();

  console.log(fail ? `\n${fail}건 실패` : '\n렌더링 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
