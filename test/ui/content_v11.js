/* v1.1 검색 화면 UI 테스트 — 접힌 카드(stub)·'⋯' 메뉴·광고 미리 가리기 동의/설정 게이트·숫자 규칙·
 * aria 연결·광고 과잉 숨김 방지·증분 스캔, 그리고 bg.js 누적 통계 하루 1회 집계 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const SRC = path.join(__dirname, '..', '..', 'src');
let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 4000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (fn()) return true;
    await wait(50);
  }
  return false;
};
const CONSENT_V = Number(/CONSENT_VERSION = (\d+)/.exec(fs.readFileSync(path.join(SRC, 'config.js'), 'utf8'))[1]);

const V = (over) => ({ t: Date.now(), v: 9, title: '', sp: { sponsored: false, matches: [], negation: false }, sl: { score: 10, signals: [] }, ...over });
const VERDICTS = {
  'spon/223000000001': V({ sp: { sponsored: true, matches: ['소정의 원고료'], negation: false } }),
  'slop/223000000002': V({ sl: { score: 88, signals: [{ id: 'ai_style', pts: 30 }, { id: 'no_experience', pts: 28 }] } }),
  'mid/223000000003': V({ sl: { score: 50, signals: [{ id: 'farm_volume', pts: 25 }] } }),
  'clean/223000000004': V({}),
};
const judgeFrom = (map) => (m) =>
  m && m.type === 'NCS_JUDGE' ? (map[m.blogId + '/' + m.logNo] ? { ok: true, verdict: map[m.blogId + '/' + m.logNo] } : { ok: false }) : null;

function makeChrome(backing, bgHandler) {
  if (!backing.noConsent && !('ncs:consent' in backing.local)) backing.local['ncs:consent'] = { v: CONSENT_V, at: 1 };
  backing.listeners = [];
  backing.msgs = [];
  const notify = (area, changes) => backing.listeners.forEach((fn) => fn(changes, area));
  return {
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
          const ch = {};
          for (const k of Object.keys(o)) ch[k] = { newValue: o[k] };
          Object.assign(backing.local, JSON.parse(JSON.stringify(o)));
          setTimeout(() => (cb && cb(), notify('local', ch)), 0);
        },
        remove: (k, cb) => {
          const ch = {};
          for (const key of Array.isArray(k) ? k : [k]) (ch[key] = { oldValue: backing.local[key] }), delete backing.local[key];
          setTimeout(() => (cb && cb(), notify('local', ch)), 0);
        },
      },
      sync: {
        get: (d, cb) => setTimeout(() => cb(typeof d === 'object' && d ? { ...d, ...backing.sync } : { ...backing.sync }), 0),
        set: (o, cb) => {
          const ch = {};
          for (const k of Object.keys(o)) ch[k] = { oldValue: backing.sync[k], newValue: o[k] };
          Object.assign(backing.sync, JSON.parse(JSON.stringify(o)));
          setTimeout(() => (cb && cb(), notify('sync', ch)), 0);
        },
      },
      onChanged: { addListener: (fn) => backing.listeners.push(fn) },
    },
  };
}

const PAGE = `<!doctype html><html><body><ul id="list">
  <li id="c1"><a class="title_link" href="https://blog.naver.com/spon/223000000001">협찬 글 제목</a></li>
  <li id="c2"><a class="title_link" href="https://blog.naver.com/slop/223000000002">AI 글 제목</a></li>
  <li id="c3"><a class="title_link" href="https://blog.naver.com/mid/223000000003">중간 글 제목</a></li>
  <li id="c4"><a class="title_link" href="https://blog.naver.com/clean/223000000004">좋은 글 제목</a></li>
</ul></body></html>`;

/** inView: 화면 안으로 볼 카드 id 목록(나머지는 화면 아래 5000px) — jsdom에는 레이아웃이 없어 흉내 낸다 */
async function newPage(backing, handler, opts = {}) {
  const dom = new JSDOM(opts.html || PAGE, { url: 'https://search.naver.com/search.naver?query=test', runScripts: 'outside-only' });
  const w = dom.window;
  if (opts.inView) {
    Object.defineProperty(w, 'innerHeight', { value: 800, configurable: true });
    const inView = new Set(opts.inView);
    w.Element.prototype.getBoundingClientRect = function () {
      const li = this.closest && this.closest('li, .card');
      const top = li && inView.has(li.id) ? 100 : 5000;
      return { top, bottom: top + 200, left: 0, right: 600, width: 600, height: 200, x: 0, y: top };
    };
  }
  w.chrome = makeChrome(backing, handler);
  for (const f of ['config.js', 'parse.js', 'scoring.js', 'content.js']) w.eval(fs.readFileSync(path.join(SRC, f), 'utf8'));
  await w.__ncs.ready;
  await wait(60);
  return w;
}
const $ = (w, s) => w.document.querySelector(s);
const cls = (w, id, c) => $(w, '#' + id).classList.contains(c);
const click = (w, el, detail = 1) => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true, detail }));
const key = (w, el, k) => el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

