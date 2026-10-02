/* 팝업·설정 화면 테스트 — 실제 popup.html/options.html을 가짜 chrome API로 띄워
 * 설정 왕복(화면 → storage → 화면), 4개 분류(제휴 링크 포함) 표시, 이 페이지 요약, 피드백 라벨 집계를 검증 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = fs.readFileSync(path.join(ROOT, 'src', 'config.js'), 'utf8');
const CONSENT_V = Number(/CONSENT_VERSION = (\d+)/.exec(CONFIG)[1]);
let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeChrome(b) {
  b.listeners = [];
  b.sent = [];
  const notify = (area, changes) => b.listeners.forEach((fn) => fn(changes, area));
  const pick = (store, k) => {
    if (k == null) return { ...store };
    if (typeof k === 'string') return k in store ? { [k]: store[k] } : {};
    if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in store).map((x) => [x, store[x]]));
    return { ...k, ...store }; // 기본값 객체
  };
  const area = (name) => ({
    get: (k, cb) => setTimeout(() => cb(JSON.parse(JSON.stringify(pick(b[name], k)))), 0),
    set: (o, cb) => {
      const changes = {};
      for (const k of Object.keys(o)) changes[k] = { oldValue: b[name][k], newValue: o[k] };
      Object.assign(b[name], JSON.parse(JSON.stringify(o)));
      setTimeout(() => {
        cb && cb();
        notify(name, changes);
      }, 0);
    },
    remove: (k, cb) => {
      for (const key of Array.isArray(k) ? k : [k]) delete b[name][key];
      setTimeout(() => cb && cb(), 0);
    },
    getBytesInUse: (_k, cb) => cb(1024),
  });
  return {
    runtime: {
      id: 'test',
      lastError: undefined,
      getManifest: () => ({ version: '1.0.0', update_url: 'https://clients2.google.com/service/update2/crx' }),
      sendMessage: (m, cb) => setTimeout(() => cb && cb({ ok: true }), 0),
      openOptionsPage: () => (b.openedOptions = true),
    },
    storage: { sync: area('sync'), local: area('local'), onChanged: { addListener: (fn) => b.listeners.push(fn) } },
    tabs: {
      query: (_q, cb) => setTimeout(() => cb([{ id: 7, url: b.tabUrl }]), 0),
      get: (_id, cb) => setTimeout(() => cb({ id: 7, url: b.tabUrl }), 0),
      sendMessage: (_id, m, cb) => {
        b.sent.push(m);
        setTimeout(() => cb && cb(b.tabResp ? b.tabResp(m) : undefined), 0);
      },
      reload: () => (b.reloaded = true),
    },
  };
}

async function open(file, b) {
  const html = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/<script[^>]*src=[^>]*><\/script>/g, '');
  const dom = new JSDOM(html, { url: 'chrome-extension://test/' + file, runScripts: 'outside-only' });
  const w = dom.window;
  w.chrome = makeChrome(b);
  w.confirm = () => true;
  w.close = () => {};
  w.eval(CONFIG);
  w.eval(fs.readFileSync(path.join(ROOT, file.replace('.html', '.js')), 'utf8'));
  await wait(40);
  return w;
}
const click = (w, el) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
function toggle(w, id) {
  const el = w.document.getElementById(id);
  el.checked = !el.checked;
  el.dispatchEvent(new w.Event('change', { bubbles: true }));
}
const on = (w, sel) => {
  const el = w.document.querySelector(sel);
  return !!el && el.classList.contains('on') && el.getAttribute('aria-checked') === 'true';
};

(async () => {
  const consent = { 'ncs:consent': { v: CONSENT_V, at: 1 } };

  // ===== 팝업: 설정 왕복 =====
  const STATS = { ads: 2, sponsored: 1, affiliate: 3, slop: 4, mine: 1, blocked: 0, badged: 2, checked: 20 };
  const ITEMS = [
    { id: 1, key: 'a/1', kind: 'affiliate', title: '제휴 글', blogId: 'a', logNo: '1', msg: '제휴 링크 글', detail: '판매 수수료 고지' },
    { id: 2, key: 'b/2', kind: 'mine', title: '내가 숨긴 글', blogId: 'b', logNo: '2', msg: '내가 숨긴 글', detail: '', fb: 'hide' },
  ];
  const b1 = {
    sync: {},
    local: { ...consent, 'ncs:stats': { ads: 5, sponsored: 3, affiliate: 2, slop: 10 } },
    tabUrl: 'https://search.naver.com/search.naver?query=x',
    tabResp: (m) => (m.type === 'NCS_GET_TAB_STATS' ? { ok: true, enabled: true, reveal: false, stats: STATS, pending: 0, items: ITEMS } : { ok: true }),
  };
  const p = await open('popup.html', b1);
  const $ = (id) => p.document.getElementById(id);
  t('팝업: 기본값 반영(4개 분류 모두 켜짐)', ['hideAds', 'filterSponsored', 'filterAffiliate', 'filterSlop'].every((k) => $(k).checked));
  t("팝업: 제휴 링크 기준 기본 '저품질만'", on(p, '#affiliateMode [data-mode="quality"]') && !$('affiliateOpt').hidden);
  t("팝업: 필터 강도 기본 '보통'", on(p, '#level [data-level="normal"]'));
  t('팝업: 이 페이지 합계(광고 포함 11건)', p.document.querySelector('#tab .num').textContent === '11');
  const kinds = [...p.document.querySelectorAll('#tab .kind')].map((k) => k.textContent);
  t('팝업: 분류별 건수(광고·협찬·제휴·AI·저품질)', kinds.join('|') === '2광고|1협찬|3제휴|4AI·저품질');
  t('팝업: 직접 숨김·표시만 한 글', /직접 숨김 1/.test($('tab').textContent) && /표시만 한 글 2/.test($('tab').textContent));
  t('팝업: 숨긴 글 목록 — 제휴 링크 칩', !$('itemsBox').hidden && p.document.querySelector('#items .chip.affiliate').textContent === '제휴 링크');
  t("팝업: 내가 숨긴 글엔 '숨김 취소'", [...p.document.querySelectorAll('#items .mini')].some((x) => x.textContent === '숨김 취소'));
  t('팝업: 누적 합계(광고·제휴 포함)', /20건/.test($('total').textContent));

  toggle(p, 'filterAffiliate');
  await wait(20);
  t('팝업: 제휴 링크 끄기 → 저장', b1.sync.filterAffiliate === false);
  t('팝업: 제휴 링크 끄면 기준 선택 숨김', $('affiliateOpt').hidden);
  toggle(p, 'filterAffiliate');
  click(p, p.document.querySelector('#affiliateMode [data-mode="hide"]'));
  await wait(20);
  t("팝업: 제휴 링크 '항상' → 저장", b1.sync.filterAffiliate === true && b1.sync.affiliateMode === 'hide');
  click(p, p.document.querySelector('#level [data-level="strict"]'));
  await wait(20);
  t("팝업: 강도 '강하게' → 저장", b1.sync.filterLevel === 'strict' && on(p, '#level [data-level="strict"]'));
  toggle(p, 'filterSlop');
  await wait(20);
  t("팝업: AI·저품질 끄고 제휴 '항상'이면 강도 비활성", b1.sync.filterSlop === false && $('levelBox').classList.contains('dim'));
  click(p, p.document.querySelector('#tab .btn'));
  await wait(20);
  t("팝업: '숨긴 글 보기' → 페이지에 요청", b1.sent.some((m) => m.type === 'NCS_REVEAL' && m.on === true));
  // 다른 곳(설정 화면)에서 바꾼 설정도 반영
  p.chrome.storage.sync.set({ affiliateMode: 'quality' });
  await wait(20);
  t('팝업: 외부 변경 반영', on(p, '#affiliateMode [data-mode="quality"]'));

  // ===== 팝업: 검색 탭이 아닐 때 / 동의 전 =====
  const b2 = { sync: {}, local: { ...consent }, tabUrl: 'https://www.google.com/' };
  const p2 = await open('popup.html', b2);
  t('팝업: 검색 탭이 아니면 안내 + 네이버 검색 링크', /네이버 검색에서 동작해요/.test(p2.document.getElementById('tab').textContent) &&
    !!p2.document.querySelector('#tab a.btn[href^="https://search.naver.com"]'));
  const b3 = { sync: {}, local: {}, tabUrl: 'https://search.naver.com/search.naver?query=x' };
  const p3 = await open('popup.html', b3);
  t('팝업: 동의 전 — 고지만 보이고 필터 숨김', !p3.document.getElementById('consentBox').hidden && p3.document.getElementById('filterBox').hidden);
  click(p3, p3.document.getElementById('consentAgree'));
  await wait(30);
  t('팝업: 동의하고 시작 → 동의 저장', b3.local['ncs:consent'] && b3.local['ncs:consent'].v === CONSENT_V);

  // ===== 설정 화면: 설정 왕복 =====
  const b4 = {
    sync: { affiliateMode: 'hide', sponsoredAction: 'hide', blockBlogs: ['spam1', 'spam2'] },
    local: {
      ...consent,
      'ncs:stats': { ads: 4, sponsored: 3, affiliate: 2, slop: 1, mine: 1, blocked: 1, badged: 5 },
      'ncsfb:a/1': { label: 'ai' },
      'ncsfb:b/2': { label: 'ad' },
      'ncsfb:c/3': { label: 'hide' },
      'ncsfb:d/4': { label: 'good' },
    },
  };
  const o = await open('options.html', b4);
  const q = (id) => o.document.getElementById(id);
  t("설정: 저장된 제휴 '항상' 반영", on(o, '#affiliateMode [data-v="hide"]') && /모두 숨겨요/.test(q('affiliateHint').textContent));
  t('설정: 4개 분류 카드', ['cat-ads', 'cat-spon', 'cat-aff', 'cat-slop'].every((id) => !!q(id)));
  t('설정: 누적 통계 합계·제휴 링크 칸', /12/.test(q('stats').querySelector('.big').textContent) &&
    [...q('stats').querySelectorAll('.kind')].some((k) => k.textContent === '2제휴 링크'));
  t("설정: 구버전 'ai'·'ad' 라벨은 숨기기로 집계", q('fbinfo').textContent === '숨기기 3건 · 괜찮은 글 1건');
  t('설정: 블로그 목록 요약', /차단 2개/.test(q('listsSummary').textContent));
  t('설정: 스토어 설치본은 개발용 동기화 숨김', q('devbox').hidden);
  click(o, o.document.querySelector('#affiliateMode [data-v="quality"]'));
  await wait(20);
  t("설정: 제휴 '저품질일 때만' → 저장", b4.sync.affiliateMode === 'quality' && on(o, '#affiliateMode [data-v="quality"]'));
  click(o, o.document.querySelector('#sponsoredAction [data-v="badge"]'));
  await wait(20);
  t("설정: 협찬 '표시만' → 저장", b4.sync.sponsoredAction === 'badge');
  toggle(o, 'filterAffiliate');
  await wait(20);
  t('설정: 제휴 링크 끄기 → 저장·카드 흐림', b4.sync.filterAffiliate === false && q('cat-aff').classList.contains('off'));
  click(o, o.document.querySelector('#levels [data-level="custom"]'));
  await wait(20);
  t('설정: 직접 설정 → 현재 프리셋 값으로 시작', b4.sync.filterLevel === 'custom' && b4.sync.slopCollapseThreshold === 70 && q('customBox').classList.contains('show'));
  q('blockBlogs').value = 'https://blog.naver.com/newspam/223000000001\nspam1';
  q('blockBlogs').dispatchEvent(new o.Event('change'));
  await wait(20);
  t('설정: 블로그 주소 붙여넣기 → 아이디만 저장', JSON.stringify(b4.sync.blockBlogs) === '["newspam","spam1"]');
  toggle(o, 'enabled');
  await wait(20);
  t('설정: 전체 끄기 → 저장·설정 흐림', b4.sync.enabled === false && q('main').classList.contains('off-all') && q('masterState').textContent === '꺼짐');

  const b5 = { sync: {}, local: {} };
  const o2 = await open('options.html', b5);
  t('설정: 동의 전 — 고지 카드 표시', !o2.document.getElementById('consent').hidden && o2.document.getElementById('welcome').hidden);
  click(o2, o2.document.getElementById('consentAgree'));
  await wait(30);
  t('설정: 동의 → 저장 후 사용법 안내', b5.local['ncs:consent'] && !o2.document.getElementById('welcome').hidden);

  console.log(fail ? `\n${fail}건 실패` : '\n팝업·설정 화면 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
