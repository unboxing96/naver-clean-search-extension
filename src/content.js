/* 네이버 클린 검색 — content script
 * search.naver.com / m.search.naver.com 검색 결과에서
 *  0차: 광고 섹션·광고 칩 항목 숨김(첫 화면 전 미리 가리기는 early.js + content.css의 html[data-ncs-prehide])
 *  1차: 블로그 결과 카드를 찾아, 화면 근처에 온 카드부터 백그라운드에 판정 요청(NCS_JUDGE)
 *  2차: 판정 + 설정 + 사용자 표시(숨기기/괜찮은 글/블로그 차단)로 카드 상태(숨김·배지·표시)를 정해 반영
 *
 * v0.9 구조: 카드 상태는 render(entry)가 매번 처음부터 계산해 DOM에 반영한다(멱등).
 * v1.1 화면 안정성: 자동 판정으로 숨길 카드가 판정 순간 화면 안에 있으면 통째로 없애지 않고 한 줄
 *   '접힌 카드'(stub)로 바꾼다(읽던 글이 눈앞에서 사라지며 결과가 튀는 것을 줄임). 화면 밖 카드는 완전히
 *   숨기고, 이웃한 네이버 구분선도 함께 가린다(content.css). 카드별 조작은 '⋯' 메뉴 하나로 모았다.
 */
