/* 네이버 클린 검색 — content script
 * search.naver.com / m.search.naver.com 검색 결과에서
 *  0차: 광고 섹션·광고 칩 항목 즉시 숨김
 *  1차: 블로그 결과 본문을 백그라운드로 가져와 협찬 판정
 *  2차: AI/저품질(slop) 점수화 → 접기(사유 표시) 또는 배지
 */
(function (root) {
  'use strict';
  const NCS = root.NCS;
  if (!NCS || !NCS.DEFAULT_SETTINGS) return;
  if (root.__ncsLoaded) return;
  root.__ncsLoaded = true;

  const hasChrome =
    typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);

  let S = { ...NCS.DEFAULT_SETTINGS };
  const stats = { ads: 0, sponsored: 0, slop: 0, badged: 0, checked: 0 }; // 전역 누적용(주기 flush 후 0으로)
  const tabStats = { ads: 0, sponsored: 0, slop: 0, badged: 0, checked: 0 }; // 이 탭 누적(리셋 없음)
  const seenPosts = new Set(); // "blogId/logNo" 중복 처리 방지
  const entriesByKey = new Map(); // postKey → entry (재렌더 복구용)
  let checksThisPage = 0;
  let prunedThisSession = false; // 판정 캐시 쓰기 실패 시 정리 요청 1회 제한

  // ---- 사용자 피드백(AI/광고/좋은글) ----
  // 글마다 독립 키('ncsfb:blogId/logNo')로 저장한다 — 단일 맵으로 저장하면 두 페이지가
  // 동시에 저장할 때 서로의 항목을 지우는 레이스(마지막 쓰기 승리)가 원리적으로 생긴다.
  // 판정 스냅샷을 함께 저장해 내보내기 후 미탐/오탐 분석에 쓴다. 글당 1건, 재클릭은 취소.
  const FB_PREFIX = 'ncsfb:';
  let fbMap = {}; // postKey → 레코드 (이 페이지의 메모리 뷰)
  const fbChipsByKey = new Map(); // postKey → 칩 상태 갱신 함수 목록(카드+바 동시 존재 가능)
  const verdictByKey = new Map(); // postKey → 최근 판정(스냅샷용)
  const FB_LABELS = { ai: 'AI', ad: '광고', good: '좋은글' };
  const FB_MAX = 2000;

  async function setFeedback(post, label) {
    const key = post.blogId + '/' + post.logNo;
    if (label) {
      const v = verdictByKey.get(key);
      const rec = {
        label,
        at: Date.now(),
        blogId: post.blogId,
        logNo: post.logNo,
        title: (post.title || '').slice(0, 80),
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
      let ok = await cacheSet({ [FB_PREFIX + key]: rec });
      if (!ok) {
        // 쿼터 초과 가능성 — 백그라운드에 캐시 정리를 요청하고 1회 재시도
        await bgSend({ type: 'NCS_PRUNE_STORAGE' });
        ok = await cacheSet({ [FB_PREFIX + key]: rec });
        if (!ok) log('피드백 저장 실패(저장 공간 부족?) — 이 페이지에서는 메모리로만 유지');
      }
      // 상한 초과 시 오래된 것부터 정리
      const keys = Object.keys(fbMap);
      if (keys.length > FB_MAX) {
        const drop = keys
          .sort((a, b) => (fbMap[a].at || 0) - (fbMap[b].at || 0))
          .slice(0, keys.length - FB_MAX);
        drop.forEach((k) => delete fbMap[k]);
        cacheRemove(drop.map((k) => FB_PREFIX + k));
      }
    } else {
      delete fbMap[key];
      await cacheRemove(FB_PREFIX + key);
    }
    (fbChipsByKey.get(key) || []).forEach((r) => r.fn());
  }

  // 시작 시 피드백 로드 + 구형 단일 맵('ncs:feedback') 마이그레이션
  async function loadFeedback() {
    const all = await cacheGetAll();
    fbMap = {};
    for (const k of Object.keys(all)) {
      if (k.startsWith(FB_PREFIX)) fbMap[k.slice(FB_PREFIX.length)] = all[k];
    }
    const legacy = all['ncs:feedback'];
    if (legacy && typeof legacy === 'object') {
      const put = {};
      for (const k of Object.keys(legacy)) {
        if (!fbMap[k]) {
          fbMap[k] = legacy[k];
          put[FB_PREFIX + k] = legacy[k];
        }
      }
      if (Object.keys(put).length) await cacheSet(put);
      cacheRemove('ncs:feedback');
    }
  }

  // 다른 탭/팝업이 피드백을 바꾸면 이 탭의 해당 칩만 따라 갱신 (키 단위)
  if (hasChrome && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      for (const k of Object.keys(changes)) {
        if (!k.startsWith(FB_PREFIX)) continue;
        const key = k.slice(FB_PREFIX.length);
        if (changes[k].newValue) fbMap[key] = changes[k].newValue;
        else delete fbMap[key];
        (fbChipsByKey.get(key) || []).forEach((r) => r.wrap.isConnected && r.fn());
      }
    });
  }

  function makeFbChips(post) {
    const key = post.blogId + '/' + post.logNo;
    const wrap = document.createElement('span');
    wrap.className = 'ncs-fb';
    wrap.setAttribute('data-ncs-ui', '1');
    const btns = {};
    for (const label of Object.keys(FB_LABELS)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ncs-fb-btn ncs-fb-' + label;
      b.textContent = FB_LABELS[label];
      b.title = '이 글 피드백: ' + FB_LABELS[label] + ' (다시 누르면 취소)';
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const cur = fbMap[key] && fbMap[key].label;
        setFeedback(post, cur === label ? null : label);
      });
      btns[label] = b;
      wrap.appendChild(b);
    }
    const refresh = () => {
      const cur = fbMap[key] && fbMap[key].label;
      for (const l in btns) btns[l].classList.toggle('ncs-on', cur === l);
    };
    // 블로그 단위 차단 버튼 — 누르면 이 블로그의 모든 글을 항상 숨김(해제는 팝업/설정)
    const blockBtn = document.createElement('button');
    blockBtn.type = 'button';
    blockBtn.className = 'ncs-fb-btn ncs-fb-block';
    blockBtn.textContent = '차단';
    blockBtn.title = '이 블로그(' + post.blogId + ') 항상 숨김 — 해제는 팝업이나 설정에서';
    blockBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setBlocked(post.blogId, true);
    });
    wrap.appendChild(blockBtn);

    // 재렌더로 떨어져 나간 옛 칩의 갱신 함수는 청소하면서 등록
    const arr = (fbChipsByKey.get(key) || []).filter((r) => r.wrap.isConnected);
    arr.push({ wrap, fn: refresh });
    fbChipsByKey.set(key, arr);
    refresh();
    return wrap;
  }

  function attachFbChips(entry) {
    const c = entry.container;
    if (c.querySelector(':scope > .ncs-fb')) return;
    c.classList.add('ncs-fb-host');
    c.appendChild(makeFbChips(entry));
  }

  // 툴바 배지·팝업 표시용으로 탭 통계를 백그라운드에 전달
  let tabStatsTimer = null;
  function sendTabStats() {
    clearTimeout(tabStatsTimer);
    tabStatsTimer = setTimeout(() => {
      if (dead) return;
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
        chrome.runtime.sendMessage(
          { type: 'NCS_TAB_STATS', stats: { ...tabStats }, enabled: S.enabled !== false },
          () => void chrome.runtime.lastError // 수신자 없을 때 경고 무시
        );
      } catch (e) {
        /* 확장 컨텍스트 무효화 등 — 무시 */
      }
    }, 300);
  }

  // ---------------------------------------------------------------- storage
  function loadSettings() {
    return new Promise((resolve) => {
      if (!hasChrome || !chrome.storage) return resolve({ ...NCS.DEFAULT_SETTINGS });
      try {
        chrome.storage.sync.get(NCS.DEFAULT_SETTINGS, (v) => {
          void chrome.runtime.lastError;
          resolve(v || { ...NCS.DEFAULT_SETTINGS });
        });
      } catch (e) {
        resolve({ ...NCS.DEFAULT_SETTINGS });
      }
    });
  }
  function cacheGet(key) {
    return new Promise((resolve) => {
      if (!hasChrome || !chrome.storage) return resolve(undefined);
      chrome.storage.local.get(key, (o) => {
        void chrome.runtime.lastError;
        resolve(o ? o[key] : undefined);
      });
    });
  }
  function cacheSet(obj) {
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
  function cacheRemove(keys) {
    return new Promise((resolve) => {
      if (!hasChrome || !chrome.storage) return resolve(false);
      try {
        chrome.storage.local.remove(keys, () => resolve(!chrome.runtime.lastError));
      } catch (e) {
        resolve(false);
      }
    });
  }
  function cacheGetAll() {
    return new Promise((resolve) => {
      if (!hasChrome || !chrome.storage) return resolve({});
      try {
        chrome.storage.local.get(null, (o) => {
          void chrome.runtime.lastError;
          resolve(o || {});
        });
      } catch (e) {
        resolve({});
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
        resolve(null);
      }
    });
  }
  async function bumpStats(delta) {
    const key = 'ncs:stats';
    const cur = (await cacheGet(key)) || { ads: 0, sponsored: 0, slop: 0, badged: 0, checked: 0 };
    for (const k of Object.keys(delta)) cur[k] = (cur[k] || 0) + delta[k];
    await cacheSet({ [key]: cur });
  }

  // ------------------------------------------------------------------ utils
  const log = (...a) => {
    if (S.debug) console.log('[NCS]', ...a);
  };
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
    for (let i = 0; i < 5 && el && el !== document.body; i++) {
      if (countDistinctPosts(el) > 1) break;
      best = el;
      el = el.parentElement;
    }
    return best;
  }

  // ------------------------------------------------------------------- 광고
  function hideOutright(el, reason) {
    el.classList.add('ncs-removed');
    el.setAttribute('data-ncs-ad', reason);
    log('광고 숨김:', reason, el);
  }

  function hideAdSections(scope) {
    if (!S.hideAds) return;
    // (a) 섹션 제목 라벨 기반
    const headers = scope.querySelectorAll('h1,h2,h3,h4,strong,span,a');
    headers.forEach((h) => {
      if (h.closest('[data-ncs-ad]')) return;
      const t = (h.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 14) return;
      if (!NCS.AD_SECTION_LABELS.some((l) => t === l || t.startsWith(l + ' '))) return;
      const sec =
        h.closest('section') ||
        h.closest('.api_subject_bx') ||
        nthParent(h, 3);
      if (
        sec &&
        sec !== document.body &&
        !sec.hasAttribute('data-ncs-ad') &&
        sec.querySelector('a')
      ) {
        hideOutright(sec, 'ad_section:' + t);
        stats.ads += 1;
        tabStats.ads += 1;
      }
    });
    // (b) 항목 단위 '광고' 칩
    scope.querySelectorAll('span,em,i,b,a').forEach((el) => {
      if (el.closest('[data-ncs-ad]')) return;
      const t = (el.textContent || '').trim();
      if (!NCS.AD_ITEM_LABELS.includes(t)) return;
      const item = el.closest('li') || findContainer(el);
      if (item && item !== document.body && !item.hasAttribute('data-ncs-ad')) {
        hideOutright(item, 'ad_item');
        stats.ads += 1;
        tabStats.ads += 1;
      }
    });
  }

  // ------------------------------------------------------------- 접기/배지 UI
  function labelSignals(sl) {
    if (!sl || !sl.signals) return '';
    return sl.signals
      .filter((s) => s.pts > 0)
      .slice(0, 4)
      .map((s) => NCS.SIGNAL_LABELS[s.id] || s.id)
      .join(' · ');
  }

  // 숨긴 항목 레지스트리 — 검색 목록에는 표시하지 않고 팝업에서만 확인한다
  const collapsedItems = [];
  let itemSeq = 0;

  function titleOf(entry) {
    if (entry.title) return entry.title;
    // 첫 앵커가 썸네일이라 텍스트가 없으면, 같은 글을 가리키는 앵커 중 가장 긴 텍스트 사용
    let best = '';
    entry.container.querySelectorAll('a[href*="blog.naver.com"]').forEach((a) => {
      const p = parseBlogHref(a.getAttribute('href') || '');
      if (p && p.blogId === entry.blogId && p.logNo === entry.logNo) {
        const t = (a.textContent || '').trim();
        if (t.length > best.length) best = t;
      }
    });
    return best || `${entry.blogId}/${entry.logNo}`;
  }

  function collapseItem(entry, kindClass, message, detail) {
    const c = entry.container;
    if (c.hasAttribute('data-ncs-collapsed')) return;
    c.setAttribute('data-ncs-collapsed', '1');
    const id = ++itemSeq;
    c.setAttribute('data-ncs-id', String(id));
    c.classList.add('ncs-removed'); // 목록에서 완전히 숨김 — 확인·피드백은 팝업에서
    collapsedItems.push({
      id,
      el: c, // 재렌더로 교체됐는지 확인용(팝업 응답에서는 제외)
      kind: kindClass.replace('ncs-kind-', ''), // sponsored | slop | blocked
      hidden: true,
      title: titleOf(entry).slice(0, 80),
      blogId: entry.blogId,
      logNo: entry.logNo,
      msg: message,
      detail: (detail || '').slice(0, 160),
    });
    sendTabStats();
  }

  // ---- 블로그 차단/해제 (팝업·카드 칩 공용) ----
  async function setBlocked(blogId, blocked) {
    const list = new Set(S.blockBlogs || []);
    if (blocked) list.add(blogId);
    else list.delete(blogId);
    S.blockBlogs = [...list];
    if (hasChrome && chrome.storage)
      chrome.storage.sync.set({ blockBlogs: S.blockBlogs }, () => void chrome.runtime.lastError);
    if (blocked) {
      // 이미 화면에 있는 같은 블로그 글도 즉시 숨김
      for (const [, entry] of entriesByKey) {
        if (entry.blogId === blogId)
          collapseItem(entry, 'ncs-kind-blocked', '차단한 블로그 — 숨김', blogId);
      }
    } else {
      for (let i = collapsedItems.length - 1; i >= 0; i--) {
        const it = collapsedItems[i];
        if (it.kind === 'blocked' && it.blogId === blogId) {
          if (it.el) {
            it.el.classList.remove('ncs-removed');
            it.el.removeAttribute('data-ncs-collapsed');
          }
          collapsedItems.splice(i, 1);
        }
      }
    }
    sendTabStats();
  }

  function badgeItem(entry, text, title) {
    const c = entry.container;
    if (c.querySelector(':scope > .ncs-badge')) return;
    const badge = document.createElement('span');
    badge.className = 'ncs-badge';
    badge.setAttribute('data-ncs-ui', '1');
    badge.textContent = text;
    if (title) badge.title = title;
    c.insertBefore(badge, c.firstChild);
    c.classList.add('ncs-badged');
  }

  // -------------------------------------------------------------- 판정 적용
  function applyVerdict(entry, verdict) {
    const sp = verdict.sp || {};
    const sl = verdict.sl || { score: 0, signals: [] };
    const sponsoredHit = S.filterSponsored && sp.sponsored;
    const slopCollapse = S.filterSlop && sl.score >= S.slopCollapseThreshold;
    const slopBadge = S.filterSlop && sl.score >= S.slopBadgeThreshold;

    if (sponsoredHit || slopCollapse) {
      const parts = [];
      if (sponsoredHit) parts.push('협찬·대가성 문구 감지');
      if (slopCollapse) parts.push(`AI/저품질 의심 ${sl.score}점`);
      const detailParts = [];
      if (sponsoredHit && sp.matches && sp.matches.length) {
        detailParts.push(`문구: "${sp.matches[0]}"` + (sp.negation ? ' (내돈내산 표기 병존)' : ''));
      }
      if (slopCollapse) detailParts.push(labelSignals(sl));

      if (sponsoredHit && S.sponsoredAction === 'badge' && !slopCollapse) {
        badgeItem(entry, '협찬 의심', detailParts.join(' / '));
        stats.badged += 1;
        tabStats.badged += 1;
        sendTabStats();
      } else {
        // 'hide'와 구버전 'collapse' 모두 완전 숨김 — 확인·피드백은 팝업에서
        collapseItem(
          entry,
          sponsoredHit ? 'ncs-kind-sponsored' : 'ncs-kind-slop',
          parts.join(' + ') + ' — 숨김',
          detailParts.join(' / ')
        );
      }
      if (sponsoredHit) { stats.sponsored += 1; tabStats.sponsored += 1; }
      if (slopCollapse) { stats.slop += 1; tabStats.slop += 1; }
      sendTabStats();
      return;
    }

    if (slopBadge) {
      badgeItem(entry, `AI 의심 ${sl.score}점`, labelSignals(sl));
      stats.badged += 1;
      tabStats.badged += 1;
      sendTabStats();
    }
  }

  async function processItem(entry) {
    const { blogId, logNo } = entry;

    // 판정과 무관하게 모든 블로그 카드에 피드백 진입점 부착(호버 시 표시)
    attachFbChips(entry);

    if ((S.allowBlogs || []).includes(blogId)) {
      log('허용 목록:', blogId);
      return;
    }
    if ((S.blockBlogs || []).includes(blogId)) {
      collapseItem(entry, 'ncs-kind-blocked', '차단한 블로그 — 숨김', blogId);
      return;
    }
    if (!S.filterSponsored && !S.filterSlop) return;

    const key = `ncs:v${NCS.VERSION}:${blogId}:${logNo}`;
    let verdict = await cacheGet(key);
    if (dead) return;
    const fresh = verdict && Date.now() - verdict.t < S.cacheTtlHours * 3600e3;

    if (!fresh) {
      if (checksThisPage >= S.maxChecksPerPage) {
        log('페이지 검사 상한 도달, 건너뜀:', blogId, logNo);
        return;
      }
      checksThisPage += 1;

      const resp = await bgSend({
        type: 'NCS_FETCH_POST',
        blogId,
        logNo,
        wantRss: !!(S.useRss && S.filterSlop),
        rssTtlHours: S.rssTtlHours,
      });
      if (dead) return;
      if (!resp || !resp.ok || !resp.html) {
        entry.container.setAttribute('data-ncs-state', 'error');
        log('본문 확보 실패:', blogId, logNo, resp && resp.error);
        return;
      }
      let post;
      try {
        post = NCS.extractPost(resp.html);
      } catch (e) {
        entry.container.setAttribute('data-ncs-state', 'parse-error');
        return;
      }
      // RSS: 캐시 히트면 통계가 바로 오고, 신규면 XML을 받아 여기서 파싱 후 통계만 돌려보내 캐시
      let rss = resp.rssStats || null;
      if (!rss && resp.rss) {
        const rssItems = NCS.parseRss(resp.rss);
        rss = rssItems ? NCS.rssStats(rssItems) : null;
        if (rss) bgSend({ type: 'NCS_CACHE_RSS_STATS', blogId, stats: rss });
      }

      const sp = NCS.detectSponsored({
        text: post.text,
        imgSrcs: post.imgSrcs,
        linkHrefs: post.linkHrefs,
      });
      const sl = NCS.scoreSlop({
        text: post.text,
        imageCount: post.imageCount,
        title: post.title || entry.title,
        query: getQuery(),
        imgSrcs: post.imgSrcs,
        rss,
      });

      verdict = {
        t: Date.now(),
        len: post.text.length,
        img: post.imageCount,
        sp: { sponsored: sp.sponsored, matches: sp.matches.slice(0, 3), negation: sp.negation },
        sl: { score: sl.score, signals: sl.signals },
        rss: rss ? { ppd: rss.postsPerDay, cats: rss.categoryCount } : null,
      };
      const cached = await cacheSet({ [key]: verdict });
      if (!cached && !prunedThisSession) {
        // 쿼터 초과 신호 — 세션당 1회만 정리 요청(판정은 메모리로 계속 진행)
        prunedThisSession = true;
        bgSend({ type: 'NCS_PRUNE_STORAGE' });
      }
      stats.checked += 1;
      tabStats.checked += 1;
      sendTabStats();
      log('판정:', blogId, logNo, verdict);
    } else {
      log('캐시 사용:', blogId, logNo, verdict);
    }

    verdictByKey.set(blogId + '/' + logNo, verdict);
    entry.container.setAttribute('data-ncs-state', 'done');
    applyVerdict(entry, verdict);
  }

  // ------------------------------------------------------------------- scan
  function findBlogItems(scope) {
    const entries = [];
    const anchors = scope.querySelectorAll(
      'a[href*="blog.naver.com"], a[href*="m.blog.naver.com"]'
    );
    anchors.forEach((a) => {
      if (a.closest('[data-ncs-ui]')) return; // 우리 UI 내부
      if (a.closest('[data-ncs-ad]')) return; // 이미 광고로 숨김
      const parsed = parseBlogHref(a.getAttribute('href') || a.href || '');
      if (!parsed) return;
      const postKey = parsed.blogId + '/' + parsed.logNo;
      if (seenPosts.has(postKey)) return;
      const container = findContainer(a);
      if (!container || container.hasAttribute('data-ncs-done')) return;
      seenPosts.add(postKey);
      container.setAttribute('data-ncs-done', '1');
      const entry = {
        ...parsed,
        container,
        title: (a.textContent || '').trim(),
      };
      entriesByKey.set(postKey, entry);
      entries.push(entry);
    });
    return entries;
  }

  // 네이버가 결과 블록을 다시 그리면(리액트 하이드레이션·무한스크롤) 주입한 UI가 사라진다.
  // 컨테이너째 교체된 글은 재처리 대상으로 되돌리고(판정은 캐시라 빠름),
  // 칩만 지워진 컨테이너에는 칩을 다시 붙인다.
  function reattachLostUi() {
    for (const [key, entry] of entriesByKey) {
      if (!entry.container.isConnected) {
        entriesByKey.delete(key);
        seenPosts.delete(key);
      } else if (!entry.container.querySelector(':scope > .ncs-fb')) {
        attachFbChips(entry);
      }
    }
  }

  let scanScheduled = false;
  function scan() {
    if (!S.enabled || dead) return;
    const before = { ...stats };
    reattachLostUi();
    hideAdSections(document);
    const items = findBlogItems(document);
    items.forEach((entry) => {
      processItem(entry).catch((e) => log('처리 오류', e));
    });
    const adDelta = stats.ads - before.ads;
    if (adDelta > 0) bumpStats({ ads: adDelta });
    sendTabStats(); // 0건이어도 전송해 "동작 중" 배지를 띄운다
    if (items.length) log(`스캔: 블로그 결과 ${items.length}건 처리 시작`);
  }

  // ------------------------------------------------------------------- main
  let dead = false;
  let mo = null;
  let statsTimer = null;

  const ready = (async () => {
    S = await loadSettings();
    await loadFeedback();
    if (!S.enabled || dead) {
      log('비활성 상태');
      sendTabStats(); // 배지를 비우도록 알림
      return;
    }
    scan();

    const debounced = debounce(() => {
      scanScheduled = false;
      if (!dead) scan();
    }, 250);
    mo = new MutationObserver((muts) => {
      // 우리 UI '추가'만으로는 재스캔하지 않음. 단, 우리 UI가 '제거'됐다면
      // (네이버 재렌더가 지운 것) 복구를 위해 재스캔한다.
      const relevant = muts.some(
        (m) =>
          [...m.addedNodes].some(
            (n) => n.nodeType === 1 && !n.hasAttribute?.('data-ncs-ui')
          ) ||
          [...m.removedNodes].some(
            (n) => n.nodeType === 1 && n.hasAttribute?.('data-ncs-ui')
          )
      );
      if (relevant && !scanScheduled) {
        scanScheduled = true;
        debounced();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    // 판정 통계 반영(지연 합산)
    statsTimer = setInterval(() => {
      const d = {};
      for (const k of ['sponsored', 'slop', 'badged', 'checked']) {
        if (stats[k] > 0) {
          d[k] = stats[k];
          stats[k] = 0;
        }
      }
      if (Object.keys(d).length) bumpStats(d);
    }, 4000);
  })();

  // 팝업이 현재 탭 상태를 물어볼 때 응답
  if (hasChrome && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === 'NCS_GET_TAB_STATS') {
        sendResponse({
          ok: true,
          enabled: S.enabled !== false,
          stats: { ...tabStats },
          items: collapsedItems
            .filter((it) => !it.el || it.el.isConnected) // 재렌더로 사라진 옛 행 제외
            .slice(-50)
            .map(({ el, ...it }) => ({
              ...it,
              fb: (fbMap[it.blogId + '/' + it.logNo] || {}).label || null,
            })),
        });
      }
      if (msg && msg.type === 'NCS_BLOCK_BLOG') {
        setBlocked(msg.blogId, !!msg.block).then(() => sendResponse({ ok: true }));
        return true; // 비동기 응답
      }
      if (msg && msg.type === 'NCS_SET_FEEDBACK') {
        // 팝업의 접힌/숨김 글 목록에서 온 피드백 — 여기(콘텐츠)가 판정 스냅샷·검색어를 알고 있다
        const found = collapsedItems.find(
          (it) => it.blogId === msg.blogId && it.logNo === msg.logNo
        );
        setFeedback(
          { blogId: msg.blogId, logNo: msg.logNo, title: (found && found.title) || '' },
          msg.label || null
        ).then(() => sendResponse({ ok: true }));
        return true; // 비동기 응답
      }
      if (msg && msg.type === 'NCS_LOCATE') {
        const el = document.querySelector(`[data-ncs-id="${Number(msg.id)}"]`);
        if (!el) return sendResponse({ ok: false });
        const bar =
          el.previousElementSibling && el.previousElementSibling.classList.contains('ncs-bar')
            ? el.previousElementSibling
            : el;
        if (bar.scrollIntoView) bar.scrollIntoView({ behavior: 'smooth', block: 'center' });
        bar.classList.add('ncs-flash');
        setTimeout(() => bar.classList.remove('ncs-flash'), 2400);
        sendResponse({ ok: true });
      }
    });
  }

  function destroy() {
    dead = true;
    if (mo) mo.disconnect();
    if (statsTimer) clearInterval(statsTimer);
    clearTimeout(tabStatsTimer);
    delete root.__ncsLoaded;
  }

  // 테스트/디버깅용 훅
  root.__ncs = { ready, rescan: scan, stats, tabStats, items: collapsedItems, parseBlogHref, findContainer, destroy };
})(typeof self !== 'undefined' ? self : globalThis);
