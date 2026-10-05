/* 네이버 클린 검색 — content script
 * search.naver.com / m.search.naver.com 검색 결과에서
 *  0차: 광고 섹션·광고 칩 항목 즉시 숨김
 *  1차: 블로그 결과 카드를 찾아, 화면 근처에 온 카드부터 백그라운드에 판정 요청(NCS_JUDGE)
 *  2차: 판정 + 설정 + 사용자 표시(숨기기/괜찮은 글/블로그 차단)로 카드 상태(숨김·배지·표시)를 정해 반영
 *
 * v0.9 구조: 카드 상태는 render(entry)가 매번 처음부터 계산해 DOM에 반영한다(멱등).
 * 덕분에 설정을 바꾸거나 '숨긴 글 보기'를 켜도 새로고침 없이 즉시 다시 그린다.
 * 본문 fetch·파싱·판정은 백그라운드/오프스크린에서 하므로 이 스크립트는 가볍다.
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

  // ---- 사용자 피드백(숨기기/괜찮은 글) — 글마다 독립 키('ncsfb:blogId/logNo') ----
  // 글별 키라 여러 탭이 동시에 저장해도 서로 지우지 않는다. 라벨은 곧 사용자 판정이다:
  // good = 이 글은 항상 보이기, hide = 이 글은 항상 숨기기(다시 누르면 취소).
  // 구버전 라벨 'ai'·'ad'(분류를 고르던 시절)도 hide와 똑같이 취급한다 — 기존 사용자 기록 호환.
  const FB_PREFIX = 'ncsfb:';
  const isHideLabel = (l) => l === 'hide' || l === 'ai' || l === 'ad';
  const fbMap = {}; // 이 페이지 글들의 피드백
  const chipRefreshers = new Map(); // 글 → 칩 갱신 함수들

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
  function titleOf(e) {
    // 같은 글을 가리키는 앵커 중 제목 앵커(class에 title/tit)를 우선, 없으면 텍스트가 있는
    // 첫 앵커. (가장 긴 텍스트를 고르면 같은 링크의 본문 미리보기(dsc_link)가 잡힌다)
    let titled = '';
    let first = '';
    e.container.querySelectorAll('a[href*="blog.naver.com"]').forEach((a) => {
      const p = parseBlogHref(a.getAttribute('href') || '');
      if (!p || p.blogId !== e.blogId || p.logNo !== e.logNo) return;
      const t = cleanTitle(a.textContent);
      if (!t) return;
      if (!titled && /tit/i.test(a.className || '')) titled = t;
      if (!first) first = t;
    });
    return (titled || first).slice(0, 120);
  }

  // ------------------------------------------------------------ 광고
  function hideAd(el, reason) {
    el.classList.add('ncs-removed');
    el.setAttribute('data-ncs-ad', reason);
    adEls.add(el);
    countOnce('ads', 'ad#' + adEls.size);
    log('광고 숨김:', reason, el);
  }
  function hideAdSections(scope) {
    if (!S.hideAds) return;
    // (a) 섹션 제목 라벨 기반
    scope.querySelectorAll('h1,h2,h3,h4,strong,span,a').forEach((h) => {
      if (h.closest('[data-ncs-ad]') || h.closest('[data-ncs-ui]')) return;
      const t = (h.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 14) return;
      if (!NCS.AD_SECTION_LABELS.some((l) => t === l || t.startsWith(l + ' '))) return;
      const sec = h.closest('section') || h.closest('.api_subject_bx') || nthParent(h, 3);
      if (sec && sec !== doc.body && !sec.hasAttribute('data-ncs-ad') && sec.querySelector('a'))
        hideAd(sec, 'ad_section:' + t);
    });
    // (b) 항목 단위 '광고' 칩
    scope.querySelectorAll('span,em,i,b,a').forEach((el) => {
      if (el.closest('[data-ncs-ad]') || el.closest('[data-ncs-ui]')) return;
      const t = (el.textContent || '').trim();
      if (!NCS.AD_ITEM_LABELS.includes(t)) return;
      const item = el.closest('li') || findContainer(el);
      if (item && item !== doc.body && !item.hasAttribute('data-ncs-ad')) hideAd(item, 'ad_item');
    });
    // (c) 표식 셀렉터(텍스트 없는 SVG 배지 aria-label="광고", 광고 영역 클래스)
    for (const sel of NCS.AD_SELECTORS || []) {
      let els = [];
      try {
        els = scope.querySelectorAll(sel.css);
      } catch (e) {
        continue;
      }
      els.forEach((el) => {
        if (el.closest('[data-ncs-ad]') || el.closest('[data-ncs-ui]')) return;
        const item = sel.self ? el : el.closest('li') || findContainer(el);
        if (item && item !== doc.body && !item.hasAttribute('data-ncs-ad')) hideAd(item, 'ad_sel:' + sel.css);
      });
    }
    // (d) 광고 클릭 리다이렉트 링크(ader.naver.com) — 블로그 탭 '파워콘텐츠' 카드는 일반 글 카드와
    //     마크업이 같고 '광고' 표식이 SVG라 텍스트로 못 찾는다. 링크가 전부 광고 리다이렉트인
    //     가장 넓은 조상까지만 올라가 카드 하나만 숨긴다(일반 결과 링크가 섞이면 멈춤).
    if (NCS.AD_LINK_RE) {
      scope.querySelectorAll('a[href]').forEach((a) => {
        if (!NCS.AD_LINK_RE.test(a.getAttribute('href') || '')) return;
        if (a.closest('[data-ncs-ad]') || a.closest('[data-ncs-ui]')) return;
        let item = a;
        for (let i = 0; i < 12 && item.parentElement && item.parentElement !== doc.body; i++) {
          if (!onlyAdLinks(item.parentElement)) break;
          item = item.parentElement;
        }
        if (item !== a && !item.hasAttribute('data-ncs-ad')) hideAd(item, 'ad_link');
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
  }

  // ------------------------------------------------------------ 판정 → 카드 상태
  function labelSignals(sl) {
    if (!sl || !sl.signals) return '';
    return sl.signals
      .filter((s) => s.pts > 0)
      .sort((a, b) => b.pts - a.pts)
      .slice(0, 4)
      .map((s) => NCS.SIGNAL_LABELS[s.id] || s.id)
      .join(' · ');
  }

  /** 카드가 있어야 할 상태: { state: hidden|badged|shown|pending, kind, msg, detail }
   *  우선순위: 글 단위 사용자 표시(괜찮은 글/숨기기) > 블로그 목록(허용/차단) > 자동 판정 */
  function decide(e) {
    const fb = fbMap[e.key];
    if (fb && fb.label === 'good') return { state: 'shown', kind: 'allowed' };
    if (fb && isHideLabel(fb.label)) return { state: 'hidden', kind: 'mine', msg: '내가 숨긴 글', detail: '' };
    if ((S.allowBlogs || []).includes(e.blogId)) return { state: 'shown', kind: 'allowed' };
    if ((S.blockBlogs || []).includes(e.blogId))
      return { state: 'hidden', kind: 'blocked', msg: '차단한 블로그', detail: e.blogId };
    const v = verdicts.get(e.key);
    if (!v) return { state: failed.has(e.key) ? 'shown' : 'pending' };

    const sp = v.sp || {};
    const sl = v.sl || { score: 0, signals: [] };
    const th = NCS.thresholds(S);
    const d = NCS.decide(sp, sl, { ...S, collapse: th.collapse, badge: th.badge });
    if (d.state === 'shown') return d;
    const spWhy = sp.matches && sp.matches.length ? sponsorReason(sp) : '';
    const slWhy = labelSignals(sl);
    if (d.kind === 'sponsored') {
      const slopToo = S.filterSlop && sl.score >= th.collapse;
      const detail = [spWhy, slopToo ? slWhy : ''].filter(Boolean).join(' / ');
      if (d.state === 'badged') return { ...d, text: '협찬·체험단', detail };
      return { ...d, msg: '협찬·체험단 글' + (slopToo ? ' + AI·저품질 의심' : ''), detail };
    }
    if (d.kind === 'affiliate') {
      if (d.state === 'badged')
        return { ...d, text: '제휴 링크', detail: (spWhy || '판매 수수료 링크') + ' · 내용은 저품질 신호가 적어 보여 드려요' };
      const lowQ = sl.score >= th.badge;
      return {
        ...d,
        msg: '제휴 링크 글' + (lowQ ? ' + AI·저품질 의심' : ''),
        detail: [spWhy, lowQ ? slWhy : ''].filter(Boolean).join(' / '),
      };
    }
    if (d.state === 'hidden') return { ...d, msg: 'AI·저품질 의심', detail: slWhy };
    return { ...d, text: 'AI·저품질 의심', detail: slWhy };
  }

  /** 협찬 근거(사전 문구·정규식 조각)를 사람이 읽을 이유로 */
  function sponsorReason(sp) {
    const m = sp.matches[0] || '';
    let why;
    if (/파트너스|쿠팡|coupa/i.test(m) || m === '제휴 링크') why = '쿠팡 파트너스 등 제휴 링크';
    else if (/수수료|공정거래위원회|공정위/.test(m)) why = '판매 수수료 고지';
    else if (/구매 유도|상품 카드|단축링크|외부 판매 링크/.test(m)) why = '구매 링크 반복';
    else if (/OTA|예약 유도/.test(m)) why = '숙소·여행 예약 제휴 링크';
    else if (/배너 이미지/.test(m)) why = '체험단 배너';
    else if (/캠페인 추적/.test(m)) why = '브랜드 캠페인 링크';
    else why = `“${m}”`;
    return why + (sp.negation ? ' (내돈내산 표기도 있음)' : '');
  }

  function render(e) {
    if (!e.container.isConnected) return;
    const d = S.enabled ? decide(e) : { state: 'shown' };
    const c = e.container;
    const hidden = d.state === 'hidden';
    // 광고로 숨긴 요소가 카드 컨테이너이기도 하면 광고 숨김을 유지(판정이 '표시'여도)
    const isAd = c.hasAttribute('data-ncs-ad');
    c.classList.toggle('ncs-removed', isAd || (hidden && !revealHidden));
    c.classList.toggle('ncs-revealed', hidden && revealHidden);
    c.setAttribute('data-ncs-state', d.state);
    syncNote(e, d);
    e.decision = d;
    if (hidden) countOnce(d.kind, e.key);
    else if (d.state === 'badged') countOnce('badged', e.key);
  }
  function renderKey(key) {
    for (const e of byKey.get(key) || []) render(e);
    (chipRefreshers.get(key) || []).forEach((r) => r.wrap.isConnected && r.fn());
  }
  function renderAll() {
    for (const e of entries.values()) render(e);
    updatePill();
    sendTabStats();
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
  };
  function icon(name) {
    const span = doc.createElement('span');
    span.className = 'ncs-ico';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML =
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
      ICON_PATHS[name] +
      '</svg>';
    return span;
  }
  // 배지 종류별 아이콘 — '제휴 링크'는 정보 표시(경고 아님), 'AI·저품질 의심'만 경고
  const KIND_ICON = { sponsored: 'gift', affiliate: 'link', slop: 'alert', mine: 'eyeOff', blocked: 'ban' };

  // 카드 위 표시: 배지(의심·정보) 또는 '숨긴 글 보기' 중인 숨김 카드의 사유 막대
  function syncNote(e, d) {
    const c = e.container;
    let note = c.querySelector(':scope > .ncs-note');
    const wantBadge = d.state === 'badged';
    const wantBar = d.state === 'hidden' && revealHidden;
    if (!wantBadge && !wantBar) {
      if (note) note.remove();
      return;
    }
    const sig = (wantBadge ? 'b:' : 'h:') + d.kind + ':' + (d.text || d.msg) + '|' + (d.detail || '');
    if (note && note.getAttribute('data-sig') === sig) return;
    if (note) note.remove();
    note = doc.createElement('div');
    note.className = 'ncs-note ' + (wantBadge ? 'ncs-note-badge' : 'ncs-note-hidden') + ' ncs-k-' + (d.kind || 'slop');
    note.setAttribute('data-ncs-ui', '1');
    note.setAttribute('data-sig', sig);
    const label = doc.createElement('span');
    label.className = 'ncs-note-label';
    if (wantBadge) {
      label.appendChild(icon(KIND_ICON[d.kind] || 'alert'));
      label.appendChild(doc.createTextNode(d.text));
    } else {
      label.appendChild(icon('eyeOff'));
      label.appendChild(doc.createTextNode('숨긴 글'));
    }
    note.appendChild(label);
    if (wantBar && d.msg) {
      const msg = doc.createElement('span');
      msg.className = 'ncs-note-msg';
      msg.textContent = d.msg;
      note.appendChild(msg);
    }
    if (d.detail) {
      const det = doc.createElement('span');
      det.className = 'ncs-note-detail';
      det.textContent = d.detail;
      note.appendChild(det);
    }
    note.title = [wantBadge ? d.text : d.msg, d.detail].filter(Boolean).join(' — ');
    if (wantBar) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ncs-note-btn';
      if (d.kind === 'blocked') {
        btn.textContent = '차단 해제';
        btn.title = e.blogId + ' 블로그 차단을 풀어요';
        btn.addEventListener('click', stop(() => setBlocked(e.blogId, false)));
      } else if (d.kind === 'mine') {
        btn.textContent = '숨김 취소';
        btn.title = '내가 숨긴 표시를 풀어요';
        btn.addEventListener('click', stop(() => setFeedback(e, null)));
      } else {
        btn.appendChild(icon('check'));
        btn.appendChild(doc.createTextNode('괜찮은 글이에요'));
        btn.title = '이 글은 앞으로 숨기지 않아요 (이 브라우저에만 저장)';
        btn.addEventListener('click', stop(() => setFeedback(e, 'good')));
      }
      note.appendChild(btn);
    }
    c.insertBefore(note, c.firstChild);
  }
  const stop = (fn) => (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    fn();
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

  // 카드 피드백 버튼: 숨기기 / 괜찮은 글 / 블로그 차단 — 분류는 고르지 않는다(자동 판정이 따로 함)
  const FB_BUTTONS = [
    { label: 'hide', text: '숨기기', icon: 'eyeOff', tip: '이 글 숨기기 (다시 누르면 취소)' },
    { label: 'good', text: '괜찮은 글', icon: 'check', tip: '괜찮은 글 — 앞으로 숨기거나 표시하지 않아요 (다시 누르면 취소)' },
  ];
  const fbActive = (cur, label) => (label === 'hide' ? isHideLabel(cur) : cur === label);
  function makeFbChips(e) {
    const key = e.key;
    const wrap = doc.createElement('span');
    wrap.className = 'ncs-fb';
    wrap.setAttribute('data-ncs-ui', '1');
    wrap.setAttribute('role', 'toolbar');
    wrap.setAttribute('aria-label', '클린 검색 — 이 글 표시');
    const btns = {};
    for (const spec of FB_BUTTONS) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.className = 'ncs-fb-btn ncs-fb-' + spec.label;
      b.appendChild(icon(spec.icon));
      b.appendChild(doc.createTextNode(spec.text));
      b.title = spec.tip;
      b.addEventListener(
        'click',
        stop(() => {
          const cur = fbMap[key] && fbMap[key].label;
          const before = e.decision && e.decision.state;
          const next = fbActive(cur, spec.label) ? null : spec.label;
          setFeedback(e, next).then(() => {
            const undo = () => setFeedback(e, cur || null);
            if (next === 'hide' && decide(e).state === 'hidden') toast('이 글을 숨겼어요', '되돌리기', undo);
            else if (next === 'good' && (before === 'hidden' || before === 'badged'))
              toast('괜찮은 글로 표시했어요', '되돌리기', undo);
          });
        })
      );
      btns[spec.label] = b;
      wrap.appendChild(b);
    }
    const blockBtn = doc.createElement('button');
    blockBtn.type = 'button';
    blockBtn.className = 'ncs-fb-btn ncs-fb-block';
    blockBtn.appendChild(icon('ban'));
    blockBtn.appendChild(doc.createTextNode('블로그 차단'));
    blockBtn.title = '이 블로그(' + e.blogId + ')의 글을 모두 숨겨요 — 해제는 팝업이나 설정에서';
    blockBtn.addEventListener(
      'click',
      stop(() => {
        setBlocked(e.blogId, true);
        toast('블로그를 차단했어요', '되돌리기', () => setBlocked(e.blogId, false));
      })
    );
    wrap.appendChild(blockBtn);

    const refresh = () => {
      const cur = fbMap[key] && fbMap[key].label;
      for (const l in btns) {
        const on = fbActive(cur, l);
        btns[l].classList.toggle('ncs-on', on);
        btns[l].setAttribute('aria-pressed', on ? 'true' : 'false');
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

  // ------------------------------------------------------------ 페이지 요약(숨김 N건 · 보기)
  let pill = null;
  let toastTimer = null;
  function ensurePill() {
    if (pill && pill.isConnected) return pill;
    pill = doc.createElement('div');
    pill.className = 'ncs-pill';
    pill.setAttribute('data-ncs-ui', '1');
    pill.setAttribute('role', 'status');
    const logo = icon('shield');
    logo.classList.add('ncs-pill-logo');
    const text = doc.createElement('span');
    text.className = 'ncs-pill-text';
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'ncs-pill-btn';
    const x = doc.createElement('button');
    x.type = 'button';
    x.className = 'ncs-pill-x';
    x.setAttribute('aria-label', '이 페이지에서 닫기');
    x.title = '이 페이지에서 닫기';
    x.appendChild(icon('close'));
    pill.append(logo, text, btn, x);
    pill.querySelector('.ncs-pill-x').addEventListener(
      'click',
      stop(() => {
        pillDismissed = true;
        clearTimeout(toastTimer);
        toastTimer = null;
        pill.hidden = true;
      })
    );
    (doc.body || doc.documentElement).appendChild(pill);
    return pill;
  }
  function hiddenPostCount() {
    const seen = new Set();
    for (const e of entries.values())
      if (e.decision && e.decision.state === 'hidden' && e.container.isConnected) seen.add(e.key);
    return seen.size;
  }
  function showConsentPill() {
    // 동의 전: 페이지 내용은 읽지 않고, 설정 화면(고지·동의)으로 가는 안내만 띄운다
    if (!S.enabled || pillDismissed || !hasChrome) {
      if (pill) pill.hidden = true;
      return;
    }
    const p = ensurePill();
    p.hidden = false;
    p.classList.remove('ncs-pill-toast');
    p.title = '클린 검색 — 어떤 정보를 다루는지 한 번 확인하고 동의하면 필터가 켜져요';
    p.querySelector('.ncs-pill-text').textContent = '클린 검색을 시작하려면 확인이 필요해요';
    const btn = p.querySelector('.ncs-pill-btn');
    btn.textContent = '시작하기';
    btn.onclick = stop(() => bgSend({ type: 'NCS_OPEN_OPTIONS' }));
  }
  function updatePill() {
    if (!consentOk) return showConsentPill();
    if (toastTimer) return; // 되돌리기 안내 중에는 유지
    const n = S.enabled ? hiddenPostCount() : 0;
    if (!n || S.showPageSummary === false || pillDismissed) {
      if (pill) pill.hidden = true;
      return;
    }
    const p = ensurePill();
    p.hidden = false;
    p.classList.remove('ncs-pill-toast');
    const st = computeTabStats();
    const parts = [];
    if (st.sponsored) parts.push(`협찬·체험단 ${st.sponsored}`);
    if (st.affiliate) parts.push(`제휴 링크 ${st.affiliate}`);
    if (st.slop) parts.push(`AI·저품질 ${st.slop}`);
    if (st.mine) parts.push(`내가 숨김 ${st.mine}`);
    if (st.blocked) parts.push(`차단 블로그 ${st.blocked}`);
    p.title = '클린 검색 — ' + parts.join(' · ') + (st.ads ? ` (네이버 광고 ${st.ads}곳 별도)` : '');
    p.querySelector('.ncs-pill-text').textContent = `글 ${n}건 숨김`;
    const btn = p.querySelector('.ncs-pill-btn');
    btn.textContent = revealHidden ? '다시 숨기기' : '보기';
    btn.setAttribute('aria-pressed', revealHidden ? 'true' : 'false');
    btn.title = revealHidden ? '숨긴 글을 다시 감춰요' : '숨긴 글을 이유와 함께 흐리게 보여 줘요 (이 페이지에서만)';
    btn.onclick = stop(() => setReveal(!revealHidden));
  }
  function toast(text, actionText, action) {
    if (S.showPageSummary === false) return;
    const p = ensurePill();
    p.hidden = false;
    p.classList.add('ncs-pill-toast');
    p.title = '';
    p.querySelector('.ncs-pill-text').textContent = text;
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
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      updatePill();
    }, 6000);
  }
  function setReveal(on) {
    revealHidden = !!on;
    renderAll();
  }

  // ------------------------------------------------------------ 판정 요청
  // 우선순위: ① 화면 근처에 들어온 카드(IntersectionObserver) 먼저 ② 나머지는 백그라운드에서
  // DOM 순서로 조금씩(sweep) — 가로 캐러셀 속 가려진 카드·백그라운드 탭(IO가 돌지 않음)도
  // 결국 모두 판정되게 한다.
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
          pumpSweep();
          return;
        }
        verdicts.set(e.key, resp.verdict);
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
      const limit = doc.visibilityState === 'hidden' ? 6 : 2;
      for (const e of entries.values()) {
        if (inflight >= limit) break;
        if (!e.container.isConnected || !e.stored) continue;
        if (verdicts.has(e.key) || failed.has(e.key) || requested.has(e.key)) continue;
        if (io) io.unobserve(e.container);
        requestVerdict(e);
      }
    }, 200);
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
  let pendingDelta = {};
  const flushDelta = debounce(() => {
    const d = pendingDelta;
    pendingDelta = {};
    if (Object.keys(d).length) bgSend({ type: 'NCS_STATS_DELTA', delta: d });
  }, 1500);
  function countOnce(kind, key) {
    // 숨김 사유가 바뀌어도(슬롭→내가 숨김→차단) 글 하나는 한 번만 센다
    const k = (kind === 'badged' || kind === 'ads' ? kind : 'hidden') + ':' + key;
    if (counted.has(k)) return;
    counted.add(k);
    pendingDelta[kind] = (pendingDelta[kind] || 0) + 1;
    flushDelta();
  }
  function computeTabStats() {
    const s = { ads: 0, sponsored: 0, affiliate: 0, slop: 0, mine: 0, blocked: 0, badged: 0, checked: verdicts.size };
    for (const el of adEls) if (el.isConnected) s.ads += 1;
    const seen = new Set();
    for (const e of entries.values()) {
      if (!e.decision || seen.has(e.key) || !e.container.isConnected) continue;
      seen.add(e.key);
      if (e.decision.state === 'hidden') s[e.decision.kind] = (s[e.decision.kind] || 0) + 1;
      else if (e.decision.state === 'badged') s.badged += 1;
    }
    return s;
  }
  let tabStatsTimer = null;
  function sendTabStats() {
    clearTimeout(tabStatsTimer);
    tabStatsTimer = setTimeout(() => {
      if (dead) return;
      bgSend({ type: 'NCS_TAB_STATS', stats: computeTabStats(), enabled: S.enabled !== false });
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
        detail: (d.detail || '').slice(0, 200),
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

  function findBlogItems(scope) {
    const found = [];
    scope.querySelectorAll('a[href*="blog.naver.com"]').forEach((a) => {
      if (a.closest('[data-ncs-ui]') || a.closest('[data-ncs-ad]')) return;
      if (a.closest(NON_RESULT_MODULES)) return;
      const parsed = parseBlogHref(a.getAttribute('href') || a.href || '');
      if (!parsed) return;
      const container = findContainer(a);
      if (!container || entries.has(container)) return;
      if (container === doc.body || container === doc.documentElement) return;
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
      const e = { ...parsed, key, container, id: ++seq, title: '', decision: null };
      e.title = titleOf(e);
      entries.set(container, e);
      if (!byKey.has(key)) byKey.set(key, new Set());
      byKey.get(key).add(e);
      container.setAttribute('data-ncs-key', key);
      found.push(e);
    });
    return found;
  }

  function detachUi(c) {
    c.classList.remove('ncs-revealed', 'ncs-fb-host');
    if (!c.hasAttribute('data-ncs-ad')) c.classList.remove('ncs-removed');
    c.removeAttribute('data-ncs-state');
    c.removeAttribute('data-ncs-key');
    c.querySelectorAll(':scope > [data-ncs-ui]').forEach((n) => n.remove());
    if (io) io.unobserve(c);
  }
  function moveEntry(e, container) {
    detachUi(e.container);
    entries.delete(e.container);
    e.container = container;
    entries.set(container, e);
    container.setAttribute('data-ncs-key', e.key);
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
        const set = byKey.get(e.key);
        if (set) {
          set.delete(e);
          if (!set.size) byKey.delete(e.key);
        }
        if (io) io.unobserve(c);
        continue;
      }
      if (!c.querySelector(':scope > .ncs-fb')) attachFbChips(e);
      const d = e.decision;
      const needNote = d && (d.state === 'badged' || (d.state === 'hidden' && revealHidden));
      if (needNote && !c.querySelector(':scope > .ncs-note')) render(e);
    }
  }

  function scan() {
    if (!S.enabled || dead) return;
    reattachLostUi();
    hideAdSections(doc);
    const fresh = findBlogItems(doc);
    if (fresh.length) {
      const ready = loadStoredFor(fresh);
      for (const e of fresh) {
        e.fbReady = ready;
        attachFbChips(e);
        // 이 페이지에서 이미 판정한 글(재렌더된 카드)은 바로 그린다
        if (verdicts.has(e.key)) render(e);
      }
      ready.then(() => {
        if (dead) return;
        for (const e of fresh) {
          e.stored = true;
          render(e); // 캐시 적중·사용자 표시로 정해지는 카드는 여기서 확정
          (chipRefreshers.get(e.key) || []).forEach((r) => r.wrap.isConnected && r.fn());
          if (verdicts.has(e.key)) continue;
          if (io) io.observe(e.container);
          else requestVerdict(e);
        }
        updatePill();
        sendTabStats();
        pumpSweep();
      });
      log(`스캔: 블로그 결과 ${fresh.length}건`);
    }
    updatePill();
    sendTabStats(); // 0건이어도 전송해 "동작 중" 배지를 띄운다
  }

  // ------------------------------------------------------------ 켜기/끄기·설정 반영
  let mo = null;
  let scanScheduled = false;
  const debouncedScan = debounce(() => {
    scanScheduled = false;
    if (!dead) scan();
  }, 250);

  function start() {
    if (started || dead || !consentOk) return;
    started = true;
    scan();
    mo = new root.MutationObserver((muts) => {
      // 우리 UI '추가'만으로는 재스캔하지 않음. 단, 우리 UI가 '제거'됐다면
      // (네이버 재렌더가 지운 것) 복구를 위해 재스캔한다.
      const relevant = muts.some(
        (m) =>
          [...m.addedNodes].some((n) => n.nodeType === 1 && !n.hasAttribute('data-ncs-ui')) ||
          [...m.removedNodes].some((n) => n.nodeType === 1 && n.hasAttribute('data-ncs-ui'))
      );
      if (relevant && !scanScheduled) {
        scanScheduled = true;
        debouncedScan();
      }
    });
    mo.observe(doc.body || doc.documentElement, { childList: true, subtree: true });
  }

  function stopAll() {
    // 전체 사용 끔 — 우리가 바꾼 것을 모두 원래대로
    started = false;
    if (mo) mo.disconnect();
    mo = null;
    unhideAds();
    for (const [c, e] of entries) {
      detachUi(c);
      e.decision = null;
    }
    entries.clear();
    byKey.clear();
    if (pill) pill.hidden = true;
    sendTabStats();
  }

  function onSettingsChanged(changes) {
    const was = { ...S };
    for (const k of Object.keys(changes)) {
      const nv = changes[k].newValue;
      S[k] = nv === undefined ? NCS.DEFAULT_SETTINGS[k] : nv;
    }
    if (!S.enabled) return stopAll();
    if (!consentOk) return updatePill(); // 동의 전에는 아무것도 읽지 않는다(안내만)
    if (!was.enabled) return start();
    if ('hideAds' in changes) {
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
      hasChrome ? storageGet('local', NCS.CONSENT_KEY) : Promise.resolve({}),
    ]);
    S = { ...NCS.DEFAULT_SETTINGS, ...saved };
    if (hasChrome) consentOk = consentOk || NCS.hasConsent(consent[NCS.CONSENT_KEY]); // 그 사이 onChanged로 받은 동의 유지
    if (dead) return;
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
        sendResponse({
          ok: true,
          enabled: S.enabled !== false,
          consent: consentOk,
          reveal: revealHidden,
          stats: computeTabStats(),
          pending: [...requested].filter((k) => !verdicts.has(k) && !failed.has(k)).length,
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
    clearTimeout(tabStatsTimer);
    clearTimeout(toastTimer);
    clearTimeout(sweepTimer);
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
    items: hiddenItems,
    setReveal,
    parseBlogHref,
    findContainer,
    destroy,
  };
})(typeof self !== 'undefined' ? self : globalThis);