(async () => {
  // ===== 1. 접힌 카드(stub): 화면 안에서 자동 판정으로 숨긴 카드 =====
  const b1 = { local: {}, sync: {} };
  const w1 = await newPage(b1, judgeFrom(VERDICTS), { inView: ['c2', 'c3', 'c4'] });
  t('화면 안 AI 글 → 접힌 카드(완전히 숨기지 않음)', cls(w1, 'c2', 'ncs-stubbed') && !cls(w1, 'c2', 'ncs-removed'));
  t('화면 밖 협찬 글(c1) → 완전히 숨김', cls(w1, 'c1', 'ncs-removed'));
  t('접힌 카드 하나는 묶지 않음', !$(w1, '.ncs-stub-group') && !$(w1, '.ncs-grouped'));
  const stub = $(w1, '#c2 > .ncs-stub');
  t('접힌 카드: 분류 색·아이콘·이름', !!stub && stub.classList.contains('ncs-k-slop') && stub.querySelector('.ncs-note-label').textContent === 'AI·저품질' &&
    !!stub.querySelector('.ncs-note-label .ncs-ico svg'));
  t('접힌 카드: 쉬운 말 근거', /AI가 쓴 듯한/.test(stub.querySelector('.ncs-note-reason').textContent));
  const why = stub.querySelector('.ncs-why-btn');
  t("접힌 카드: '이유' 버튼(닫힘)", why.textContent === '이유' && why.getAttribute('aria-expanded') === 'false' && stub.querySelector('.ncs-why').hidden);
  click(w1, why);
  t("'이유' → 근거 목록 펼침", !stub.querySelector('.ncs-why').hidden && why.getAttribute('aria-expanded') === 'true' &&
    stub.querySelectorAll('.ncs-why li').length >= 2);
  t('숨김으로 집계(접힌 카드도)', w1.__ncs.tabStats().slop === 1 && w1.__ncs.items().some((i) => i.key === 'slop/223000000002' && i.view === 'stub'));
  click(w1, stub.querySelector('.ncs-expand-btn'));
  await wait(10);
  t("'펼치기' → 흐리게 펼침 + 사유 막대", cls(w1, 'c2', 'ncs-revealed') && !cls(w1, 'c2', 'ncs-stubbed') && !!$(w1, '#c2 > .ncs-note-hidden'));
  const fold = [...w1.document.querySelectorAll('#c2 > .ncs-note-hidden .ncs-note-sub')].find((b) => b.textContent === '접기');
  t("펼친 카드에 '접기'", !!fold);
  click(w1, fold);
  await wait(10);
  t("'접기' → 다시 접힌 카드", cls(w1, 'c2', 'ncs-stubbed') && !!$(w1, '#c2 > .ncs-stub'));
  t('배지 카드는 그대로(배지)', !!$(w1, '#c3 > .ncs-note-badge') && !cls(w1, 'c3', 'ncs-stubbed'));
  t('배지 카드: ⋯ 버튼을 배지 줄 아래로(ncs-has-note)', cls(w1, 'c3', 'ncs-has-note'));
  // 직접 숨김은 접지 않고 바로 치움(되돌리기 안내)
  click(w1, $(w1, '#c4 .ncs-fb-hide'));
  await wait(40);
  t('직접 숨김은 화면 안이어도 완전히 숨김', cls(w1, 'c4', 'ncs-removed') && !cls(w1, 'c4', 'ncs-stubbed'));
  // 네이버가 판정한 카드를 통째로 다시 그리면(하이드레이션) 그리기 전에(같은 마이크로태스크 차례) 같은 상태로 다시 잡는다
  const old2 = $(w1, '#c2');
  const new2 = w1.document.createElement('li');
  new2.id = 'c2';
  new2.innerHTML = '<a class="title_link" href="https://blog.naver.com/slop/223000000002">AI 글 제목(다시 그림)</a>';
  old2.replaceWith(new2);
  await Promise.resolve();
  await Promise.resolve();
  t('다시 그린 카드: 디바운스 없이 즉시 접힌 상태 유지', new2.classList.contains('ncs-stubbed') && !!new2.querySelector(':scope > .ncs-stub'));
  w1.__ncs.destroy();

  // 화면 밖에서 판정된 숨김 카드는 완전히 숨김
  const b2 = { local: {}, sync: {} };
  const w2 = await newPage(b2, judgeFrom(VERDICTS), { inView: ['c3'] });
  t('화면 밖 숨김 카드 → 완전히 숨김', cls(w2, 'c1', 'ncs-removed') && cls(w2, 'c2', 'ncs-removed') && !$(w2, '.ncs-stub'));
  w2.__ncs.destroy();

  // ===== 2. '⋯' 메뉴: 카드당 탭 정지 1개, 키보드 메뉴 =====
  const b3 = { local: {}, sync: {} };
  const w3 = await newPage(b3, judgeFrom(VERDICTS));
  const wrap = $(w3, '#c4 > .ncs-fb');
  const focusables = [...wrap.querySelectorAll('button')].filter((b) => b.tabIndex >= 0);
  t('카드당 탭 정지 1개(⋯ 버튼)', focusables.length === 1 && focusables[0].classList.contains('ncs-more'));
  const more = wrap.querySelector('.ncs-more');
  const menu = wrap.querySelector('[role="menu"]');
  t('⋯ 버튼 aria(메뉴 팝업·닫힘·연결)', more.getAttribute('aria-haspopup') === 'menu' && more.getAttribute('aria-expanded') === 'false' &&
    more.getAttribute('aria-controls') === menu.id && menu.hidden);
  t('메뉴 항목 역할', menu.querySelectorAll('[role="menuitemcheckbox"]').length === 2 && menu.querySelectorAll('[role="menuitem"]').length === 1);
  more.focus();
  click(w3, more, 0); // 키보드(Enter/Space)로 누른 클릭은 detail 0
  t('키보드로 열면 첫 항목에 포커스', !menu.hidden && more.getAttribute('aria-expanded') === 'true' && w3.document.activeElement === menu.querySelector('.ncs-fb-hide'));
  key(w3, w3.document.activeElement, 'ArrowDown');
  t('↓ → 다음 항목', w3.document.activeElement === menu.querySelector('.ncs-fb-good'));
  key(w3, w3.document.activeElement, 'End');
  t('End → 마지막 항목(블로그 차단)', w3.document.activeElement === menu.querySelector('.ncs-fb-block'));
  key(w3, w3.document.activeElement, 'ArrowDown');
  t('↓ 순환 → 첫 항목', w3.document.activeElement === menu.querySelector('.ncs-fb-hide'));
  key(w3, w3.document.activeElement, 'Escape');
  t('Esc → 닫고 ⋯ 버튼으로 포커스', menu.hidden && more.getAttribute('aria-expanded') === 'false' && w3.document.activeElement === more);
  key(w3, more, 'ArrowUp');
  t('⋯ 에서 ↑ → 열고 마지막 항목', !menu.hidden && w3.document.activeElement === menu.querySelector('.ncs-fb-block'));
  click(w3, w3.document.body);
  w3.document.dispatchEvent(new w3.Event('pointerdown', { bubbles: true }));
  t('바깥 누르면 닫힘', menu.hidden);
  // 다른 카드 메뉴를 열면 앞 메뉴는 닫힘
  click(w3, more);
  click(w3, $(w3, '#c3 .ncs-more'));
  t('메뉴는 한 번에 하나만', menu.hidden && !$(w3, '#c3 [role="menu"]').hidden);
  w3.__ncs.destroy();

  // ===== 3. 숫자 규칙 + aria-describedby =====
  const AD_PAGE = `<!doctype html><html><body>
    <div class="sc_new ad_section" id="adsec"><a href="https://ad.example.com/">파워링크 광고</a></div>
    <ul><li id="c1"><a class="title_link" href="https://blog.naver.com/spon/223000000001">협찬 글</a></li>
    <li id="c2"><a class="title_link" href="https://blog.naver.com/slop/223000000002">AI 글</a></li>
    <li id="c3"><a class="title_link" href="https://blog.naver.com/mid/223000000003">중간 글</a></li>
    <li id="c5"><a class="title_link" href="https://blog.naver.com/blocked/223000000005">차단 블로그 글</a></li></ul></body></html>`;
  const b4 = { local: {}, sync: { blockBlogs: ['blocked'] } };
  const w4 = await newPage(b4, judgeFrom(VERDICTS), { html: AD_PAGE });
  const sm = w4.__ncs.summary();
  t('숫자 규칙: 글 N(협찬+제휴+AI+내가 숨김, 차단 제외)·광고 M', sm.posts === 2 && sm.ads === 1 && sm.text === '글 2건 숨김 · 광고 1곳');
  t('요약 알약도 같은 문구', $(w4, '.ncs-pill-text').textContent === '글 2건 숨김 · 광고 1곳');
  t('알약은 role=status가 아님(반복 낭독 방지)', !$(w4, '.ncs-pill').hasAttribute('role'));
  await wait(400);
  const ts = b4.msgs.filter((m) => m.type === 'NCS_TAB_STATS').pop();
  t('NCS_TAB_STATS에 summary 포함', !!ts && ts.summary && ts.summary.text === '글 2건 숨김 · 광고 1곳' && ts.stats.blocked === 1);
  const resp = await new Promise((r) => b4.onMessage({ type: 'NCS_GET_TAB_STATS' }, {}, r));
  t('NCS_GET_TAB_STATS: 기존 필드 + summary', resp.ok && 'reveal' in resp && 'pending' in resp && resp.stats && resp.items && resp.summary.posts === 2);
  const it = resp.items.find((i) => i.key === 'slop/223000000002');
  t('목록 항목 detail = 쉬운 말 근거', it && /AI가 쓴 듯한/.test(it.detail) && it.msg === 'AI·저품질 의심');
  const badge = $(w4, '#c3 > .ncs-note-badge');
  const title = $(w4, '#c3 a.title_link');
  t('제목 링크 aria-describedby → 배지', !!badge && title.getAttribute('aria-describedby') === badge.id);
  t("배지: 쉬운 말 한 줄 + '자세히'", /하루에 글을 아주 많이/.test(badge.querySelector('.ncs-note-reason').textContent) &&
    badge.querySelector('.ncs-why-btn').textContent === '자세히');
  // 스크린리더 알림은 판정이 끝난 뒤 한 번
  await wait(1700);
  const live = $(w4, '.ncs-live');
  t('판정 완료 후 요약 1회 알림', !!live && /글 2건 숨김/.test(live.textContent));
  w4.chrome.storage.sync.set({ filterSlop: false });
  await wait(40);
  t('설정 바꾸면 배지·연결 정리', !$(w4, '#c3 > .ncs-note') && !title.hasAttribute('aria-describedby'));
  w4.__ncs.destroy();

  // ===== 4. 광고 미리 가리기 표지 — 동의·사용·'네이버 광고'가 모두 켜졌을 때만 =====
  const pre = (w) => w.document.documentElement.hasAttribute('data-ncs-prehide');
  const b5 = { local: {}, sync: {} };
  const w5 = await newPage(b5, judgeFrom(VERDICTS));
  t('동의+켬+광고 켬 → 표지 있음', pre(w5));
  t(':has() 표지는 첫 JS 광고 판별 뒤 걷힘', !w5.document.documentElement.hasAttribute('data-ncs-prehide-has'));
  w5.chrome.storage.sync.set({ hideAds: false });
  await wait(30);
  t("'네이버 광고' 끔 → 표지 제거", !pre(w5));
  w5.chrome.storage.sync.set({ hideAds: true });
  await wait(30);
  t("'네이버 광고' 다시 켬 → 표지", pre(w5));
  w5.chrome.storage.sync.set({ enabled: false });
  await wait(30);
  t('전체 끔 → 표지 제거', !pre(w5));
  w5.chrome.storage.sync.set({ enabled: true });
  await wait(80);
  t('다시 켬 → 표지', pre(w5));
  w5.chrome.storage.local.remove('ncs:consent');
  await wait(40);
  t('동의 철회 → 표지 제거', !pre(w5));
  w5.__ncs.destroy();
  const b6 = { local: {}, sync: {}, noConsent: true };
  const w6 = await newPage(b6, judgeFrom(VERDICTS));
  w6.document.documentElement.setAttribute('data-ncs-prehide', ''); // early.js가 잘못 달았다고 가정해도
  await wait(10);
  w6.chrome.storage.sync.set({ filterLevel: 'strict' });
  await wait(30);
  t('동의 전: 표지 없음(있어도 걷어 냄)', !pre(w6) || false);
  w6.__ncs.destroy();
  const b7 = { local: {}, sync: { hideAds: false } };
  const w7 = await newPage(b7, judgeFrom(VERDICTS));
  t("'네이버 광고' 꺼진 채 시작 → 표지 없음", !pre(w7));
  w7.__ncs.destroy();

  // early.js(document_start) 단독 — 저장소만 보고 판단
  async function early(sync, local) {
    const dom = new JSDOM('<!doctype html><html><head></head></html>', { url: 'https://search.naver.com/', runScripts: 'outside-only' });
    const w = dom.window;
    w.chrome = makeChrome({ local: { ...local }, sync: { ...sync }, noConsent: true });
    w.eval(fs.readFileSync(path.join(SRC, 'early.js'), 'utf8'));
    await wait(20);
    const h = w.document.documentElement;
    return h.hasAttribute('data-ncs-prehide') && h.hasAttribute('data-ncs-prehide-has') ? true : h.hasAttribute('data-ncs-prehide') || h.hasAttribute('data-ncs-prehide-has') ? 'partial' : false;
  }
  const C = { 'ncs:consent': { v: CONSENT_V, at: 1 } };
  t('early: 동의+기본 설정 → 표지 둘 다', (await early({}, C)) === true);
  t('early: 동의 없음 → 표지 없음', !(await early({}, {})));
  t('early: 옛 버전 동의 → 표지 없음', !(await early({}, { 'ncs:consent': { v: CONSENT_V - 1, at: 1 } })));
  t('early: 꺼짐 → 표지 없음', !(await early({ enabled: false }, C)));
  t("early: '네이버 광고' 끔 → 표지 없음", !(await early({ hideAds: false }, C)));
  t('early.js 동의 버전 = config.js CONSENT_VERSION',
    Number(/CONSENT_VERSION = (\d+)/.exec(fs.readFileSync(path.join(SRC, 'early.js'), 'utf8'))[1]) === CONSENT_V);
  const css = fs.readFileSync(path.join(SRC, 'content.css'), 'utf8');
  const adRules = css.split('}').filter((r) => /ad_section|ader\.naver\.com|ad_mark|aria-label="광고"|nad-|pmax-/.test(r.replace(/\/\*[\s\S]*?\*\//g, '')));
  const sels = adRules.flatMap((r) => r.replace(/\/\*[\s\S]*?\*\//g, '').split('{')[0].split(/,(?![^(]*\))/).map((x) => x.trim()).filter(Boolean));
  t('CSS 광고 미리 가리기 규칙은 모두 html[data-ncs-prehide] / [data-ncs-prehide-has] 아래', sels.length >= 3 &&
    sels.every((x) => x.startsWith('html[data-ncs-prehide] ') || x.startsWith('html[data-ncs-prehide-has] ')));
  t(':has() 규칙은 모두 걷어 내는 표지(prehide-has) 아래', sels.filter((x) => x.includes(':has(')).every((x) => x.startsWith('html[data-ncs-prehide-has] ')));
  const mf = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'manifest.json'), 'utf8'));
  t('manifest: early.js는 document_start', mf.content_scripts.some((c) => c.js.includes('src/early.js') && c.run_at === 'document_start'));

  // ===== 5. 광고 과잉 숨김 방지: 사이드 영역 머리의 광고 표식이 #sub_pack 전체를 숨기지 않음 =====
  const SUB = `<!doctype html><html><body><div id="container"><div class="pack_group" id="content">
    <div class="main_pack" id="main_pack"><ul><li id="c2"><a class="title_link" href="https://blog.naver.com/slop/223000000002">AI 글</a></li>
      <li id="c4"><a class="title_link" href="https://blog.naver.com/clean/223000000004">좋은 글</a></li></ul>
      <ul><li id="shopad" data-slog-content="shp_dig:nad-a001-02-0000005853"><a href="https://shop.example/">쇼핑 광고 상품</a></li>
        <li id="shopok" data-slog-content="shp_dig:00000009_001447d7978c"><a href="https://shop.example/2">일반 상품</a></li></ul></div>
    <div class="sub_pack" id="sub_pack">
      <div class="searching_view section" id="brandad"><div class="section_head"><span class="icon_nad" aria-label="광고"></span></div><a href="https://brand.example/">브랜드 광고</a></div>
      <div class="sc_new" id="sidekeep"><a href="https://news.example/">일반 사이드 정보</a></div>
    </div></div></div></body></html>`;
  const b8 = { local: {}, sync: {} };
  const w8 = await newPage(b8, judgeFrom(VERDICTS), { html: SUB });
  t('사이드 광고 블록만 숨김', $(w8, '#brandad').classList.contains('ncs-removed'));
  t('광고 문서 id(nad-) 목록 항목 숨김, 일반 항목은 그대로', $(w8, '#shopad').classList.contains('ncs-removed') && !$(w8, '#shopok').classList.contains('ncs-removed'));
  const cjs = fs.readFileSync(path.join(SRC, 'content.js'), 'utf8');
  const attrSels = sels.map((x) => x.replace(/^html\[data-ncs-prehide(-has)?\] /, '')).filter((x) => /^li\[data-/.test(x));
  t('CSS 미리 가리기 속성 목록 = content.js 광고 판별 목록(CSS만 숨기는 것 없음)', attrSels.length === 4 && attrSels.every((x) => cjs.includes(x)));
  t('#sub_pack 전체는 숨기지 않음', !$(w8, '#sub_pack').classList.contains('ncs-removed') && !$(w8, '#sidekeep').closest('.ncs-removed'));

  // ===== 6. 증분 스캔: 새로 붙은 결과만 훑어 등록 =====
  await wait(3100); // 시작 후 3초(처음 화면 미리 판정 구간)가 지난 뒤 붙는 카드 = 무한 스크롤
  const li = w8.document.createElement('li');
  li.id = 'c9';
  li.innerHTML = '<a class="title_link" href="https://blog.naver.com/spon/223000000001">무한 스크롤로 붙은 협찬 글</a>';
  w8.document.querySelector('#main_pack ul').appendChild(li);
  await wait(400);
  t('새로 붙은 카드 등록·판정', !!$(w8, '#c9 > .ncs-fb') && $(w8, '#c9').classList.contains('ncs-removed'));
  t('무한 스크롤 카드는 미리 판정(sweep) 대상이 아님', [...w8.__ncs.entries.values()].find((e) => e.container.id === 'c9').prefetch !== true);
  w8.__ncs.destroy();

  // ===== 8. 연속 접힌 카드 묶기 =====
  const GROUP_PAGE = `<!doctype html><html><body><div id="list">
    <div id="g1" class="card"><a class="title_link" href="https://blog.naver.com/slop/223000000002">AI 글 1</a></div>
    <span class="sds-comps-divider" id="d1"></span>
    <div id="g2" class="card"><a class="title_link" href="https://blog.naver.com/spon/223000000001">협찬 글</a></div>
    <span class="sds-comps-divider" id="d2"></span>
    <div id="g3" class="card"><a class="title_link" href="https://blog.naver.com/slop2/223000000012">AI 글 2</a></div>
    <span class="sds-comps-divider" id="d3"></span>
    <div id="g4" class="card"><a class="title_link" href="https://blog.naver.com/clean/223000000004">좋은 글</a></div>
  </div></body></html>`;
  const GV = { ...VERDICTS, 'slop2/223000000012': VERDICTS['slop/223000000002'] };
  const bG = { local: {}, sync: {} };
  const wG = await newPage(bG, judgeFrom(GV), { html: GROUP_PAGE, inView: ['g1', 'g2', 'g3', 'g4'] });
  const lead = $(wG, '#g1 > .ncs-stub-group');
  t("연속 접힌 카드 3장 → 첫 카드에 '연속 3건 숨김' 한 줄", !!lead && /연속 3건 숨김/.test(lead.textContent) && /AI·저품질 2 · 협찬·체험단 1/.test(lead.textContent));
  t('나머지 카드는 묶음 안으로(감춤)', cls(wG, 'g2', 'ncs-grouped') && cls(wG, 'g3', 'ncs-grouped') && !cls(wG, 'g1', 'ncs-grouped'));
  t('묶음도 숨김 3건으로 집계', wG.__ncs.tabStats().posts === 3);
  const gbtn = lead.querySelector('.ncs-group-btn');
  t('묶음 펼치기 버튼(탭 정지 1개, 건수 안내)', !!gbtn && /3건/.test(gbtn.getAttribute('aria-label')));
  click(wG, gbtn);
  await wait(10);
  t('펼치기 → 글마다 접힌 줄 복귀(각자 이유·펼치기)', !$(wG, '.ncs-grouped') && !$(wG, '.ncs-stub-group') &&
    ['g1', 'g2', 'g3'].every((id) => !!$(wG, '#' + id + ' > .ncs-stub .ncs-why-btn') && !!$(wG, '#' + id + ' > .ncs-stub .ncs-expand-btn')));
  t('펼친 뒤 포커스는 첫 글의 이유 버튼', wG.document.activeElement === $(wG, '#g1 > .ncs-stub .ncs-why-btn'));
  wG.__ncs.setReveal(true);
  await wait(10);
  t("'숨긴 글 보기' 중에는 묶지 않음", !$(wG, '.ncs-stub-group') && cls(wG, 'g1', 'ncs-revealed'));
  wG.__ncs.destroy();

  // ===== 9. 캠페인 의심(페이지 단위) — 표시를 배지로만 올림, 숨김으로는 절대 안 바꿈 =====
  const CT = (over) => V({ ct: ['nprod:12345678'], ...over });
  const CV = {
    'clean/223000000004': CT({}), // 깨끗한 글 + 공유 링크 → 캠페인 의심 배지
    'clean2/223000000014': CT({}),
    'slop/223000000002': CT({ sl: VERDICTS['slop/223000000002'].sl }), // 숨김 글은 그대로 숨김(이유에 한 줄 추가)
    'mid/223000000003': V({ sl: VERDICTS['mid/223000000003'].sl, ct: ['host:other.example'] }),
  };
  const CPAGE = `<!doctype html><html><body><ul>
    <li id="k1"><a class="title_link" href="https://blog.naver.com/clean/223000000004">캠페인 글 1</a></li>
    <li id="k2"><a class="title_link" href="https://blog.naver.com/clean2/223000000014">캠페인 글 2</a></li>
    <li id="k3"><a class="title_link" href="https://blog.naver.com/slop/223000000002">AI 글</a></li>
    <li id="k4"><a class="title_link" href="https://blog.naver.com/mid/223000000003">중간 글</a></li></ul></body></html>`;
  const bC = { local: {}, sync: {} };
  const wC = await newPage(bC, judgeFrom(CV), { html: CPAGE });
  const cb = $(wC, '#k1 > .ncs-note-badge');
  t("캠페인 의심: 표시 글 → '캠페인 의심' 배지(협찬 색·공유 아이콘)", !!cb && cb.classList.contains('ncs-k-campaign') &&
    cb.querySelector('.ncs-note-label').textContent === '캠페인 의심' && cls(wC, 'k1', 'ncs-fb-host') && !cls(wC, 'k1', 'ncs-removed'));
  t('캠페인 의심 이유 문구(다른 블로거 수)', /다른 블로거 2명도 같은 상품·업체 링크를 올렸어요/.test(cb.textContent));
  t('늦게 붙는 배지는 겹쳐 띄움(카드 밀림 없음)', cb.classList.contains('ncs-note-float') && !cls(wC, 'k1', 'ncs-has-note'));
  t('숨김 글은 숨김 그대로 + 이유 한 줄 추가', cls(wC, 'k3', 'ncs-removed') &&
    wC.__ncs.items().some((i) => i.key === 'slop/223000000002' && /다른 블로거 2명도/.test(i.detail)));
  t('공유하지 않은 글은 영향 없음', !!$(wC, '#k4 > .ncs-note-badge') && $(wC, '#k4 .ncs-note-label').textContent === 'AI·저품질 의심');
  t('캠페인 의심은 배지 수로 집계(숨김 아님)', wC.__ncs.tabStats().campaign === 2 && wC.__ncs.tabStats().badged === 3 && wC.__ncs.tabStats().posts === 1);
  wC.chrome.storage.sync.set({ campaignBadge: false });
  await wait(30);
  t("설정 '캠페인 의심 표시' 끄면 배지 사라짐", !$(wC, '#k1 > .ncs-note') && wC.__ncs.tabStats().campaign === 0);
  wC.__ncs.destroy();
  // 판정 상태는 judgement 진입점과 같다(문구만 다름) — 모든 조합에서 decideVerdict와 비교
  const bP = { local: {}, sync: {} };
  const wP = await newPage(bP, judgeFrom(CV), { html: CPAGE });
  let same = true;
  const N = wP.NCS;
  for (const [key, v] of Object.entries(CV)) {
    for (const lv of ['lenient', 'normal', 'strict'])
      for (const affiliateMode of ['quality', 'hide']) {
        const S = { ...N.DEFAULT_SETTINGS, filterLevel: lv, affiliateMode };
        const th = N.thresholds(S);
        const ref = N.decideVerdict(v, { ...S, collapse: th.collapse, badge: th.badge }, undefined);
        wP.chrome.storage.sync.set({ filterLevel: lv, affiliateMode, campaignBadge: false });
        await wait(15);
        const e = [...wP.__ncs.entries.values()].find((x) => x.key === key);
        if (!e || e.decision.state !== ref.state || (ref.kind && e.decision.kind !== ref.kind)) same = false;
      }
  }
  t('카드 상태 = NCS.decideVerdict(모든 강도·제휴 모드)', same);
  wP.__ncs.destroy();

  // ===== 10. 쉬운 말 목록이 scoring.js가 낼 수 있는 근거를 모두 덮는지(새 신호가 생기면 여기서 실패) =====
  const scoringSrc = fs.readFileSync(path.join(SRC, 'scoring.js'), 'utf8');
  const sigIds = [...new Set([...scoringSrc.matchAll(/\bid:\s*'([a-z_]+)'/g)].map((m) => m[1]))];
  const NOT_SHOWN = new Set(['experience_damp', 'human_voice']); // 점수를 깎는 신호 — 숨김 이유로 보이지 않음
  const missingSig = sigIds.filter((id) => !NOT_SHOWN.has(id) && !(w8 && false) && !(id in (wP.NCS.SIGNAL_PLAIN || {})));
  t('scoring.js 신호 id ' + sigIds.length + '종 모두 쉬운 말 있음' + (missingSig.length ? ' — 없음: ' + missingSig.join(',') : ''), sigIds.length >= 25 && !missingSig.length);
  const labelIds = Object.keys(wP.NCS.SIGNAL_LABELS).filter((id) => !NOT_SHOWN.has(id) && id !== 'campaign_suspect');
  const missingLbl = labelIds.filter((id) => !(id in wP.NCS.SIGNAL_PLAIN));
  t('SIGNAL_LABELS 항목도 모두 쉬운 말 있음' + (missingLbl.length ? ' — 없음: ' + missingLbl.join(',') : ''), !missingLbl.length);
  // 구조화된 협찬 근거(matches.push의 고정 문구·템플릿) → 인용 대체가 아닌 전용 문구가 있어야 함
  const tmpl = [...scoringSrc.matchAll(/matches\.push\((['`])((?:(?!\1).)*)\1\)/g)].map((m) => m[2].replace(/\$\{[^}]*\}/g, '한의원'));
  const plainOf = wP.__ncs.matchPlain;
  const fallback = tmpl.filter((m) => /문구가 있어요$/.test(plainOf(m)));
  t('협찬 근거 템플릿 ' + tmpl.length + '종 모두 전용 쉬운 말' + (fallback.length ? ' — 인용으로 떨어짐: ' + fallback.join(' | ') : ''), tmpl.length >= 9 && !fallback.length);
  t("업체 운영 블로그 → '블로그 이름이 업체(한의원)예요'", plainOf('업체 운영 블로그(한의원)') === '블로그 이름이 업체(한의원)예요');
  t('prompt_residue 쉬운 말', wP.NCS.SIGNAL_PLAIN.prompt_residue === 'AI에게 준 지시문(사진·주제 안내)이 그대로 남아 있어요');

  // ===== 11. 처음 한 번 안내: 기능마다 1회, 한 번에 하나, 본 것은 저장 =====
  const bh = { local: {}, sync: {} };
  const wh = await newPage(bh, judgeFrom(VERDICTS), { inView: ['c2', 'c3', 'c4'] });
  t('안내는 바로 뜨지 않음(화면이 자리 잡은 뒤)', !$(wh, '.ncs-hint'));
  await waitFor(() => wh.__ncs.hint());
  const h1 = $(wh, '.ncs-hint');
  t("첫 안내 = '⋯' 메뉴(보이는 글의 버튼 강조)", !!h1 && wh.__ncs.hint() === 'menu' && wh.document.querySelectorAll('.ncs-hint').length === 1 &&
    wh.document.querySelectorAll('.ncs-more.ncs-hint-on').length === 1 && /숨기거나/.test(h1.textContent));
  t('안내는 포커스를 뺏지 않음', !h1.contains(wh.document.activeElement));
  click(wh, h1.querySelector('.ncs-hint-ok'));
  await wait(30);
  t("'확인' → 닫힘 + 본 것으로 저장", !$(wh, '.ncs-hint') && !$(wh, '.ncs-hint-on') && bh.local['ncs:hints'] && bh.local['ncs:hints'].menu === 1);
  await waitFor(() => wh.__ncs.hint());
  t('다음 안내 = 표시(배지)', wh.__ncs.hint() === 'badge' && !!$(wh, '#c3 .ncs-why-btn.ncs-hint-on'));
  click(wh, $(wh, '#c3 .ncs-why-btn'));
  await wait(30);
  t('강조된 기능을 직접 누르면 안내 닫힘', !$(wh, '.ncs-hint') && bh.local['ncs:hints'].badge === 1);
  await waitFor(() => wh.__ncs.hint());
  t('다음 안내 = 접힌 카드', wh.__ncs.hint() === 'stub' && !!$(wh, '#c2 .ncs-stub .ncs-hint-on'));
  wh.__ncs.destroy();
  t('정리 시 안내 제거', !$(wh, '.ncs-hint'));
  const bh2 = { local: { 'ncs:hints': { menu: 1, badge: 1, stub: 1, pill: 1 } }, sync: {} };
  const wh2 = await newPage(bh2, judgeFrom(VERDICTS), { inView: ['c2', 'c3', 'c4'] });
  await wait(1600);
  t('이미 본 안내는 다시 띄우지 않음', !$(wh2, '.ncs-hint') && !$(wh2, '.ncs-hint-on'));
  wh2.__ncs.destroy();
  const bh3 = { local: {}, sync: {}, noConsent: true };
  const wh3 = await newPage(bh3, judgeFrom(VERDICTS), { inView: ['c2', 'c3', 'c4'] });
  await wait(1600);
  t('동의 전에는 안내 없음', !$(wh3, '.ncs-hint'));
  wh3.__ncs.destroy();

  // ===== 7. bg.js 누적 통계: 같은 글은 하루 1회 =====
  const store = { 'ncs:stats': { checked: 1 } };
  let listener = null;
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, Date, Map, Set, Promise, URL, JSON,
    fetch: async () => { throw new Error('no net'); },
    chrome: {
      runtime: {
        lastError: undefined,
        onMessage: { addListener: (fn) => (listener = fn) },
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        getManifest: () => ({ version: 't', update_url: 'x' }),
      },
      action: { setBadgeText(o) { ctx.badge = o; }, setBadgeBackgroundColor() {}, setBadgeTextColor() {}, setTitle(o) { ctx.title = o; } },
      storage: {
        onChanged: { addListener() {} },
        sync: { get: (d, cb) => setTimeout(() => cb({ ...d }), 0) },
        local: {
          get: (k, cb) => setTimeout(() => {
            const out = {};
            for (const x of Array.isArray(k) ? k : [k]) if (x in store) out[x] = JSON.parse(JSON.stringify(store[x]));
            cb(out);
          }, 0),
          set: (o, cb) => (Object.assign(store, JSON.parse(JSON.stringify(o))), cb && setTimeout(cb, 0)),
          remove: (k, cb) => ((Array.isArray(k) ? k : [k]).forEach((x) => delete store[x]), cb && setTimeout(cb, 0)),
        },
      },
    },
  });
  ctx.self = ctx;
  ctx.importScripts = (...names) => names.forEach((n) => vm.runInContext(fs.readFileSync(path.join(SRC, n), 'utf8'), ctx, { filename: n }));
  vm.runInContext(fs.readFileSync(path.join(SRC, 'bg.js'), 'utf8'), ctx, { filename: 'bg.js' });
  const send = (m, sender) => new Promise((r) => { const ret = listener(m, sender || {}, r); if (ret !== true) setTimeout(r, 0); });
  await send({ type: 'NCS_STATS_DELTA', delta: { slop: 2, ads: 1 }, keys: { slop: ['a/1', 'b/2'], ads: ['ad#q#1'] } });
  await send({ type: 'NCS_STATS_DELTA', delta: { slop: 1, sponsored: 1 }, keys: { slop: ['a/1'], sponsored: ['b/2'] } }); // 재검색·다른 사유
  await send({ type: 'NCS_STATS_DELTA', delta: { badged: 1 }, keys: { badged: ['a/1'] } });
  await wait(30);
  t('같은 글 재집계 안 함(숨김은 사유가 달라도 1회)', store['ncs:stats'].slop === 2 && !store['ncs:stats'].sponsored && store['ncs:stats'].ads === 1);
  t('배지는 숨김과 별도로 1회', store['ncs:stats'].badged === 1 && store['ncs:stats'].checked === 1);
  await send({ type: 'NCS_STATS_DELTA', delta: { mine: 1 } }); // keys 없는 옛 메시지
  await wait(20);
  t('옛 메시지(keys 없음)는 그대로 더함', store['ncs:stats'].mine === 1);
  await send({ type: 'NCS_TAB_STATS', enabled: true, consent: true, stats: { sponsored: 1, slop: 2, mine: 0, blocked: 3, ads: 4 } }, { tab: { id: 7 } });
  t('툴바 배지 = 글 N(차단·광고 제외)', ctx.badge && ctx.badge.text === '3');
  t('툴바 제목 = 같은 문구', ctx.title && ctx.title.title === '클린 검색 — 글 3건 숨김 · 광고 4곳');

  console.log(fail ? `\n${fail}건 실패` : '\nv1.1 화면 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