(function (root) {
  'use strict';
  const NCS = root.NCS;
  if (!NCS || !NCS.DEFAULT_SETTINGS) return;
  if (root.__ncsLoaded) return;
  root.__ncsLoaded = true;

  const doc = root.document;
  const hasChrome =
    typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);

  let S = { ...NCS.DEFAULT_SETTINGS };
  let dead = false;
  let started = false;
  // 데이터 처리 동의(config.js CONSENT_*) — 동의 전에는 검색 화면을 읽지도, 글을 받아 오지도 않는다.
  // 확장 밖(jsdom 테스트 등, chrome API 없음)에서는 저장·전송 자체가 없으므로 동의한 것으로 본다.
  let consentOk = !hasChrome;

  // ---- 페이지 상태 ----
  const entries = new Map(); // 카드 컨테이너 → entry
  const byKey = new Map(); // "blogId/logNo" → Set<entry> (같은 글이 두 곳에 나올 수 있음)
  const verdicts = new Map(); // "blogId/logNo" → 판정(이 페이지 메모리)
  const requested = new Set(); // 판정 요청을 보낸 글
  const failed = new Set(); // 본문 확보 실패
  const counted = new Set(); // 누적 통계에 반영한 "kind:글"
  const adEls = new Set(); // 우리가 숨긴 광고 요소
  let revealHidden = false; // '숨긴 글 보기' (이 페이지 한정)
  let pillDismissed = false;
  let seq = 0;
  let initialScanDone = false;

  // ---- 사용자 피드백(숨기기/괜찮은 글) — 글마다 독립 키('ncsfb:blogId/logNo') ----
  // 글별 키라 여러 탭이 동시에 저장해도 서로 지우지 않는다. 라벨은 곧 사용자 판정이다:
  // good = 이 글은 항상 보이기, hide = 이 글은 항상 숨기기(다시 누르면 취소).
  // 구버전 라벨 'ai'·'ad'(분류를 고르던 시절)도 hide와 똑같이 취급한다 — 기존 사용자 기록 호환.
  const FB_PREFIX = 'ncsfb:';
  const isHideLabel = (l) => l === 'hide' || l === 'ai' || l === 'ad';
  const fbMap = {}; // 이 페이지 글들의 피드백
  const chipRefreshers = new Map(); // 글 → 메뉴 상태 갱신 함수들

  const log = (...a) => {
    if (S.debug) console.log('[NCS]', ...a);
  };

  // ------------------------------------------------------------ chrome 래퍼
  function storageGet(area, keys) {
    return new Promise((resolve) => {
      if (!hasChrome || !chrome.storage || !chrome.storage[area]) return resolve({});
      try {
        chrome.storage[area].get(keys, (o) => {
          void chrome.runtime.lastError;
          resolve(o || {});
        });
      } catch (e) {
        resolve({});
      }
    });
  }
  function localSet(obj) {
    // 성공 여부 반환 — 쿼터 초과 등으로 쓰기가 조용히 실패하는 것을 감지한다
    return new Promise((resolve) => {
      if (!hasChrome || !chrome.storage) return resolve(false);
      try {
        chrome.storage.local.set(obj, () => resolve(!chrome.runtime.lastError));
      } catch (e) {
        resolve(false);
      }
    });
  }
  function localRemove(keys) {
    return new Promise((resolve) => {
      if (!hasChrome || !chrome.storage) return resolve(false);
      try {
        chrome.storage.local.remove(keys, () => resolve(!chrome.runtime.lastError));
      } catch (e) {
        resolve(false);
      }
    });
  }
  function bgSend(msg) {
    return new Promise((resolve) => {
      if (!hasChrome) return resolve(null);
      try {
        chrome.runtime.sendMessage(msg, (r) => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(r);
        });
      } catch (e) {
        resolve(null); // 확장 업데이트로 컨텍스트가 무효화된 경우 등
      }
    });
  }

  // ------------------------------------------------------------ utils
  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }
  function getQuery() {
    try {
      return new URLSearchParams(root.location.search).get('query') || '';
    } catch (e) {
      return '';
    }
  }
  function nthParent(el, n) {
    let cur = el;
    for (let i = 0; i < n && cur && cur.parentElement; i++) cur = cur.parentElement;
    return cur;
  }
  // 앵커 텍스트에 붙는 스크린리더 문구("새 창 열림") 등 제거
  function cleanTitle(s) {
    return String(s || '')
      .replace(/새\s?창\s?열림/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  /** scope 자신까지 포함한 querySelectorAll (증분 스캔: scope가 새로 붙은 요소일 수 있다) */
  function qsa(scope, sel) {
    const list = [...scope.querySelectorAll(sel)];
    if (scope.nodeType === 1 && scope.matches && scope.matches(sel)) list.unshift(scope);
    return list;
  }

  const BLOG_HREF_PATTERNS = [
    /(?:m\.)?blog\.naver\.com\/([A-Za-z0-9_.-]+)\/(\d{6,})/,
    /blog\.naver\.com\/PostView\.(?:naver|nhn)\?[^"'\s]*?blogId=([A-Za-z0-9_.-]+)[^"'\s]*?logNo=(\d{6,})/,
    /blog\.naver\.com\/([A-Za-z0-9_.-]+)\?[^"'\s]*?logNo=(\d{6,})/,
  ];
  function parseBlogHref(href) {
    if (!href) return null;
    for (const re of BLOG_HREF_PATTERNS) {
      const m = href.match(re);
      if (m) return { blogId: m[1], logNo: m[2] };
    }
    return null;
  }
  function countDistinctPosts(el) {
    const set = new Set();
    el.querySelectorAll('a[href*="blog.naver.com"]').forEach((a) => {
      const p = parseBlogHref(a.getAttribute('href') || a.href || '');
      if (p) set.add(p.blogId + '/' + p.logNo);
    });
    return set.size;
  }
  /** 앵커로부터 결과 카드 컨테이너를 결정 (클래스명 개편에 강한 순서) */
  function findContainer(anchor) {
    const li = anchor.closest('li');
    if (li) return li;
    for (const hint of NCS.CONTAINER_HINTS) {
      let c = null;
      try {
        c = anchor.closest(hint);
      } catch (e) {
        /* 잘못된 셀렉터 무시 */
      }
      if (c && countDistinctPosts(c) <= 1) return c;
    }
    // 폴백: 블로그 링크를 1개만 포함하는 가장 넓은 조상까지 상승(최대 5단계)
    let el = anchor.parentElement;
    let best = anchor.parentElement || anchor;
    for (let i = 0; i < 5 && el && el !== doc.body; i++) {
      if (countDistinctPosts(el) > 1) break;
      best = el;
      el = el.parentElement;
    }
    return best;
  }
  /** 같은 글을 가리키는 앵커 중 제목 앵커(class에 title/tit)를 우선, 없으면 텍스트가 있는 첫 앵커.
   *  (가장 긴 텍스트를 고르면 같은 링크의 본문 미리보기(dsc_link)가 잡힌다) */
  function titleAnchorOf(e) {
    let titled = null;
    let first = null;
    e.container.querySelectorAll('a[href*="blog.naver.com"]').forEach((a) => {
      if (a.closest('[data-ncs-ui]')) return;
      const p = parseBlogHref(a.getAttribute('href') || '');
      if (!p || p.blogId !== e.blogId || p.logNo !== e.logNo) return;
      const t = cleanTitle(a.textContent);
      if (!t) return;
      if (!titled && /tit/i.test(a.className || '')) titled = a;
      if (!first) first = a;
    });
    return titled || first;
  }

  // ------------------------------------------------------------ 광고
  // 광고로 숨기면 안 되는 큰 틀(본문·사이드 영역 전체) — 광고 표식이 틀 바로 아래에 있으면
  // 폴백 상승이 사이드 영역 전체(#sub_pack)를 숨기던 문제(2026-11 실제 DOM: 사이드 '관련 광고' 머리의 icon_nad)
  const AD_NEVER = '#main_pack, #sub_pack, .main_pack, .sub_pack, .pack_group, #content, #container, #wrap, main, body, html';
  function adItemFor(el) {
    const li = el.closest('li');
    if (li) return li;
    let sec = null;
    try {
      sec = el.closest('.section, section, .api_subject_bx, .sc_new');
    } catch (e) {
      sec = null;
    }
    const item = sec || findContainer(el);
    if (!item || item.matches(AD_NEVER)) return null;
    // 블로그 결과까지 품은 큰 덩어리는 광고 하나로 보지 않는다
    if (countDistinctPosts(item) > 1) return null;
    return item;
  }
  const AD_ATTR_ITEMS =
    'li[data-slog-content*=":nad-"], li[data-slog-content*=":pmax-"], li[data-nmb_rese-doc-id*="_nad-"], li[data-nop_rese-doc-id*="_nad-"]';
  function hideAd(el, reason) {
    el.classList.add('ncs-removed');
    el.setAttribute('data-ncs-ad', reason);
    adEls.add(el);
    countOnce('ads', 'ad#' + getQuery().slice(0, 40) + '#' + adEls.size);
    statsDirty = true;
    log('광고 숨김:', reason, el);
  }
  function hideAdSections(scope) {
    if (!S.hideAds) return;
    const skip = (el) => el.closest('[data-ncs-ad]') || el.closest('[data-ncs-ui]');
    // (a) 섹션 제목 라벨 기반
    qsa(scope, 'h1,h2,h3,h4,strong,span,a').forEach((h) => {
      const t = (h.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 14) return;
      if (!NCS.AD_SECTION_LABELS.some((l) => t === l || t.startsWith(l + ' '))) return;
      if (skip(h)) return;
      const sec = h.closest('section') || h.closest('.api_subject_bx') || nthParent(h, 3);
      if (sec && !sec.matches(AD_NEVER) && !sec.hasAttribute('data-ncs-ad') && sec.querySelector('a'))
        hideAd(sec, 'ad_section:' + t);
    });
    // (b) 항목 단위 '광고' 칩
    qsa(scope, 'span,em,i,b,a').forEach((el) => {
      const t = (el.textContent || '').trim();
      if (!NCS.AD_ITEM_LABELS.includes(t)) return;
      if (skip(el)) return;
      const item = adItemFor(el);
      if (item && !item.hasAttribute('data-ncs-ad')) hideAd(item, 'ad_item');
    });
    // (c) 표식 셀렉터(텍스트 없는 SVG 배지 aria-label="광고", 광고 영역 클래스)
    for (const sel of NCS.AD_SELECTORS || []) {
      let els = [];
      try {
        els = qsa(scope, sel.css);
      } catch (e) {
        continue;
      }
      els.forEach((el) => {
        if (skip(el)) return;
        const item = sel.self ? el : adItemFor(el);
        if (item && !item.matches(AD_NEVER) && !item.hasAttribute('data-ncs-ad')) hideAd(item, 'ad_sel:' + sel.css);
      });
    }
    // (c2) 광고 문서 id가 달린 목록 항목(통합검색 쇼핑·플레이스 광고) — content.css 미리 가리기 ④와 같은 목록
    qsa(scope, AD_ATTR_ITEMS).forEach((li) => {
      if (skip(li)) return;
      hideAd(li, 'ad_attr');
    });
    // (d) 광고 클릭 리다이렉트 링크(ader.naver.com) — 블로그 탭 '파워콘텐츠' 카드는 일반 글 카드와
    //     마크업이 같고 '광고' 표식이 SVG라 텍스트로 못 찾는다. 링크가 전부 광고 리다이렉트인
    //     가장 넓은 조상까지만 올라가 카드 하나만 숨긴다(일반 결과 링크가 섞이면 멈춤).
    if (NCS.AD_LINK_RE) {
      qsa(scope, 'a[href]').forEach((a) => {
        if (!NCS.AD_LINK_RE.test(a.getAttribute('href') || '')) return;
        if (skip(a)) return;
        let item = a;
        for (let i = 0; i < 12 && item.parentElement && item.parentElement !== doc.body; i++) {
          if (!onlyAdLinks(item.parentElement)) break;
          item = item.parentElement;
        }
        if (item !== a && !item.matches(AD_NEVER) && !item.hasAttribute('data-ncs-ad')) hideAd(item, 'ad_link');
      });
    }
  }
  /** 요소 안의 이동 링크가 전부 광고 리다이렉트인지(도움말·자바스크립트·앵커 링크는 무시) */
  function onlyAdLinks(el) {
    for (const a of el.querySelectorAll('a[href]')) {
      const h = a.getAttribute('href') || '';
      if (!/^https?:|^\/\//.test(h)) continue;
      if (NCS.AD_LINK_RE.test(h) || NCS.AD_NEUTRAL_LINK_RE.test(h)) continue;
      return false;
    }
    return true;
  }
  function unhideAds() {
    for (const el of adEls) {
      el.classList.remove('ncs-removed');
      el.removeAttribute('data-ncs-ad');
    }
    adEls.clear();
    statsDirty = true;
  }

  // 첫 화면 전 광고 미리 가리기 표지(content.css의 html[data-ncs-prehide] 규칙) — 동의·사용·'네이버 광고'가
  // 모두 켜졌을 때만 단다. early.js(document_start)가 먼저 달 수 있고, 그 뒤로는 여기서만 관리한다.
  const html = doc.documentElement;
  if (html) html.setAttribute('data-ncs-prehide-owner', '');
  function syncPrehide() {
    if (!html) return;
    const on = !dead && hasChrome && consentOk && !!S.enabled && !!S.hideAds;
    if (on) html.setAttribute('data-ncs-prehide', '');
    else html.removeAttribute('data-ncs-prehide');
    // :has() 규칙 표지는 첫 JS 광고 판별 전까지만(그 뒤엔 JS가 표시해 둔 요소가 그대로 숨겨진다)
    if (on && !adScanDone) html.setAttribute('data-ncs-prehide-has', '');
    else html.removeAttribute('data-ncs-prehide-has');
  }
  let adScanDone = false;

  // ------------------------------------------------------------ 판정 → 카드 상태
  // 분류별 이름(팝업·설정 화면과 같은 이름·색·아이콘 — src/ui-tokens.css와 맞출 것)
  const KIND_NAME = {
    campaign: '캠페인 의심',
    sponsored: '협찬·체험단',
    affiliate: '제휴 링크',
    slop: 'AI·저품질',
    mine: '내가 숨긴 글',
    blocked: '차단한 블로그',
  };
  // 자동 판정으로 숨긴 분류 — 화면 안에서 판정되면 접힌 카드로 남긴다(직접 숨김·차단은 바로 사라짐)
  const AUTO_KINDS = new Set(['sponsored', 'affiliate', 'slop']);

  function positiveSignals(sl) {
    if (!sl || !sl.signals) return [];
    return sl.signals
      .filter((s) => s.pts > 0)
      .sort((a, b) => b.pts - a.pts)
      .slice(0, 4);
  }
  // 분석용 근거(툴팁·팝업 목록 호환) — 예전 문구 그대로
  function labelSignals(sl) {
    return positiveSignals(sl)
      .map((s) => NCS.SIGNAL_LABELS[s.id] || s.id)
      .join(' · ');
  }
  // 화면에 보이는 쉬운 말 근거
  function plainSignals(sl) {
    const P = NCS.SIGNAL_PLAIN || {};
    return positiveSignals(sl).map((s) => P[s.id] || NCS.SIGNAL_LABELS[s.id] || s.id);
  }

  /** 카드가 있어야 할 상태: { state: hidden|badged|shown|pending, kind, text, msg, detail, reasons }
   *  우선순위: 글 단위 사용자 표시(괜찮은 글/숨기기) > 블로그 목록(허용/차단) > 자동 판정
   *  (자동 판정의 숨김·배지 여부는 NCS.decide 결과를 그대로 쓴다 — 여기서는 문구만 붙인다) */
  function decide(e) {
    const fb = fbMap[e.key];
    if (fb && fb.label === 'good') return { state: 'shown', kind: 'allowed' };
    if (fb && isHideLabel(fb.label))
      return { state: 'hidden', kind: 'mine', msg: '내가 숨긴 글', detail: '', reasons: ['검색 결과에서 직접 숨긴 글이에요'] };
    if ((S.allowBlogs || []).includes(e.blogId)) return { state: 'shown', kind: 'allowed' };
    if ((S.blockBlogs || []).includes(e.blogId))
      return { state: 'hidden', kind: 'blocked', msg: '차단한 블로그', detail: e.blogId, reasons: [`차단한 블로그(${e.blogId})의 글이에요`] };
    const v = verdicts.get(e.key);
    if (!v) return { state: failed.has(e.key) ? 'shown' : 'pending' };

    const sp = v.sp || {};
    const sl = v.sl || { score: 0, signals: [] };
    const th = NCS.thresholds(S);
    // 판정 상태는 judgement 쪽 진입점(decideVerdict)이 정한다 — 캠페인 의심 표시(campaignMarks)는
    // '표시 → 배지'로만 올릴 수 있고 숨김으로는 절대 바꾸지 않는다. 여기서는 문구만 붙인다.
    const mark = campaignOn() ? campaignMarks[e.key] : undefined;
    const d = NCS.decideVerdict(v, { ...S, collapse: th.collapse, badge: th.badge }, mark);
    if (d.state === 'shown') return d;
    const campLine = d.campaign ? campaignPlain(d.campaign) : '';
    const withCamp = (list) => (campLine ? [...list, campLine] : list);
    if (d.kind === 'campaign') {
      return {
        ...d,
        text: '캠페인 의심',
        detail: '같은 상품·업체 링크 공유: ' + (d.campaign.targets || []).slice(0, 3).map(targetName).join(', '),
        reasons: [campLine],
      };
    }
    const hasSp = !!(sp.matches && sp.matches.length);
    const spWhy = hasSp ? sponsorReason(sp) : '';
    const spPlains = hasSp ? sponsorPlains(sp) : [];
    const slWhy = labelSignals(sl);
    const slPlain = plainSignals(sl);
    const lowQ = d.score >= th.badge; // AI·저품질 배지 점수 이상
    if (d.kind === 'sponsored') {
      const slopToo = S.filterSlop && d.score >= d.collapse;
      const detail = [spWhy, slopToo ? slWhy : ''].filter(Boolean).join(' / ');
      const reasons = withCamp([...(spPlains.length ? spPlains : ['대가를 받고 쓴 글이라고 밝혔어요']), ...(slopToo ? slPlain : [])]);
      if (d.state === 'badged') return { ...d, text: '협찬·체험단', detail, reasons };
      return { ...d, msg: '협찬·체험단 글' + (slopToo ? ' + AI·저품질 의심' : ''), detail, reasons };
    }
    if (d.kind === 'affiliate') {
      const P = NCS.SPONSOR_PLAIN || {};
      const affWhy = spPlains.length ? spPlains : [P.affiliateLink || '판매 수수료 링크가 있어요'];
      if (d.state === 'badged')
        return {
          ...d,
          text: '제휴 링크',
          detail: (spWhy || '판매 수수료 링크') + (lowQ ? ' / ' + slWhy : ' · 내용은 저품질 신호가 적어 보여 드려요'),
          reasons: withCamp(lowQ ? [...affWhy, ...slPlain] : [...affWhy, P.affiliateOk || '내용은 괜찮아 보여요']),
        };
      return {
        ...d,
        msg: '제휴 링크 글' + (lowQ ? ' + AI·저품질 의심' : ''),
        detail: [spWhy, lowQ ? slWhy : ''].filter(Boolean).join(' / '),
        reasons: withCamp([...affWhy, ...(lowQ ? slPlain : [])]),
      };
    }
    const reasons = withCamp(slPlain.length ? slPlain : ['AI로 찍어낸 듯한 저품질 신호가 많아요']);
    if (d.state === 'hidden') return { ...d, msg: 'AI·저품질 의심', detail: slWhy, reasons };
    return { ...d, text: 'AI·저품질 의심', detail: slWhy, reasons };
  }

  /** 협찬 근거(사전 문구·정규식 조각) → 분석용 짧은 이유(툴팁·팝업 목록 호환) */
  function sponsorReason(sp) {
    const m = sp.matches[0] || '';
    let why;
    if (/파트너스|쿠팡|coupa/i.test(m) || m === '제휴 링크') why = '쿠팡 파트너스 등 제휴 링크';
    else if (/수수료|공정거래위원회|공정위/.test(m)) why = '판매 수수료 고지';
    else if (/구매 유도|상품 카드|단축링크|외부 판매 링크/.test(m)) why = '구매 링크 반복';
    else if (/OTA|예약 유도/.test(m)) why = '숙소·여행 예약 제휴 링크';
    else if (/배너 이미지/.test(m)) why = '체험단 배너';
    else if (/캠페인 추적/.test(m)) why = '브랜드 캠페인 링크';
    else if (/^업체 운영 블로그/.test(m)) why = m;
    else why = `“${m}”`;
    return why + (sp.negation ? ' (내돈내산 표기도 있음)' : '');
  }
  /** 근거 하나(sp.matches 항목) → 쉬운 말(config.js SPONSOR_PLAIN). 사전 문구·본문 조각은 인용으로 */
  function matchPlain(m) {
    const P = NCS.SPONSOR_PLAIN || {};
    let why;
    let bm;
    if ((bm = /^업체 운영 블로그\((.+)\)$/.exec(m))) why = String(P.businessBlog || '블로그 이름이 업체({x})예요').replace('{x}', bm[1]);
    else if (/파트너스|쿠팡|coupa/i.test(m) || m === '제휴 링크') why = P.affiliateLink;
    else if (/수수료|공정거래위원회|공정위/.test(m)) why = P.commission;
    else if (/구매 유도|상품 카드|단축링크|외부 판매 링크/.test(m)) why = P.buyLinks;
    else if (/OTA|예약 유도/.test(m)) why = P.travel;
    else if (/배너 이미지/.test(m)) why = P.banner;
    else if (/캠페인 추적/.test(m)) why = P.campaign;
    return why || String(P.quote || '“{m}” 문구가 있어요').replace('{m}', m);
  }
  /** 같은 근거의 쉬운 말 — 첫 근거(+ 내돈내산 표기) */
  function sponsorPlain(sp) {
    const P = NCS.SPONSOR_PLAIN || {};
    return matchPlain(sp.matches[0] || '') + (sp.negation && P.negation ? ' ' + P.negation : '');
  }
  /** 근거 전부(최대 3, 같은 문구 중복 제거) — 첫 줄은 sponsorPlain과 같다 */
  function sponsorPlains(sp) {
    const out = [sponsorPlain(sp)];
    for (const m of (sp.matches || []).slice(1, 3)) {
      const t = matchPlain(m);
      if (!out.some((x) => x.startsWith(t))) out.push(t);
    }
    return out;
  }
  /** 캠페인 링크 대상(campaignTargets 정규화 값) → 읽을 수 있는 이름 */
  function targetName(t) {
    const m = /^([a-z]+):(.*)$/.exec(String(t || ''));
    if (!m) return String(t || '');
    if (m[1] === 'nprod') return '네이버 쇼핑 상품 ' + m[2];
    if (m[1] === 'coupang') return '쿠팡 상품 ' + m[2];
    return m[2]; // host:dyson.co.kr → dyson.co.kr, nstore:smartstore.naver.com/abc → smartstore.naver.com/abc
  }
  function campaignPlain(c) {
    const P = NCS.SPONSOR_PLAIN || {};
    return String(P.campaignShare || '다른 블로거 {n}명도 같은 상품·업체 링크를 올렸어요').replace('{n}', String(c.others || 1));
  }

  // ---- 페이지 단위 캠페인 의심(같은 결과 페이지의 다른 블로거와 같은 상품·업체 링크) ----
  // 판정이 하나 도착할 때마다 이 페이지의 판정 전체로 다시 계산(O(n)) — 표시가 바뀐 글만 다시 그린다.
  let campaignMarks = {};
  const campaignOn = () => S.campaignBadge !== false && typeof NCS.campaignMarks === 'function';
  function refreshCampaign() {
    if (typeof NCS.campaignMarks !== 'function') return;
    const list = [];
    for (const key of byKey.keys()) {
      const v = verdicts.get(key);
      if (!v || !v.ct || !v.ct.length) continue;
      list.push({ key, blogId: key.split('/')[0], ct: v.ct });
    }
    const next = list.length >= 2 ? NCS.campaignMarks(list) : {};
    const changed = new Set([...Object.keys(campaignMarks), ...Object.keys(next)].filter(
      (k) => JSON.stringify(campaignMarks[k] || null) !== JSON.stringify(next[k] || null)
    ));
    campaignMarks = next;
    for (const k of changed) renderKey(k);
  }

  // ---- 화면 안에 있는지(접힌 카드로 남길지) — 레이아웃을 강제로 읽지 않도록 IntersectionObserver로 추적
  const viewIo =
    typeof root.IntersectionObserver === 'function'
      ? new root.IntersectionObserver((list) => {
          for (const it of list) {
            const e = entries.get(it.target);
            if (e) e.inView = it.isIntersecting;
          }
        })
      : null;

  let statsDirty = true;
  const keyView = new Map(); // 글 → { view, expanded, groupOpen } — 컨테이너가 바뀌어도 유지
  function render(e) {
    if (!e.container.isConnected) return;
    const d = S.enabled ? decide(e) : { state: 'shown' };
    const c = e.container;
    const hidden = d.state === 'hidden';
    // 표시 줄 들여쓰기는 내용이 보일 때(접기 전) 한 번만 잰다 — 표시가 생기는 카드만(레이아웃 읽기 최소화)
    // (처음 잴 때 아직 안 그려졌던 카드만, 한 번만 다시 잰다 — 실패해도 0으로 굳혀 반복 측정하지 않음)
    if (e.inset == null && (d.state === 'badged' || (hidden && !e.view && AUTO_KINDS.has(d.kind) && e.inView))) e.inset = insetOf(e) || 0;
    // 보기 방식: removed(완전히 숨김) | stub(한 줄 접힌 카드) | expanded(흐리게 펼침 + 사유 막대)
    let view = '';
    if (!hidden) {
      e.view = '';
      e.expanded = false;
      if (d.state !== 'pending') keyView.delete(e.key);
    } else if (revealHidden || e.expanded) view = 'expanded';
    else {
      // 처음 숨길 때 한 번만 정한다(이후 스크롤로 바뀌지 않음 — 다시 튀지 않게)
      if (!e.view) e.view = AUTO_KINDS.has(d.kind) && e.inView ? 'stub' : 'removed';
      keyView.set(e.key, { view: e.view, expanded: e.expanded, groupOpen: e.groupOpen });
      // 직접 숨김·차단으로 바뀌면 접힌 카드도 바로 치운다(되돌리기 안내가 따로 뜬다)
      if (!AUTO_KINDS.has(d.kind)) e.view = 'removed';
      view = e.view;
    }
    // 광고로 숨긴 요소가 카드 컨테이너이기도 하면 광고 숨김을 유지(판정이 '표시'여도)
    const isAd = c.hasAttribute('data-ncs-ad');
    c.classList.toggle('ncs-removed', isAd || view === 'removed');
    c.classList.toggle('ncs-stubbed', !isAd && view === 'stub');
    c.classList.toggle('ncs-revealed', !isAd && view === 'expanded');
    // 연속 접힌 카드 묶음: 첫 카드(lead)가 '연속 N건 숨김' 한 줄을 맡고 나머지(member)는 감춘다(applyGroups)
    const role = view === 'stub' && !isAd ? e.groupRole || '' : '';
    c.classList.toggle('ncs-grouped', role === 'member');
    c.setAttribute('data-ncs-state', d.state);
    if (view) c.setAttribute('data-ncs-view', view);
    else c.removeAttribute('data-ncs-view');
    if (role === 'lead') syncGroupNote(e);
    else syncNote(e, d, view);
    if (e.decision === null || !e.decision || e.decision.state !== d.state || e.decision.kind !== d.kind) statsDirty = true;
    e.decision = d;
    if (hidden) countOnce(d.kind, e.key);
    else if (d.state === 'badged') countOnce('badged', e.key);
  }
  function renderKey(key) {
    for (const e of byKey.get(key) || []) render(e);
    (chipRefreshers.get(key) || []).forEach((r) => r.wrap.isConnected && r.fn());
    applyGroups();
  }
  function renderAll() {
    for (const e of entries.values()) render(e);
    applyGroups();
    updatePill();
    sendTabStats();
  }

  // ---- 연속 접힌 카드 묶기 ----
  // 블로그 탭에서 판정 순간 화면 안에 있던 숨김 카드가 여러 장 이어지면 접힌 줄이 줄줄이 쌓였다(실측: 첫 화면
  // 4줄 연속, 재검색 CLS 악화). 화면에 보이는 이웃(구분선·완전히 숨긴 카드는 건너뜀)끼리 이어진 접힌 카드를
  // 한 줄 '연속 N건 숨김 · 펼치기'로 묶는다. 펼치면 각 글의 접힌 줄(이유·펼치기)이 다시 보여 글마다 키보드로 닿는다.
  const isQuietGap = (el) =>
    el.classList.contains('ncs-removed') ||
    (/divider/.test(String(el.className || '')) && !el.children.length && !(el.textContent || '').trim());
  function adjacentEntry(e, dir) {
    let sib = dir > 0 ? e.container.nextElementSibling : e.container.previousElementSibling;
    while (sib) {
      const x = entries.get(sib);
      if (x && !sib.classList.contains('ncs-removed')) return x;
      if (!x && !isQuietGap(sib)) return null;
      sib = dir > 0 ? sib.nextElementSibling : sib.previousElementSibling;
    }
    return null;
  }
  const groupable = (e) =>
    !!e && e.container.isConnected && e.view === 'stub' && !e.expanded && !e.groupOpen && !revealHidden &&
    !!e.decision && e.decision.state === 'hidden';
  function applyGroups() {
    const want = new Map();
    if (!revealHidden)
      for (const e of entries.values()) {
        if (want.has(e) || !groupable(e) || groupable(adjacentEntry(e, -1))) continue;
        const run = [e];
        for (let cur = adjacentEntry(e, 1); groupable(cur) && run.length < 50; cur = adjacentEntry(cur, 1)) run.push(cur);
        if (run.length < 2) continue;
        const kinds = {};
        for (const x of run) kinds[x.decision.kind] = (kinds[x.decision.kind] || 0) + 1;
        e.groupInfo = { members: run, n: run.length, kinds };
        run.forEach((x, i) => want.set(x, i ? 'member' : 'lead'));
      }
    for (const e of entries.values()) {
      const r = want.get(e) || '';
      const sig = r === 'lead' ? r + ':' + e.groupInfo.n + ':' + JSON.stringify(e.groupInfo.kinds) : r;
      if ((e.groupSig || '') === sig) continue;
      e.groupRole = r;
      e.groupSig = sig;
      if (!r) e.groupInfo = null;
      render(e);
    }
  }
  function syncGroupNote(e) {
    const c = e.container;
    const g = e.groupInfo;
    let note = c.querySelector(':scope > .ncs-note');
    const sig = 'group:' + g.n + ':' + JSON.stringify(g.kinds);
    if (note && note.getAttribute('data-sig') === sig) return;
    if (note) note.remove();
    if (e.noteId) linkDescribedBy(e, null);
    note = doc.createElement('div');
    note.id = 'ncs-n-' + e.id;
    note.className = 'ncs-note ncs-stub ncs-stub-group ncs-k-mine';
    note.setAttribute('data-ncs-ui', '1');
    note.setAttribute('data-sig', sig);
    const row = doc.createElement('div');
    row.className = 'ncs-note-row';
    const label = doc.createElement('span');
    label.className = 'ncs-note-label';
    label.appendChild(icon('eyeOff'));
    label.appendChild(doc.createTextNode(`연속 ${g.n}건 숨김`));
    row.appendChild(label);
    const sum = doc.createElement('span');
    sum.className = 'ncs-note-reason';
    sum.textContent = Object.keys(g.kinds)
      .map((k) => `${KIND_NAME[k] || k} ${g.kinds[k]}`)
      .join(' · ');
    row.appendChild(sum);
    const open = mkBtn('ncs-note-btn ncs-group-btn', '펼치기', '숨긴 글을 한 줄씩 다시 보여 줘요', () => {
      for (const x of g.members) {
        x.groupOpen = true;
        const kv = keyView.get(x.key);
        if (kv) kv.groupOpen = true;
      }
      applyGroups();
      const b = c.querySelector(':scope > .ncs-stub .ncs-why-btn');
      if (b) b.focus();
    }, 'chevDown');
    open.setAttribute('aria-expanded', 'false');
    open.setAttribute('aria-label', `숨긴 글 ${g.n}건 하나씩 펼치기`);
    row.appendChild(open);
    note.appendChild(row);
    note.title = `연속으로 숨긴 글 ${g.n}건 — ` + sum.textContent;
    c.insertBefore(note, c.firstChild);
    e.noteId = null;
    alignNote(e, note);
  }

  // ---- 아이콘(인라인 SVG — 네이버 페이지에서 외부 리소스를 불러오지 않는다) ----
  const ICON_PATHS = {
    eyeOff:
      '<path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.1A9.7 9.7 0 0 1 12 5c5 0 9 4.6 10 7-.4 1-1.2 2.3-2.4 3.5"/><path d="M6.1 6.1C4.1 7.5 2.7 9.5 2 12c1 2.4 5 7 10 7 1.6 0 3.1-.4 4.4-1.1"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="m5.7 5.7 12.6 12.6"/>',
    link:
      '<path d="M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1 1"/><path d="M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1-1"/>',
    alert:
      '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    gift:
      '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
    shield: '<path d="M12 3 5 6v6c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6z"/><path d="m9 12 2 2 4-4"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    dots: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
    chevDown: '<path d="m6 9 6 6 6-6"/>',
    share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.8 7.6-4.4"/><path d="m8.2 13.2 7.6 4.4"/>',
  };
  function icon(name) {
    const span = doc.createElement('span');
    span.className = 'ncs-ico';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      ICON_PATHS[name] +
      '</svg>';
    return span;
  }
  // 분류별 아이콘 — '제휴 링크'는 정보 표시(경고 아님), 'AI·저품질'만 경고 삼각형
  // '캠페인 의심'은 협찬 의심이므로 협찬 색을 쓰되 아이콘으로 구분(여러 사람이 같은 곳을 가리킴)
  const KIND_ICON = { campaign: 'share', sponsored: 'gift', affiliate: 'link', slop: 'alert', mine: 'eyeOff', blocked: 'ban' };

  function mkBtn(cls, text, title, fn, ico) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = cls;
    if (ico) b.appendChild(icon(ico));
    b.appendChild(doc.createTextNode(text));
    if (title) b.title = title;
    if (fn) b.addEventListener('click', stop(fn));
    return b;
  }

  // 제목 링크 → 카드 표시(배지·사유)를 설명으로 연결(aria-describedby). 네이버가 단 값은 보존한다.
  function linkDescribedBy(e, id) {
    const a = e.titleEl && e.titleEl.isConnected ? e.titleEl : (e.titleEl = titleAnchorOf(e));
    if (!a) return;
    const cur = (a.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && !/^ncs-n-/.test(x));
    if (id) cur.push(id);
    if (cur.length) a.setAttribute('aria-describedby', cur.join(' '));
    else a.removeAttribute('aria-describedby');
  }

  // 카드 위 표시: 배지(의심·정보) / 접힌 카드(stub) / 펼친 숨김 카드의 사유 막대
  function syncNote(e, d, view) {
    const c = e.container;
    let note = c.querySelector(':scope > .ncs-note');
    const type = d.state === 'badged' ? 'badge' : d.state === 'hidden' && view === 'stub' ? 'stub' : d.state === 'hidden' && view === 'expanded' ? 'bar' : '';
    // 캠페인 의심은 다른 글들의 판정이 모인 뒤 늦게 붙는다 — 카드 위 줄을 새로 끼우면 카드가 밀리므로
    // 작성자 줄 오른쪽(⋯ 왼쪽)에 겹쳐 띄우는 칩으로 단다(배치 영향 없음). 이유는 칩 아래 말풍선으로.
    const float = type === 'badge' && d.kind === 'campaign';
    c.classList.toggle('ncs-has-note', type === 'badge' && !float);
    if (!type) {
      if (note) note.remove();
      if (e.noteId) linkDescribedBy(e, null);
      e.noteId = null;
      return;
    }
    const sig = type + ':' + d.kind + ':' + (d.text || d.msg) + '|' + (d.reasons || []).join('|') + '|' + (e.expanded ? 1 : 0) + (revealHidden ? 1 : 0);
    if (note && note.getAttribute('data-sig') === sig) return;
    const wasOpen = !!(note && note.querySelector('.ncs-why:not([hidden])'));
    if (note) note.remove();
    const id = 'ncs-n-' + e.id;
    note = doc.createElement('div');
    note.id = id;
    note.className =
      'ncs-note ' + (type === 'badge' ? 'ncs-note-badge' : type === 'stub' ? 'ncs-stub' : 'ncs-note-hidden') + ' ncs-k-' + (d.kind || 'slop') +
      (float ? ' ncs-note-float' : '');
    note.setAttribute('data-ncs-ui', '1');
    note.setAttribute('data-sig', sig);
    const reasons = (d.reasons || []).filter(Boolean);
    const name = type === 'badge' ? d.text : KIND_NAME[d.kind] || d.msg;

    const row = doc.createElement('div');
    row.className = 'ncs-note-row';
    const label = doc.createElement('span');
    label.className = 'ncs-note-label';
    label.appendChild(icon(KIND_ICON[d.kind] || 'alert'));
    label.appendChild(doc.createTextNode(name));
    row.appendChild(label);
    if (type === 'stub') {
      const st = doc.createElement('span');
      st.className = 'ncs-note-msg';
      st.textContent = '숨겼어요';
      row.appendChild(st);
    }
    if (type === 'bar' && d.msg && d.msg !== name) {
      const msg = doc.createElement('span');
      msg.className = 'ncs-note-msg';
      msg.textContent = d.msg;
      row.appendChild(msg);
    }
    if (reasons[0]) {
      const r = doc.createElement('span');
      r.className = 'ncs-note-reason';
      r.textContent = reasons[0];
      row.appendChild(r);
    }
    // 자세히/이유: 근거 전체(쉬운 말)를 카드 안에 펼침 — 툴팁에 의존하지 않는다(키보드·터치)
    const whyId = id + '-why';
    const list = doc.createElement('ul');
    list.className = 'ncs-why';
    list.id = whyId;
    list.hidden = !wasOpen;
    for (const r of reasons) {
      const li = doc.createElement('li');
      li.textContent = r;
      list.appendChild(li);
    }
    if (d.detail) {
      const li = doc.createElement('li');
      li.className = 'ncs-note-detail';
      li.textContent = '판정 근거: ' + d.detail;
      list.appendChild(li);
    }
    const whyBtn = mkBtn('ncs-why-btn', type === 'stub' || float ? '이유' : '자세히', '', () => {
      list.hidden = !list.hidden;
      whyBtn.setAttribute('aria-expanded', list.hidden ? 'false' : 'true');
    });
    whyBtn.setAttribute('aria-expanded', list.hidden ? 'false' : 'true');
    whyBtn.setAttribute('aria-controls', whyId);
    row.appendChild(whyBtn);

    if (type === 'stub') {
      const open = mkBtn('ncs-note-btn ncs-expand-btn', '펼치기', '숨긴 글을 이유와 함께 흐리게 보여 줘요', () => {
        e.expanded = true;
        render(e);
        const btn = c.querySelector(':scope > .ncs-note .ncs-note-btn');
        if (btn) btn.focus();
      }, 'chevDown');
      open.setAttribute('aria-label', '숨긴 글 펼치기');
      row.appendChild(open);
    } else if (type === 'bar') {
      const acts = doc.createElement('span');
      acts.className = 'ncs-note-acts';
      if (d.kind === 'blocked') {
        acts.appendChild(mkBtn('ncs-note-btn', '차단 해제', e.blogId + ' 블로그 차단을 풀어요', () => setBlocked(e.blogId, false)));
      } else if (d.kind === 'mine') {
        acts.appendChild(mkBtn('ncs-note-btn', '숨김 취소', '내가 숨긴 표시를 풀어요', () => setFeedback(e, null)));
      } else {
        acts.appendChild(
          mkBtn('ncs-note-btn', '괜찮은 글이에요', '이 글은 앞으로 숨기지 않아요 (이 브라우저에만 저장)', () => setFeedback(e, 'good'), 'check')
        );
      }
      if (e.expanded && !revealHidden && e.view === 'stub') {
        acts.appendChild(
          mkBtn('ncs-note-sub', '접기', '다시 한 줄로 접어요', () => {
            e.expanded = false;
            render(e);
            const b = c.querySelector(':scope > .ncs-note .ncs-expand-btn');
            if (b) b.focus();
          })
        );
      }
      row.appendChild(acts);
    }
    note.appendChild(row);
    note.appendChild(list);
    note.title = [name + (d.msg && d.msg !== name ? ' — ' + d.msg : ''), d.detail].filter(Boolean).join(' — ');
    c.insertBefore(note, c.firstChild);
    e.noteId = id;
    linkDescribedBy(e, id);
    alignNote(e, note);
  }
  // 네이버 카드는 안쪽 요소가 좌우 여백을 갖는 경우가 많다(모바일). 표시 줄을 제목과 같은 들여쓰기에 맞춘다.
  // 들여쓰기는 카드를 처음 잡을 때 한 번에 재 둔 값(measure)을 쓴다 — 판정마다 레이아웃을 읽지 않는다.
  function alignNote(e, note) {
    if (e.inset) {
      note.style.setProperty('--ncs-inset-l', e.inset + 'px');
      note.style.setProperty('--ncs-inset-r', e.inset + 'px');
    }
  }
  /** 새로 잡은 카드들의 화면 안 여부·제목 들여쓰기를 한 번에 잰다(쓰기 전에 읽기만 — 레이아웃 1회) */
  function measure(list) {
    const vh = root.innerHeight || 0;
    for (const e of list) {
      const c = e.container;
      if (!c.getBoundingClientRect) continue;
      const r = c.getBoundingClientRect();
      e.inView = r.height > 0 && r.bottom > 0 && r.top < vh;
      // 표시 줄 들여쓰기도 여기서(쓰기 전에) 한 번에 잰다 — 판정마다 렌더 중에 재면 매번 강제 레이아웃이 된다
      if (r.width) e.inset = insetOf(e);
    }
  }
  /** 카드 안 이 글 링크들 중 가장 왼쪽 들여쓰기(제목·본문 미리보기 줄) — 표시 줄을 같은 선에 맞춘다 */
  function insetOf(e) {
    const c = e.container;
    if (!c.getBoundingClientRect) return 0;
    const r = c.getBoundingClientRect();
    if (!r.width) return null; // 아직 그려지지 않음 — 다음 기회에
    let best = null;
    c.querySelectorAll('a[href*="blog.naver.com"]').forEach((a) => {
      if (a.closest('[data-ncs-ui]')) return;
      const p = parseBlogHref(a.getAttribute('href') || '');
      if (!p || p.blogId !== e.blogId || p.logNo !== e.logNo) return;
      const ar = a.getBoundingClientRect();
      if (!ar.width) return;
      const off = Math.round(ar.left - r.left);
      if (off >= 0 && (best === null || off < best)) best = off;
    });
    return best === null ? null : Math.min(48, best);
  }
  const stop = (fn) => (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    fn(ev);
  };

  // ------------------------------------------------------------ 피드백·차단
  async function setFeedback(post, label) {
    const key = post.blogId + '/' + post.logNo;
    if (label) {
      const v = verdicts.get(key);
      const rec = {
        label,
        at: Date.now(),
        blogId: post.blogId,
        logNo: post.logNo,
        title: cleanTitle((v && v.title) || post.title || '').slice(0, 80),
        query: getQuery().slice(0, 60),
        v: NCS.VERSION,
        verdict: v
          ? {
              sponsored: !!(v.sp && v.sp.sponsored),
              score: v.sl ? v.sl.score : null,
              sig:
                v.sl && v.sl.signals
                  ? v.sl.signals.filter((s) => s.pts > 0).slice(0, 3).map((s) => s.id)
                  : [],
            }
          : null,
      };
      fbMap[key] = rec;
      let ok = await localSet({ [FB_PREFIX + key]: rec });
      if (!ok) {
        // 쿼터 초과 가능성 — 백그라운드에 캐시 정리를 요청하고 1회 재시도
        await bgSend({ type: 'NCS_PRUNE_STORAGE' });
        ok = await localSet({ [FB_PREFIX + key]: rec });
        if (!ok) log('피드백 저장 실패(저장 공간 부족?) — 이 페이지에서는 메모리로만 유지');
      }
    } else {
      delete fbMap[key];
      await localRemove(FB_PREFIX + key);
    }
    renderKey(key);
    updatePill();
    sendTabStats();
  }

  async function setBlocked(blogId, blocked) {
    const list = new Set(S.blockBlogs || []);
    if (blocked) list.add(blogId);
    else list.delete(blogId);
    S.blockBlogs = [...list];
    if (hasChrome && chrome.storage)
      chrome.storage.sync.set({ blockBlogs: S.blockBlogs }, () => void chrome.runtime.lastError);
    for (const e of entries.values()) if (e.blogId === blogId) render(e);
    applyGroups();
    updatePill();
    sendTabStats();
  }

  const vKey = (e) => `ncs:v${NCS.VERSION}:${e.blogId}:${e.logNo}`;
  function loadStoredFor(list) {
    // 이 페이지 글들의 피드백과 캐시된 판정만 한 번에 읽는다(예전에는 매 페이지마다 저장소
    // 전체를 읽었다). 캐시 적중 글은 백그라운드 왕복 없이 바로 그린다 — 재검색 즉시 반영.
    const keys = [...new Set(list.flatMap((e) => [FB_PREFIX + e.key, vKey(e)]))];
    const ttl = (S.cacheTtlHours || 168) * 3600e3;
    return storageGet('local', keys).then((o) => {
      for (const e of list) {
        const fb = o[FB_PREFIX + e.key];
        if (fb) fbMap[e.key] = fb;
        const v = o[vKey(e)];
        if (v && v.t && Date.now() - v.t < ttl && !verdicts.has(e.key)) verdicts.set(e.key, v);
      }
    });
  }

  // ------------------------------------------------------------ 카드별 '⋯' 메뉴
  // 숨기기 / 괜찮은 글 / 블로그 차단 — 분류는 고르지 않는다(자동 판정이 따로 함).
  // 카드마다 탭 정지는 '⋯' 버튼 하나. 메뉴는 WAI-ARIA menu 패턴(화살표·Home/End·Esc).
  const FB_BUTTONS = [
    { label: 'hide', text: '숨기기', icon: 'eyeOff', tip: '이 글 숨기기 (다시 누르면 취소)' },
    { label: 'good', text: '괜찮은 글', icon: 'check', tip: '괜찮은 글 — 앞으로 숨기거나 표시하지 않아요 (다시 누르면 취소)' },
  ];
  const fbActive = (cur, label) => (label === 'hide' ? isHideLabel(cur) : cur === label);
  let openMenu = null; // { wrap, btn, menu, byKey }
  function closeMenu(focusBtn) {
    if (!openMenu) return;
    const m = openMenu;
    openMenu = null;
    m.menu.hidden = true;
    m.btn.setAttribute('aria-expanded', 'false');
    m.wrap.classList.remove('ncs-open');
    root.removeEventListener('scroll', onScrollClose, true);
    root.removeEventListener('resize', onScrollClose);
    doc.removeEventListener('pointerdown', onOutside, true);
    if (focusBtn && m.btn.isConnected) m.btn.focus();
  }
  function onScrollClose() {
    closeMenu(false);
  }
  function onOutside(ev) {
    if (openMenu && !openMenu.wrap.contains(ev.target)) closeMenu(false);
  }
  function placeMenu(btn, menu) {
    // 카드가 overflow로 메뉴를 자르지 않게 화면 고정 좌표로 띄운다(열린 동안 스크롤하면 닫힘)
    if (!btn.getBoundingClientRect) return;
    const r = btn.getBoundingClientRect();
    if (!r.width) return;
    const vw = root.innerWidth || doc.documentElement.clientWidth || 0;
    const vh = root.innerHeight || doc.documentElement.clientHeight || 0;
    menu.style.position = 'fixed';
    menu.style.right = Math.max(8, Math.round(vw - r.right)) + 'px';
    menu.style.left = 'auto';
    const below = r.bottom + 4;
    const h = 132;
    if (vh && below + h > vh && r.top > h + 8) {
      menu.style.top = 'auto';
      menu.style.bottom = Math.round(vh - r.top + 4) + 'px';
    } else {
      menu.style.top = Math.round(below) + 'px';
      menu.style.bottom = 'auto';
    }
  }
  function menuItems(menu) {
    return [...menu.querySelectorAll('[role^="menuitem"]')];
  }
  function openMenuFor(wrap, btn, menu, focus) {
    if (openMenu && openMenu.menu === menu) return;
    closeMenu(false);
    openMenu = { wrap, btn, menu };
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    wrap.classList.add('ncs-open');
    placeMenu(btn, menu);
    root.addEventListener('scroll', onScrollClose, true);
    root.addEventListener('resize', onScrollClose);
    doc.addEventListener('pointerdown', onOutside, true);
    const items = menuItems(menu);
    if (focus === 'first' && items[0]) items[0].focus();
    else if (focus === 'last' && items.length) items[items.length - 1].focus();
  }

  function makeFbChips(e) {
    const key = e.key;
    const wrap = doc.createElement('span');
    wrap.className = 'ncs-fb';
    wrap.setAttribute('data-ncs-ui', '1');
    const menuId = 'ncs-m-' + e.id;
    const more = doc.createElement('button');
    more.type = 'button';
    more.className = 'ncs-more';
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.setAttribute('aria-controls', menuId);
    more.setAttribute('aria-label', '클린 검색 메뉴 — 이 글 숨기기·괜찮은 글·블로그 차단');
    more.title = '클린 검색: 이 글 숨기기·괜찮은 글·블로그 차단';
    more.appendChild(icon('dots'));
    const menu = doc.createElement('div');
    menu.className = 'ncs-menu';
    menu.id = menuId;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '클린 검색 — 이 글 표시');
    menu.hidden = true;

    const btns = {};
    const afterAction = (byKeyboard) => {
      closeMenu(false);
      // 카드가 사라졌으면 키보드 포커스를 되돌리기 안내로 옮긴다(포커스 유실 방지)
      if (byKeyboard) {
        if (more.isConnected && more.offsetParent !== null) more.focus();
        else if (pill && !pill.hidden) {
          const b = pill.querySelector('.ncs-pill-btn');
          if (b) b.focus();
        }
      }
    };
    for (const spec of FB_BUTTONS) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'ncs-fb-btn ncs-fb-' + spec.label;
      b.setAttribute('role', 'menuitemcheckbox');
      b.tabIndex = -1;
      b.appendChild(icon(spec.icon));
      b.appendChild(doc.createTextNode(spec.text));
      b.title = spec.tip;
      b.addEventListener(
        'click',
        stop((ev) => {
          const byKeyboard = ev && ev.detail === 0;
          const cur = fbMap[key] && fbMap[key].label;
          const before = e.decision && e.decision.state;
          const next = fbActive(cur, spec.label) ? null : spec.label;
          setFeedback(e, next).then(() => {
            const undo = () => setFeedback(e, cur || null);
            if (next === 'hide' && decide(e).state === 'hidden') toast('이 글을 숨겼어요', '되돌리기', undo);
            else if (next === 'good' && (before === 'hidden' || before === 'badged'))
              toast('괜찮은 글로 표시했어요', '되돌리기', undo);
            afterAction(byKeyboard);
          });
        })
      );
      btns[spec.label] = b;
      menu.appendChild(b);
    }
    const sep = doc.createElement('div');
    sep.className = 'ncs-menu-sep';
    sep.setAttribute('role', 'separator');
    menu.appendChild(sep);
    const blockBtn = doc.createElement('button');
    blockBtn.type = 'button';
    blockBtn.className = 'ncs-fb-btn ncs-fb-block';
    blockBtn.setAttribute('role', 'menuitem');
    blockBtn.tabIndex = -1;
    blockBtn.appendChild(icon('ban'));
    blockBtn.appendChild(doc.createTextNode('블로그 차단'));
    blockBtn.title = '이 블로그(' + e.blogId + ')의 글을 모두 숨겨요 — 해제는 팝업이나 설정에서';
    blockBtn.addEventListener(
      'click',
      stop((ev) => {
        const byKeyboard = ev && ev.detail === 0;
        setBlocked(e.blogId, true);
        toast('블로그를 차단했어요', '되돌리기', () => setBlocked(e.blogId, false));
        afterAction(byKeyboard);
      })
    );
    menu.appendChild(blockBtn);

    more.addEventListener(
      'click',
      stop((ev) => {
        if (openMenu && openMenu.menu === menu) return closeMenu(false);
        openMenuFor(wrap, more, menu, ev && ev.detail === 0 ? 'first' : null);
      })
    );
    more.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        openMenuFor(wrap, more, menu, ev.key === 'ArrowDown' ? 'first' : 'last');
        const items = menuItems(menu);
        if (items.length) (ev.key === 'ArrowDown' ? items[0] : items[items.length - 1]).focus();
      }
    });
    menu.addEventListener('keydown', (ev) => {
      const items = menuItems(menu);
      const i = items.indexOf(doc.activeElement);
      let n = -1;
      if (ev.key === 'ArrowDown') n = (i + 1) % items.length;
      else if (ev.key === 'ArrowUp') n = (i - 1 + items.length) % items.length;
      else if (ev.key === 'Home') n = 0;
      else if (ev.key === 'End') n = items.length - 1;
      else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        return closeMenu(true);
      } else if (ev.key === 'Tab') return closeMenu(false);
      if (n >= 0) {
        ev.preventDefault();
        items[n].focus();
      }
    });
    wrap.append(more, menu);

    const refresh = () => {
      const cur = fbMap[key] && fbMap[key].label;
      for (const l in btns) {
        const on = fbActive(cur, l);
        btns[l].classList.toggle('ncs-on', on);
        btns[l].setAttribute('aria-checked', on ? 'true' : 'false');
      }
    };
    // 재렌더로 떨어져 나간 옛 칩의 갱신 함수는 청소하면서 등록
    const arr = (chipRefreshers.get(key) || []).filter((r) => r.wrap.isConnected);
    arr.push({ wrap, fn: refresh });
    chipRefreshers.set(key, arr);
    refresh();
    return wrap;
  }
  function attachFbChips(e) {
    const c = e.container;
    if (c.querySelector(':scope > .ncs-fb')) return;
    c.classList.add('ncs-fb-host');
    c.appendChild(makeFbChips(e));
  }

  // ------------------------------------------------------------ 페이지 요약(글 N건 숨김 · 광고 M곳)
  // 숫자 규칙(팝업·툴바 배지와 같음): 글 = 숨긴 블로그 글(자동·직접·차단, 글당 1회), 광고 = 숨긴 광고 영역 수.
  function summaryText(st) {
    const posts = st.posts || 0;
    const ads = st.ads || 0;
    if (posts && ads) return `글 ${posts}건 숨김 · 광고 ${ads}곳`;
    if (posts) return `글 ${posts}건 숨김`;
    if (ads) return `광고 ${ads}곳 숨김`;
    return '숨긴 글 없음';
  }
  let pill = null;
  let toastTimer = null;
  let miniTimer = null;
  const PILL_MINI_MS = 6000;
  function ensurePill() {
    if (pill && pill.isConnected) return pill;
    pill = doc.createElement('div');
    pill.className = 'ncs-pill';
    pill.setAttribute('data-ncs-ui', '1');
    const logo = icon('shield');
    logo.classList.add('ncs-pill-logo');
    const text = doc.createElement('span');
    text.className = 'ncs-pill-text';
    const count = doc.createElement('span');
    count.className = 'ncs-pill-count';
    count.setAttribute('aria-hidden', 'true');
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ncs-pill-btn';
    const x = doc.createElement('button');
    x.type = 'button';
    x.className = 'ncs-pill-x';
    x.setAttribute('aria-label', '이 페이지에서 닫기');
    x.title = '이 페이지에서 닫기';
    x.appendChild(icon('close'));
    // 작게 접힌 상태(아이콘 + 숫자)에서 다시 펼치는 버튼 — 접힌 동안에만 보인다
    const expand = doc.createElement('button');
    expand.type = 'button';
    expand.className = 'ncs-pill-expand';
    pill.append(logo, text, count, btn, x, expand);
    x.addEventListener(
      'click',
      stop(() => {
        pillDismissed = true;
        clearTimeout(toastTimer);
        toastTimer = null;
        pill.hidden = true;
      })
    );
    expand.addEventListener(
      'click',
      stop(() => {
        setMini(false);
        armMini();
        btn.focus();
      })
    );
    pill.addEventListener('mouseenter', () => {
      setMini(false);
      clearTimeout(miniTimer);
    });
    pill.addEventListener('mouseleave', armMini);
    pill.addEventListener('focusin', () => {
      if (pill.classList.contains('ncs-pill-mini') && doc.activeElement === expand) return;
      setMini(false);
      clearTimeout(miniTimer);
    });
    pill.addEventListener('focusout', armMini);
    (doc.body || doc.documentElement).appendChild(pill);
    return pill;
  }
  function setMini(on) {
    if (!pill) return;
    pill.classList.toggle('ncs-pill-mini', !!on);
  }
  function armMini() {
    clearTimeout(miniTimer);
    miniTimer = setTimeout(() => {
      miniTimer = null;
      if (!pill || pill.hidden || toastTimer || revealHidden) return;
      if (activeHint && activeHint.spec.id === 'pill') return;
      if (pill.contains(doc.activeElement) || (pill.matches && pill.matches(':hover'))) return;
      setMini(true);
    }, PILL_MINI_MS);
  }

  // ------------------------------------------------------------ 처음 한 번 안내(기능마다 1회)
  // 온보딩 화면 대신, 기능이 처음 화면에 나타났을 때 그 자리를 한 번 강조하고 한 줄로 알려 준다.
  // 한 번에 하나씩만 띄우고, 본 기능은 chrome.storage.local('ncs:hints')에 적어 다시 띄우지 않는다.
  const HINT_KEY = 'ncs:hints';
  const HINT_DELAY_MS = 900; // 화면이 자리 잡은 뒤에
  const HINT_SEEN_MS = 1500; // 이만큼 보였으면 본 것으로 친다(바로 스크롤해 지나치면 다음에 다시)
  const HINT_LIFE_MS = 10000;
  let hintSeen = null; // 저장소에서 읽기 전에는 띄우지 않는다
  let activeHint = null;
  function onScreen(el) {
    if (!el || !el.isConnected || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    const vh = root.innerHeight || 0;
    return r.width > 0 && r.height > 0 && r.top >= 56 && r.bottom <= vh - 56;
  }
  const firstOnScreen = (sel) => [...doc.querySelectorAll(sel)].find(onScreen) || null;
  const HINTS = [
    {
      id: 'menu',
      text: '⋯ 을 누르면 이 글을 숨기거나, 괜찮은 글로 표시하거나, 블로그를 차단할 수 있어요',
      align: 'right',
      find() {
        for (const e of entries.values()) {
          const st = e.decision && e.decision.state;
          if (st !== 'shown' && st !== 'badged') continue;
          const b = e.container.querySelector(':scope > .ncs-fb .ncs-more');
          if (b && onScreen(b)) return b;
        }
        return null;
      },
    },
    {
      id: 'badge',
      text: "의심되는 글에는 숨기지 않고 표시만 붙여요. '자세히'에서 근거를 볼 수 있어요",
      align: 'left',
      find: () => firstOnScreen('.ncs-note-badge .ncs-why-btn'),
    },
    {
      id: 'stub',
      text: '숨긴 글은 한 줄로 접어 둬요. 여기서 이유를 보거나 다시 펼칠 수 있어요',
      align: 'left',
      find: () => firstOnScreen('.ncs-stub button'),
    },
    {
      id: 'pill',
      text: "이 페이지에서 숨긴 글 수예요. '보기'를 누르면 숨긴 글을 한꺼번에 볼 수 있어요",
      align: 'left',
      above: true,
      find: () => (pill && !pill.hidden && !toastTimer && consentOk && pill.getBoundingClientRect && pill.getBoundingClientRect().width > 0 ? pill : null),
    },
  ];
  function markHintSeen(id) {
    if (!hintSeen || hintSeen[id]) return;
    hintSeen[id] = 1;
    localSet({ [HINT_KEY]: hintSeen });
  }
  function placeHint() {
    const h = activeHint;
    if (!h) return;
    h.raf = 0;
    const r = h.target.isConnected && h.target.getBoundingClientRect ? h.target.getBoundingClientRect() : null;
    const vw = root.innerWidth || doc.documentElement.clientWidth || 0;
    const vh = root.innerHeight || doc.documentElement.clientHeight || 0;
    if (!r || !r.width || r.bottom < 0 || r.top > vh) return endHint(false);
    const el = h.el;
    const bw = el.offsetWidth || 260;
    const bh = el.offsetHeight || 48;
    const above = !!h.spec.above || r.bottom + 10 + bh > vh;
    el.classList.toggle('ncs-hint-above', above);
    el.style.top = Math.round(above ? r.top - 10 - bh : r.bottom + 10) + 'px';
    const mid = r.left + r.width / 2;
    let arrow;
    if (h.spec.align === 'right') {
      const right = Math.max(8, Math.round(vw - r.right - 8));
      el.style.right = right + 'px';
      el.style.left = 'auto';
      arrow = bw - (vw - right - mid);
    } else {
      const left = Math.max(8, Math.min(Math.round(r.left - 8), Math.max(8, vw - bw - 8)));
      el.style.left = left + 'px';
      el.style.right = 'auto';
      arrow = mid - left;
    }
    el.style.setProperty('--ncs-hint-arrow', Math.max(14, Math.min(bw - 14, Math.round(arrow))) + 'px');
  }
  function onHintMove() {
    if (activeHint && !activeHint.raf) activeHint.raf = (root.requestAnimationFrame || setTimeout)(placeHint, 16);
  }
  function endHint(seen) {
    const h = activeHint;
    if (!h) return;
    activeHint = null;
    clearTimeout(h.seenTimer);
    clearTimeout(h.lifeTimer);
    if (seen) markHintSeen(h.spec.id);
    h.target.classList.remove('ncs-hint-on');
    h.target.removeEventListener('pointerdown', h.onTarget, true);
    h.target.removeEventListener('click', h.onTarget, true);
    root.removeEventListener('scroll', onHintMove, true);
    root.removeEventListener('resize', onHintMove);
    doc.removeEventListener('keydown', h.onKey, true);
    h.el.remove();
    if (h.spec.id === 'pill') armMini();
    if (!dead) scheduleHint();
  }
  function showHint(spec, target) {
    const el = doc.createElement('div');
    el.className = 'ncs-hint';
    el.setAttribute('data-ncs-ui', '1');
    el.setAttribute('role', 'status');
    const logo = icon('shield');
    logo.classList.add('ncs-hint-logo');
    const text = doc.createElement('span');
    text.className = 'ncs-hint-text';
    text.textContent = spec.text;
    const ok = doc.createElement('button');
    ok.type = 'button';
    ok.className = 'ncs-hint-ok';
    ok.textContent = '확인';
    el.append(logo, text, ok);
    const h = { spec, target, el, raf: 0 };
    h.onTarget = () => endHint(true);
    h.onKey = (ev) => {
      if (ev.key === 'Escape') endHint(true);
    };
    ok.addEventListener('click', stop(() => endHint(true)));
    activeHint = h;
    if (spec.id === 'pill') {
      setMini(false);
      clearTimeout(miniTimer);
    }
    target.classList.add('ncs-hint-on');
    (doc.body || doc.documentElement).appendChild(el);
    target.addEventListener('pointerdown', h.onTarget, true);
    target.addEventListener('click', h.onTarget, true);
    root.addEventListener('scroll', onHintMove, true);
    root.addEventListener('resize', onHintMove);
    doc.addEventListener('keydown', h.onKey, true);
    placeHint();
    if (activeHint !== h) return;
    h.seenTimer = setTimeout(() => markHintSeen(spec.id), HINT_SEEN_MS);
    h.lifeTimer = setTimeout(() => endHint(true), HINT_LIFE_MS);
  }
  function hintsLeft() {
    return !!hintSeen && HINTS.some((s) => !hintSeen[s.id]);
  }
  let hintTimer = null;
  function runHint() {
    hintTimer = null;
    if (dead || !consentOk || !S.enabled || activeHint || openMenu || revealHidden || !hintsLeft()) return;
    if (doc.visibilityState === 'hidden') return;
    for (const spec of HINTS) {
      if (hintSeen[spec.id]) continue;
      const target = spec.find();
      if (target) return showHint(spec, target);
    }
  }
  function scheduleHint() {
    if (!hasChrome || activeHint || !hintsLeft()) return;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(runHint, HINT_DELAY_MS);
  }
  // 아직 안 본 안내가 남아 있으면, 스크롤이 멈췄을 때 그 기능이 화면에 들어왔는지 다시 본다
  root.addEventListener('scroll', () => !activeHint && hintsLeft() && scheduleHint(), { passive: true });

  // ---- 스크린리더 알림: 페이지 판정이 끝났을 때 한 번(숫자가 바뀌었을 때만), 되돌리기 안내는 즉시 ----
  let live = null;
  let lastAnnounced = '';
  function announce(text) {
    if (!text || !doc.body) return;
    if (!live || !live.isConnected) {
      live = doc.createElement('div');
      live.className = 'ncs-live';
      live.setAttribute('data-ncs-ui', '1');
      live.setAttribute('aria-live', 'polite');
      live.setAttribute('aria-atomic', 'true');
      doc.body.appendChild(live);
    }
    live.textContent = '';
    setTimeout(() => {
      if (live) live.textContent = text;
    }, 50);
  }
  const announceSummary = debounce(() => {
    if (dead || !consentOk || !S.enabled) return;
    if (pendingCount() > 0) return;
    const st = computeTabStats();
    if (!st.posts) return;
    const text = '클린 검색: ' + summaryText(st);
    if (text === lastAnnounced) return;
    lastAnnounced = text;
    announce(text);
  }, 1500);

  function showConsentPill() {
    // 동의 전: 페이지 내용은 읽지 않고, 설정 화면(고지·동의)으로 가는 안내만 띄운다
    if (!S.enabled || pillDismissed || !hasChrome) {
      if (pill) pill.hidden = true;
      return;
    }
    const p = ensurePill();
    p.hidden = false;
    p.classList.remove('ncs-pill-toast');
    setMini(false);
    p.title = '클린 검색 — 어떤 정보를 다루는지 한 번 확인하고 동의하면 필터가 켜져요';
    p.querySelector('.ncs-pill-text').textContent = '클린 검색을 시작하려면 확인이 필요해요';
    p.querySelector('.ncs-pill-count').textContent = '';
    const btn = p.querySelector('.ncs-pill-btn');
    btn.textContent = '시작하기';
    btn.onclick = stop(() => bgSend({ type: 'NCS_OPEN_OPTIONS' }));
  }
  function updatePill() {
    if (!consentOk) return showConsentPill();
    scheduleHint();
    if (toastTimer) return; // 되돌리기 안내 중에는 유지
    const st = S.enabled ? computeTabStats() : { posts: 0 };
    const n = st.posts || 0;
    if (!n || S.showPageSummary === false || pillDismissed) {
      if (pill) pill.hidden = true;
      return;
    }
    const p = ensurePill();
    const wasHidden = p.hidden;
    p.hidden = false;
    p.classList.remove('ncs-pill-toast');
    const parts = [];
    if (st.sponsored) parts.push(`협찬·체험단 ${st.sponsored}`);
    if (st.affiliate) parts.push(`제휴 링크 ${st.affiliate}`);
    if (st.slop) parts.push(`AI·저품질 ${st.slop}`);
    if (st.mine) parts.push(`내가 숨김 ${st.mine}`);
    if (st.blocked) parts.push(`차단 블로그 ${st.blocked}`);
    p.title = '클린 검색 — ' + parts.join(' · ') + (st.ads ? ` (네이버 광고 ${st.ads}곳 별도)` : '');
    const text = summaryText(st);
    p.querySelector('.ncs-pill-text').textContent = text;
    p.querySelector('.ncs-pill-count').textContent = String(n);
    const ex = p.querySelector('.ncs-pill-expand');
    ex.setAttribute('aria-label', '클린 검색 요약 펼치기 — ' + text);
    ex.title = text;
    const btn = p.querySelector('.ncs-pill-btn');
    btn.textContent = revealHidden ? '다시 숨기기' : '보기';
    btn.setAttribute('aria-pressed', revealHidden ? 'true' : 'false');
    btn.title = revealHidden ? '숨긴 글을 다시 감춰요' : '숨긴 글을 이유와 함께 흐리게 보여 줘요 (이 페이지에서만)';
    btn.onclick = stop(() => setReveal(!revealHidden));
    if (wasHidden || !miniTimer) {
      if (!p.classList.contains('ncs-pill-mini')) armMini();
    }
    announceSummary();
  }
  function toast(text, actionText, action) {
    if (S.showPageSummary === false) return announce(text);
    const p = ensurePill();
    p.hidden = false;
    setMini(false);
    p.classList.add('ncs-pill-toast');
    p.title = '';
    p.querySelector('.ncs-pill-text').textContent = text;
    p.querySelector('.ncs-pill-count').textContent = '';
    const btn = p.querySelector('.ncs-pill-btn');
    btn.textContent = actionText;
    btn.removeAttribute('aria-pressed');
    btn.title = '';
    btn.onclick = stop(() => {
      clearTimeout(toastTimer);
      toastTimer = null;
      action();
      updatePill();
    });
    announce(text);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      updatePill();
    }, 6000);
  }
  function setReveal(on) {
    revealHidden = !!on;
    if (!revealHidden) for (const e of entries.values()) e.expanded = false;
    renderAll();
  }

  // ------------------------------------------------------------ 판정 요청
  // 우선순위: ① 화면 근처에 들어온 카드(IntersectionObserver) 먼저 ② 나머지는 백그라운드에서
  // DOM 순서로 조금씩(sweep) — 가로 캐러셀 속 가려진 카드·백그라운드 탭(IO가 돌지 않음)도 판정되게 한다.
  // v1.1: 통합검색의 블로그 영역은 첫 화면보다 한참 아래(실측 y≈3,500px)라 IO 여유(2화면) 밖이고,
  //   sweep 동시 2건으로는 10장에 2~2.6초가 걸려 스크롤해 내려가면 카드가 눈앞에서 사라졌다.
  //   → 처음 화면에 있던 카드 중 앞쪽 SWEEP_PREFETCH장은 동시 SWEEP_VISIBLE건으로 미리 판정.
  //   무한 스크롤로 뒤에 붙는 카드는 sweep하지 않고 화면에 다가올 때(IO)만 판정한다(받아 오는 양 상한).
  const SWEEP_VISIBLE = 6;
  const SWEEP_HIDDEN = 6;
  const SWEEP_PREFETCH = 16;
  const PREFETCH_WINDOW_MS = 3000;
  const prefetchKeys = new Set();
  let startedAt = Date.now();
  const io =
    typeof root.IntersectionObserver === 'function'
      ? new root.IntersectionObserver(
          (list) => {
            for (const it of list) {
              if (!it.isIntersecting) continue;
              io.unobserve(it.target);
              const e = entries.get(it.target);
              if (e) requestVerdict(e);
            }
          },
          { rootMargin: '200% 100% 200% 100%' }
        )
      : null;

  let inflight = 0;
  const retries = new Map(); // 글 → 전송 실패 재시도 횟수
  function wantsVerdict() {
    return S.enabled && (S.filterSponsored || S.filterAffiliate || S.filterSlop);
  }
  function pendingCount() {
    let n = 0;
    for (const k of requested) if (!verdicts.has(k) && !failed.has(k)) n += 1;
    return n;
  }
  function requestVerdict(e) {
    if (!wantsVerdict() || dead) return;
    if (verdicts.has(e.key) || failed.has(e.key)) return render(e);
    if (requested.has(e.key)) return;
    if (requested.size >= (S.maxChecksPerPage || 150)) {
      log('페이지 검사 상한 도달, 건너뜀:', e.key);
      return;
    }
    requested.add(e.key);
    inflight += 1;
    for (const x of byKey.get(e.key) || [e]) x.container.setAttribute('data-ncs-state', 'pending');
    sendTabStats(); // 검사 중 건수가 바뀜 — 팝업이 듣는다
    const fbReady = e.fbReady || Promise.resolve();
    bgSend({ type: 'NCS_JUDGE', blogId: e.blogId, logNo: e.logNo, titleHint: e.title }).then(
      async (resp) => {
        inflight = Math.max(0, inflight - 1);
        if (dead) return;
        if (resp && resp.needsLocalParse) resp = localJudge(e, resp);
        await fbReady;
        if (!resp) {
          // 전송 실패(서비스 워커 재시작·확장 갱신 등) — 잠시 뒤 최대 2회 재시도
          const n = (retries.get(e.key) || 0) + 1;
          retries.set(e.key, n);
          requested.delete(e.key);
          if (n <= 2) {
            setTimeout(() => requestVerdict(e), n * 1500);
            return;
          }
        }
        if (!resp || !resp.ok || !resp.verdict) {
          failed.add(e.key);
          for (const x of byKey.get(e.key) || []) x.container.setAttribute('data-ncs-state', 'error');
          log('판정 실패:', e.key, resp && resp.error);
          sendTabStats();
          pumpSweep();
          return;
        }
        verdicts.set(e.key, resp.verdict);
        refreshCampaign();
        log(resp.fresh ? '판정:' : '캐시 사용:', e.key, resp.verdict);
        renderKey(e.key);
        updatePill();
        sendTabStats();
        pumpSweep();
      }
    );
  }
  // 화면 근처 요청이 끝나 한가해지면 남은 카드를 DOM 순서로 몇 개씩 요청
  let sweepTimer = null;
  function pumpSweep() {
    clearTimeout(sweepTimer);
    sweepTimer = setTimeout(() => {
      if (!wantsVerdict() || dead) return;
      const limit = doc.visibilityState === 'hidden' ? SWEEP_HIDDEN : SWEEP_VISIBLE;
      for (const e of entries.values()) {
        if (inflight >= limit) break;
        if (!e.container.isConnected || !e.stored) continue;
        if (!e.prefetch) continue; // 무한 스크롤로 붙은 카드는 화면에 다가올 때(IO)만
        if (verdicts.has(e.key) || failed.has(e.key) || requested.has(e.key)) continue;
        if (io) io.unobserve(e.container);
        requestVerdict(e);
      }
    }, 120);
  }

  // 오프스크린 문서를 쓸 수 없는 환경 — 원문을 받아 여기서 파싱·판정(구 경로)
  function localJudge(e, resp) {
    try {
      const post = NCS.extractPost(resp.html);
      if (!post.title) post.title = e.title;
      let rss = resp.rssStats || null;
      let newRss = null;
      if (!rss && resp.rssXml) {
        const items = NCS.parseRss(resp.rssXml);
        rss = newRss = items ? NCS.rssStats(items) : null;
      }
      const verdict = NCS.judgePost(post, rss);
      bgSend({ type: 'NCS_STORE_VERDICT', key: resp.key, verdict, blogId: e.blogId, rssStats: newRss });
      return { ok: true, verdict, fresh: true };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  // ------------------------------------------------------------ 통계
  // 누적 통계: 이 페이지에서 글당 1회만 보낸다(delta). keys를 함께 보내 백그라운드가 페이지·탭을
  // 넘어 같은 글을 하루 한 번만 세게 한다(재검색할 때마다 누적되던 문제).
  let pendingDelta = {};
  let pendingKeys = {};
  const flushDelta = debounce(() => {
    const d = pendingDelta;
    const k = pendingKeys;
    pendingDelta = {};
    pendingKeys = {};
    if (Object.keys(d).length) bgSend({ type: 'NCS_STATS_DELTA', delta: d, keys: k });
  }, 1500);
  function countOnce(kind, key) {
    // 숨김 사유가 바뀌어도(슬롭→내가 숨김→차단) 글 하나는 한 번만 센다
    const k = (kind === 'badged' || kind === 'ads' ? kind : 'hidden') + ':' + key;
    if (counted.has(k)) return;
    counted.add(k);
    pendingDelta[kind] = (pendingDelta[kind] || 0) + 1;
    (pendingKeys[kind] = pendingKeys[kind] || []).push(key);
    flushDelta();
  }
  let statsCache = null;
  function computeTabStats() {
    if (!statsDirty && statsCache) return { ...statsCache, checked: verdicts.size };
    const s = { ads: 0, sponsored: 0, affiliate: 0, slop: 0, mine: 0, blocked: 0, badged: 0, campaign: 0, posts: 0, checked: verdicts.size };
    for (const el of adEls) if (el.isConnected) s.ads += 1;
    const seen = new Set();
    for (const e of entries.values()) {
      if (!e.decision || seen.has(e.key) || !e.container.isConnected) continue;
      seen.add(e.key);
      if (e.decision.state === 'hidden') {
        s[e.decision.kind] = (s[e.decision.kind] || 0) + 1;
        // 숫자 규칙(팝업과 같음): 글 N = 협찬 + 제휴 + AI·저품질 + 내가 숨김. 차단 블로그 글은 따로 센다.
        if (e.decision.kind !== 'blocked') s.posts += 1;
      } else if (e.decision.state === 'badged') {
        s.badged += 1;
        if (e.decision.kind === 'campaign') s.campaign += 1;
      }
    }
    statsCache = s;
    statsDirty = false;
    return { ...s };
  }
  function summaryOf(st) {
    const pending = pendingCount();
    return {
      posts: st.posts || 0,
      ads: st.ads || 0,
      badged: st.badged || 0,
      checked: st.checked || 0,
      pending,
      done: initialScanDone && pending === 0,
      text: summaryText(st),
    };
  }
  let tabStatsTimer = null;
  function sendTabStats() {
    clearTimeout(tabStatsTimer);
    tabStatsTimer = setTimeout(() => {
      if (dead) return;
      const stats = computeTabStats();
      bgSend({ type: 'NCS_TAB_STATS', stats, summary: summaryOf(stats), enabled: S.enabled !== false, consent: consentOk });
    }, 300);
  }
  function hiddenItems() {
    const out = [];
    const seen = new Set();
    for (const e of entries.values()) {
      const d = e.decision;
      if (!d || d.state !== 'hidden' || seen.has(e.key) || !e.container.isConnected) continue;
      seen.add(e.key);
      const v = verdicts.get(e.key);
      out.push({
        id: e.id,
        key: e.key,
        kind: d.kind,
        title: cleanTitle((v && v.title) || e.title) || e.key,
        blogId: e.blogId,
        logNo: e.logNo,
        msg: d.msg,
        // 팝업 목록은 'detail || msg'를 분류 칩 옆에 보여 준다 — 쉬운 말 근거를 넣는다
        detail: (d.reasons || []).join(' · ').slice(0, 200) || (d.detail || '').slice(0, 200),
        analysis: (d.detail || '').slice(0, 200),
        reason: (d.reasons && d.reasons[0]) || '',
        reasons: (d.reasons || []).slice(0, 5),
        view: e.view || 'removed',
        fb: (fbMap[e.key] || {}).label || null,
      });
    }
    return out;
  }

  // ------------------------------------------------------------ scan
  // 블로그 결과가 아닌 네이버 정보 모듈 — 안에 공식 블로그 도움말 링크가 있어도 카드로 잡지 않는다.
  // 날씨 주간 예보(.weekly_forecast_area)의 기온 그래프 안내 링크가 naver_weather 블로그 글이라
  // 모듈 전체가 '블로그 글'로 판정·숨김되던 문제(2026-10 실제 DOM 확인)
  const NON_RESULT_MODULES = '[class*="weather"]';

  const WIDE_CARD_POSTS = 5;
  /** 화면 구조가 바뀌어 글을 못 잡고 있는지 — 블로그 글 링크는 여럿인데 카드가 하나도 없을 때.
   *  이때는 아무것도 숨기지 않고(잡힌 카드가 없으므로) 팝업이 안내만 한다. */
  function layoutBroken() {
    if (!S.enabled || entries.size || Date.now() - startedAt < 2500) return false;
    return countDistinctPosts(doc.body) >= 3;
  }

  function findBlogItems(scope) {
    const found = [];
    qsa(scope, 'a[href*="blog.naver.com"]').forEach((a) => {
      if (a.closest('[data-ncs-ui]') || a.closest('[data-ncs-ad]')) return;
      if (a.closest(NON_RESULT_MODULES)) return;
      const parsed = parseBlogHref(a.getAttribute('href') || a.href || '');
      if (!parsed) return;
      const container = findContainer(a);
      if (!container || entries.has(container)) return;
      if (container === doc.body || container === doc.documentElement) return;
      // 안전장치: 글 여러 개를 한꺼번에 담은 큰 틀은 카드로 잡지 않는다 — 네이버가 화면 구조를 바꿔
      // 목록 전체가 한 요소로 잡히면 글 하나의 판정으로 목록이 통째로 숨겨질 수 있다
      if (countDistinctPosts(container) > WIDE_CARD_POSTS) return;
      const key = parsed.blogId + '/' + parsed.logNo;
      // 같은 글의 다른 앵커가 이미 잡은 카드와 겹치면(안쪽·바깥쪽) 중복 등록하지 않는다.
      // 새 요소가 바깥쪽이고 이 글 하나만 담고 있으면 카드 전체를 덮도록 그쪽으로 옮긴다.
      for (const x of byKey.get(key) || []) {
        if (!x.container.isConnected) continue;
        if (x.container.contains(container)) return;
        if (container.contains(x.container)) {
          if (countDistinctPosts(container) <= 1) moveEntry(x, container);
          return;
        }
      }
      // 네이버가 카드를 통째로 다시 그려 같은 글이 새 컨테이너로 다시 잡히면(하이드레이션) 보기 상태를 이어받는다 —
      // 접혔던 글이 한 번 펼쳐졌다가 다시 접히며 두 번 튀지 않게
      const kv = keyView.get(key);
      const e = { ...parsed, key, container, id: ++seq, title: '', decision: null, view: kv ? kv.view : '', expanded: !!(kv && kv.expanded), groupOpen: !!(kv && kv.groupOpen) };
      e.titleEl = titleAnchorOf(e);
      e.title = e.titleEl ? cleanTitle(e.titleEl.textContent).slice(0, 120) : '';
      entries.set(container, e);
      if (!byKey.has(key)) byKey.set(key, new Set());
      byKey.get(key).add(e);
      container.setAttribute('data-ncs-key', key);
      if (viewIo) viewIo.observe(container);
      found.push(e);
    });
    return found;
  }

  function detachUi(c) {
    c.classList.remove('ncs-revealed', 'ncs-stubbed', 'ncs-fb-host', 'ncs-has-note');
    if (!c.hasAttribute('data-ncs-ad')) c.classList.remove('ncs-removed');
    c.removeAttribute('data-ncs-state');
    c.removeAttribute('data-ncs-view');
    c.removeAttribute('data-ncs-key');
    c.querySelectorAll(':scope > [data-ncs-ui]').forEach((n) => n.remove());
    c.querySelectorAll('[aria-describedby*="ncs-n-"]').forEach((a) => {
      const v = (a.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && !/^ncs-n-/.test(x));
      if (v.length) a.setAttribute('aria-describedby', v.join(' '));
      else a.removeAttribute('aria-describedby');
    });
    if (io) io.unobserve(c);
    if (viewIo) viewIo.unobserve(c);
  }
  function moveEntry(e, container) {
    detachUi(e.container);
    entries.delete(e.container);
    e.container = container;
    e.titleEl = null;
    entries.set(container, e);
    container.setAttribute('data-ncs-key', e.key);
    if (viewIo) viewIo.observe(container);
    attachFbChips(e);
    render(e);
  }

  // 네이버가 결과 블록을 다시 그리면(하이드레이션·무한스크롤) 주입한 UI가 사라진다.
  // 컨테이너째 교체된 글은 목록에서 빼고(다음 스캔에서 새 컨테이너로 다시 잡힘 — 판정은 메모리),
  // 칩·표시만 지워진 컨테이너는 다시 붙인다.
  function reattachLostUi() {
    for (const [c, e] of entries) {
      if (!c.isConnected) {
        entries.delete(c);
        statsDirty = true;
        const set = byKey.get(e.key);
        if (set) {
          set.delete(e);
          if (!set.size) byKey.delete(e.key);
        }
        if (io) io.unobserve(c);
        if (viewIo) viewIo.unobserve(c);
        continue;
      }
      if (!c.querySelector(':scope > .ncs-fb')) attachFbChips(e);
      const d = e.decision;
      const needNote = d && (d.state === 'badged' || (d.state === 'hidden' && (e.view === 'stub' || revealHidden || e.expanded)));
      if (needNote && !c.querySelector(':scope > .ncs-note')) render(e);
    }
  }

  /** roots: 새로 붙은 요소들(증분 스캔). null·생략 = 문서 전체, [] = 떨어져 나간 UI만 다시 붙임 */
  function scan(roots) {
    if (!S.enabled || dead) return;
    reattachLostUi();
    if (roots && !roots.length) {
      updatePill();
      return;
    }
    const scopes = roots || [doc];
    let fresh = [];
    for (const sc of scopes) {
      if (sc !== doc && !sc.isConnected) continue;
      hideAdSections(sc);
      fresh = fresh.concat(findBlogItems(sc));
    }
    if (!roots && !adScanDone) {
      adScanDone = true; // 첫 전체 광고 판별 끝 — :has() 미리 가리기 규칙은 이제 필요 없다
      syncPrehide();
    }
    const first = !initialScanDone;
    if (fresh.length) {
      // 처음 화면(시작 후 PREFETCH_WINDOW_MS 안에 나타난 카드)의 앞쪽 SWEEP_PREFETCH장은 미리 판정(sweep)
      // 대상 — 무한 스크롤로 뒤에 붙는 카드는 화면에 다가올 때(IO)만
      // 예산은 글(key) 단위 — 네이버가 하이드레이션으로 카드를 통째로 다시 그려 같은 글이 새 컨테이너로
      // 다시 잡혀도(실측: 통합검색에서 0.3초 뒤 11장 전부 교체) 예산을 두 번 쓰지 않고 표지를 이어받는다
      const inWindow = Date.now() - startedAt < PREFETCH_WINDOW_MS;
      for (const e of fresh) {
        if (inWindow && prefetchKeys.size < SWEEP_PREFETCH) prefetchKeys.add(e.key);
        if (prefetchKeys.has(e.key)) e.prefetch = true;
      }
      measure(fresh);
      const ready = loadStoredFor(fresh);
      for (const e of fresh) {
        e.fbReady = ready;
        attachFbChips(e);
        // 이 페이지에서 이미 판정한 글(재렌더된 카드)은 바로 그린다
        if (verdicts.has(e.key)) render(e);
      }
      ready.then(() => {
        if (dead) return;
        refreshCampaign(); // 캐시 적중 판정끼리도 캠페인 의심을 계산
        for (const e of fresh) {
          e.stored = true;
          render(e); // 캐시 적중·사용자 표시로 정해지는 카드는 여기서 확정
          (chipRefreshers.get(e.key) || []).forEach((r) => r.wrap.isConnected && r.fn());
          if (verdicts.has(e.key)) continue;
          if (io) io.observe(e.container);
          else requestVerdict(e);
        }
        applyGroups();
        updatePill();
        sendTabStats();
        pumpSweep();
      });
      log(`스캔: 블로그 결과 ${fresh.length}건`);
    }
    if (first) initialScanDone = true;
    updatePill();
    scheduleHint();
    sendTabStats(); // 0건이어도 전송해 "동작 중" 배지를 띄운다
  }

  // ------------------------------------------------------------ 켜기/끄기·설정 반영
  let mo = null;
  let scanScheduled = false;
  let dirtyRoots = [];
  let fullRescan = false;
  const MAX_DIRTY = 300;
  const debouncedScan = debounce(() => {
    scanScheduled = false;
    if (dead) return;
    const roots = fullRescan ? null : pruneRoots(dirtyRoots);
    dirtyRoots = [];
    fullRescan = false;
    scan(roots);
  }, 250);
  // 서로 포함 관계인 루트는 바깥 것만 남긴다
  function pruneRoots(list) {
    const live = [...new Set(list)].filter((n) => n.isConnected);
    return live.filter((n) => !live.some((m) => m !== n && m.contains(n)));
  }

  function hasJudgedPost(n) {
    const as = qsa(n, 'a[href*="blog.naver.com"]');
    for (let i = 0; i < as.length && i < 20; i++) {
      const p = parseBlogHref(as[i].getAttribute('href') || '');
      if (p && verdicts.has(p.blogId + '/' + p.logNo)) return true;
    }
    return false;
  }

  function start() {
    if (started || dead || !consentOk) return;
    started = true;
    startedAt = Date.now();
    prefetchKeys.clear();
    syncPrehide();
    scan();
    mo = new root.MutationObserver((muts) => {
      // 우리 UI '추가'만으로는 재스캔하지 않음. 단, 우리 UI가 '제거'됐다면
      // (네이버 재렌더가 지운 것) 복구를 위해 다시 붙인다(reattachLostUi는 등록된 카드만 본다).
      let relevant = false;
      const known = [];
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1 || n.hasAttribute('data-ncs-ui')) continue;
          if (n.closest && n.closest('[data-ncs-ui]')) continue;
          relevant = true;
          // 이미 판정한 글을 다시 그린 블록(하이드레이션)은 바로(그리기 전에) 다시 잡는다 — 250ms 뒤면 한 번 그려진 뒤라 튄다
          if (verdicts.size && hasJudgedPost(n)) known.push(n);
          else if (dirtyRoots.length < MAX_DIRTY) dirtyRoots.push(n);
          else fullRescan = true;
        }
        if (!relevant)
          for (const n of m.removedNodes) {
            if (n.nodeType === 1 && n.hasAttribute('data-ncs-ui')) {
              relevant = true;
              break;
            }
          }
      }
      if (known.length) scan(pruneRoots(known));
      if (relevant && !scanScheduled && (dirtyRoots.length || fullRescan || !known.length)) {
        scanScheduled = true;
        debouncedScan();
      }
    });
    mo.observe(doc.body || doc.documentElement, { childList: true, subtree: true });
  }

  function stopAll() {
    // 전체 사용 끔(또는 동의 철회) — 우리가 바꾼 것을 모두 원래대로
    started = false;
    if (mo) mo.disconnect();
    mo = null;
    closeMenu(false);
    unhideAds();
    for (const [c, e] of entries) {
      detachUi(c);
      e.decision = null;
    }
    entries.clear();
    byKey.clear();
    statsDirty = true;
    if (pill) pill.hidden = true;
    if (live) {
      live.remove();
      live = null;
    }
    syncPrehide();
    sendTabStats();
  }

  function onSettingsChanged(changes) {
    const was = { ...S };
    for (const k of Object.keys(changes)) {
      const nv = changes[k].newValue;
      S[k] = nv === undefined ? NCS.DEFAULT_SETTINGS[k] : nv;
    }
    syncPrehide();
    if (!S.enabled) return stopAll();
    if (!consentOk) return updatePill(); // 동의 전에는 아무것도 읽지 않는다(안내만)
    if (!was.enabled) return start();
    if ('hideAds' in changes) {
      syncPrehide();
      if (S.hideAds) hideAdSections(doc);
      else unhideAds();
    }
    if ('showPageSummary' in changes) pillDismissed = false;
    // 필터를 새로 켰으면 아직 판정을 안 받은 카드도 다시 관찰
    if (['filterSponsored', 'filterAffiliate', 'filterSlop'].some((k) => !was[k] && S[k])) {
      for (const e of entries.values()) {
        if (verdicts.has(e.key) || requested.has(e.key)) continue;
        if (io) io.observe(e.container);
        else requestVerdict(e);
      }
      pumpSweep();
    }
    renderAll();
  }

  if (hasChrome && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (dead) return;
      if (area === 'sync') return onSettingsChanged(changes);
      if (area !== 'local') return;
      if (hasChrome && NCS.CONSENT_KEY in changes) {
        // 설정 화면·팝업에서 동의(또는 철회) — 새로고침 없이 바로 시작/중지
        const ok = NCS.hasConsent(changes[NCS.CONSENT_KEY].newValue);
        if (ok !== consentOk) {
          consentOk = ok;
          pillDismissed = false;
          if (ok) {
            if (pill) pill.hidden = true;
            if (S.enabled) start();
          } else {
            stopAll();
          }
          syncPrehide();
          updatePill();
        }
      }
      // 다른 탭·팝업에서 바꾼 피드백 — 이 페이지에 있는 글만 반영
      for (const k of Object.keys(changes)) {
        if (!k.startsWith(FB_PREFIX)) continue;
        const key = k.slice(FB_PREFIX.length);
        if (!byKey.has(key)) continue;
        if (changes[k].newValue) fbMap[key] = changes[k].newValue;
        else delete fbMap[key];
        renderKey(key);
      }
      updatePill();
    });
  }

  // 뒤로 가기 캐시(bfcache)에서 복원되면 그 사이 끊긴 요청을 다시 보낸다
  root.addEventListener('pageshow', (ev) => {
    if (!ev.persisted || dead) return;
    for (const k of [...failed, ...requested]) {
      if (verdicts.has(k)) continue;
      failed.delete(k);
      requested.delete(k);
    }
    inflight = 0;
    for (const e of entries.values()) if (!verdicts.has(e.key)) requestVerdict(e);
  });

  const ready = (async () => {
    const [saved, consent] = await Promise.all([
      storageGet('sync', NCS.DEFAULT_SETTINGS),
      hasChrome ? storageGet('local', [NCS.CONSENT_KEY, HINT_KEY]) : Promise.resolve({}),
    ]);
    S = { ...NCS.DEFAULT_SETTINGS, ...saved };
    if (hasChrome) consentOk = consentOk || NCS.hasConsent(consent[NCS.CONSENT_KEY]); // 그 사이 onChanged로 받은 동의 유지
    hintSeen = { ...(consent[HINT_KEY] || {}) };
    if (dead) return;
    syncPrehide();
    if (!S.enabled) {
      log('비활성 상태');
      sendTabStats(); // 배지를 비우도록 알림
      return;
    }
    if (!consentOk) {
      log('데이터 처리 동의 전 — 대기');
      showConsentPill();
      return;
    }
    start();
  })();

  // ------------------------------------------------------------ 팝업 메시지
  if (hasChrome && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || dead) return;
      if (msg.type === 'NCS_GET_TAB_STATS') {
        const stats = computeTabStats();
        sendResponse({
          ok: true,
          enabled: S.enabled !== false,
          consent: consentOk,
          reveal: revealHidden,
          stats,
          summary: summaryOf(stats),
          pending: pendingCount(),
          broken: layoutBroken(),
          items: hiddenItems().slice(0, 80),
        });
        return;
      }
      if (msg.type === 'NCS_BLOCK_BLOG') {
        setBlocked(msg.blogId, !!msg.block).then(() => sendResponse({ ok: true }));
        return true; // 비동기 응답
      }
      if (msg.type === 'NCS_SET_FEEDBACK') {
        const e = [...(byKey.get(msg.blogId + '/' + msg.logNo) || [])][0];
        setFeedback(
          e || { blogId: msg.blogId, logNo: msg.logNo, title: '' },
          msg.label || null
        ).then(() => sendResponse({ ok: true }));
        return true;
      }
      if (msg.type === 'NCS_REVEAL') {
        setReveal(!!msg.on);
        sendResponse({ ok: true, reveal: revealHidden });
        return;
      }
      if (msg.type === 'NCS_LOCATE') {
        const e = [...(byKey.get(msg.key) || [])][0];
        if (!e) return sendResponse({ ok: false });
        if (!revealHidden) setReveal(true);
        const el = e.container;
        if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('ncs-flash');
        setTimeout(() => el.classList.remove('ncs-flash'), 2400);
        sendResponse({ ok: true });
      }
    });
  }

  function destroy() {
    dead = true;
    if (mo) mo.disconnect();
    if (io) io.disconnect();
    if (viewIo) viewIo.disconnect();
    closeMenu(false);
    endHint(false);
    clearTimeout(hintTimer);
    clearTimeout(tabStatsTimer);
    clearTimeout(toastTimer);
    clearTimeout(sweepTimer);
    clearTimeout(miniTimer);
    delete root.__ncsLoaded;
  }

  // 테스트/디버깅용 훅
  root.__ncs = {
    ready,
    consent: () => consentOk,
    rescan: scan,
    entries,
    verdicts,
    tabStats: computeTabStats,
    summary: () => summaryOf(computeTabStats()),
    matchPlain,
    items: hiddenItems,
    setReveal,
    hint: () => (activeHint ? activeHint.spec.id : null),
    parseBlogHref,
    findContainer,
    destroy,
  };
})(typeof self !== 'undefined' ? self : globalThis);
