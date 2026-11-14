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
  // 숫자 규칙: 글 N건(협찬+제휴+AI·저품질+직접 숨김) · 광고 M곳 — 광고는 글 수에 넣지 않는다
  t('팝업: 요약 한 줄 "이 페이지: 글 9건 숨김 · 광고 2곳"', $('summary').textContent === '이 페이지: 글 9건 숨김 · 광고 2곳');
  const kinds = [...p.document.querySelectorAll('#tiles .tile')].map((k) => k.textContent);
  t('팝업: 분류 타일 4개(광고·협찬·제휴·AI·저품질)', kinds.join('|') === '2광고|1협찬|3제휴|4AI·저품질');
  t('팝업: 직접 숨김·표시만 단 글', /직접 숨김 1건/.test($('tab').textContent) && /표시만 단 글 2건/.test($('tab').textContent));
  const tileN = (k) => Number(p.document.querySelector(`#tiles [data-k="${k}"] b`).textContent);
  const mineN = Number((/직접 숨김 (\d+)건/.exec($('extras').textContent) || [])[1] || 0);
  const sumN = Number(/글 (\d+)건/.exec($('summary').textContent)[1]);
  t('팝업: 타일(협찬+제휴+AI) + 직접 숨김 = 요약의 글 수', tileN('sponsored') + tileN('affiliate') + tileN('slop') + mineN === sumN);
  t('팝업: 숨긴 글 목록 — 제휴 칩(짧은 이름)', !$('itemsBox').hidden && p.document.querySelector('#items .chip.k-af').textContent === '제휴');
  t("팝업: 내가 숨긴 글엔 '숨김 취소'", [...p.document.querySelectorAll('#items .act')].some((x) => x.textContent === '숨김 취소'));
  t('팝업: 행마다 주 동작은 하나(⋯ 펼치기 전)', [...p.document.querySelectorAll('#items .item')].every((r) => r.querySelectorAll('.act:not(.more)').length === 1));
  t('팝업: 누적 통계는 팝업에 없음(설정 화면 맨 아래)', !/지금까지/.test(p.document.body.textContent));
  t('팝업: 타일은 aria-pressed 토글 버튼', [...p.document.querySelectorAll('#tiles .tile')].every((b) => b.tagName === 'BUTTON' && b.getAttribute('aria-pressed') === 'false'));
  click(p, p.document.querySelector('#tiles [data-k="affiliate"]'));
  await wait(10);
  t('팝업: 제휴 타일 → 목록을 제휴만', p.document.querySelector('#tiles [data-k="affiliate"]').getAttribute('aria-pressed') === 'true' &&
    [...p.document.querySelectorAll('#items .chip')].every((c) => c.textContent === '제휴'));
  click(p, p.document.querySelector('#tiles [data-k="affiliate"]'));
  await wait(10);
  t('팝업: 다시 누르면 전체 목록', p.document.querySelectorAll('#items .item').length === 2);
  click(p, p.document.querySelector('#items .act.more'));
  await wait(10);
  const locBtn = [...p.document.querySelectorAll('#items .acts2 .act')].find((x) => /위치 보기/.test(x.textContent));
  t('팝업: ⋯ → 위치 보기·블로그 차단 펼침', !!locBtn && [...p.document.querySelectorAll('#items .acts2 .act')].some((x) => /블로그 차단/.test(x.textContent)) &&
    p.document.querySelector('#items .act.more').getAttribute('aria-expanded') === 'true');
  click(p, locBtn);
  await wait(10);
  t('팝업: 위치 보기 → 페이지에 요청', b1.sent.some((m) => m.type === 'NCS_LOCATE' && m.key === 'a/1'));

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
  click(p, $('revealBtn'));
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
  const b2b = { sync: {}, local: { ...consent }, tabUrl: 'https://search.naver.com/search.naver?query=x' };
  const p2b = await open('popup.html', b2b);
  t('팝업: 검색 탭인데 응답 없음 → 새로고침 안내', /새로고침이 필요해요/.test(p2b.document.getElementById('stateBox').textContent));
  const b2c = { sync: { enabled: false }, local: { ...consent }, tabUrl: 'https://search.naver.com/search.naver?query=x',
    tabResp: () => ({ ok: true, enabled: false, stats: {}, items: [] }) };
  const p2c = await open('popup.html', b2c);
  click(p2c, p2c.document.querySelector('#stateBox .btn.primary'));
  await wait(20);
  t('팝업: 꺼짐 안내의 켜기 → 저장', /꺼져 있어요/.test(p2c.document.getElementById('stateBox').textContent) && b2c.sync.enabled === true);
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
  t('설정: 누적 통계 — 글 8건 · 광고 4곳, 제휴 칸', q('stats').querySelector('.big').textContent === '누적: 글 8건 숨김 · 광고 4곳' &&
    [...q('stats').querySelectorAll('.kind')].some((k) => k.textContent === '2제휴'));
  const order = ['consent', 'filters-box', 'level-box', 'behavior-box', 'lists-box', 'fb-box', 'adv-box', 'statsCard'].map((id) => q(id));
  t('설정: 순서 동의→필터→강도→검색 화면→블로그→내 표시→고급→누적 통계',
    order.every((n, i) => i === 0 || (order[i - 1].compareDocumentPosition(n) & o.Node.DOCUMENT_POSITION_FOLLOWING)));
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
  // v11 기본(보통) 85/45에서 시작
  t('설정: 직접 설정 → 현재 프리셋(보통 85/45) 값으로 시작', b4.sync.filterLevel === 'custom' && b4.sync.slopCollapseThreshold === 85 && b4.sync.slopBadgeThreshold === 45 && q('customBox').classList.contains('show'));
  q('blockBlogs').value = 'https://blog.naver.com/newspam/223000000001\nspam1';
  q('blockBlogs').dispatchEvent(new o.Event('change'));
  await wait(20);
  t('설정: 블로그 주소 붙여넣기 → 아이디만 저장', JSON.stringify(b4.sync.blockBlogs) === '["newspam","spam1"]');
  toggle(o, 'enabled');
  await wait(20);
  t('설정: 전체 끄기 → 저장·설정 흐림', b4.sync.enabled === false && q('main').classList.contains('off-all') && q('masterState').textContent === '꺼짐');

  // ===== v11: 이전 버전 기본 숫자(70/45)를 저장한 사용자 → '보통'으로 보임(NCS.thresholds와 같은 규칙) =====
  const bL = { sync: { slopCollapseThreshold: 70, slopBadgeThreshold: 45 }, local: { ...consent }, tabUrl: 'https://www.google.com/' };
  const pL = await open('popup.html', bL);
  t("팝업: 옛 기본값 70/45 → 강도 '보통'", on(pL, '#level [data-level="normal"]'));
  const bO = { sync: { slopCollapseThreshold: 70, slopBadgeThreshold: 45 }, local: { ...consent } };
  const oL = await open('options.html', bO);
  t("설정: 옛 기본값 70/45 → 강도 '보통'(직접 설정 아님)", on(oL, '#levels [data-level="normal"]') && !oL.document.getElementById('customBox').classList.contains('show'));
  t('설정: 강도 설명이 실제 동작과 맞음', /애매하면 표시만/.test(oL.document.querySelector('#levels [data-level="normal"]').textContent) &&
    /좋은 글이 가끔 숨겨질 수/.test(oL.document.querySelector('#levels [data-level="strict"]').textContent));
  const camp = oL.document.getElementById('campaignBadge');
  t("설정: '캠페인 의심' 표시 토글(기본 켬)", !!camp && camp.checked === true && /같은 상품을 미는 글에 ‘캠페인 의심’ 표시/.test(camp.closest('label').textContent));
  camp.checked = false;
  camp.dispatchEvent(new oL.Event('change', { bubbles: true }));
  await wait(20);
  t("설정: '캠페인 의심' 끄기 → 저장", bO.sync.campaignBadge === false);
  t('설정: 제휴 기준 문구', /AI·저품질 숨김 기준 이상일 때만 숨김/.test(oL.document.getElementById('affiliateHint').textContent));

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
