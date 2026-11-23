/* 팝업 — 설정은 바꾸는 즉시 검색 페이지에 반영된다(콘텐츠 스크립트가 storage 변경을 구독)
 *
 * 숫자 규칙(모든 화면 공통): "이 페이지: 글 N건 숨김 · 광고 M곳"
 *   N = 협찬 + 제휴 + AI·저품질 + 직접 숨김(내가 숨긴 글·차단 블로그)   — 글(블로그 포스트)
 *   M = 광고 영역 수                                                   — 광고는 '곳'
 *   타일 4개는 분류별 건수, '직접 숨김'은 타일 아래 줄에 따로 보여 합이 N과 맞는다.
 *
 * 갱신: 콘텐츠 스크립트가 판정이 바뀔 때마다 보내는 NCS_TAB_STATS(배경 스크립트 대상) 방송을 같이 듣고
 *   즉시 다시 묻는다(푸시). 못 받는 경우를 위해 가벼운 폴링을 남긴다 — 검사 중일 때만 촘촘히.
 */
(function () {
  'use strict';
  const D = NCS.DEFAULT_SETTINGS;
  const $ = (id) => document.getElementById(id);
  const BOOL_KEYS = ['enabled', 'hideAds', 'filterSponsored', 'filterAffiliate', 'filterSlop'];
  const CAT_KEYS = ['hideAds', 'filterSponsored', 'filterAffiliate', 'filterSlop'];
  const LEVEL_NAME = { lenient: '약하게', normal: '보통', strict: '강하게', custom: '직접 설정' };
  const LEVEL_HINT = {
    lenient: '가장 확실한 글만 숨겨요. 좋은 글이 숨겨질 일이 가장 적어요',
    normal: '권장 — 확실한 글만 숨기고, 애매하면 표시만 달아요',
    strict: '더 많이 숨겨요. 대신 좋은 글이 가끔 숨겨질 수 있어요',
    custom: '설정에서 직접 정한 점수 기준을 쓰는 중이에요',
  };
  // 분류: 짧은 이름 · 아이콘 · 색 클래스(src/ui-tokens.css --ncs-cat-*)
  const KIND = {
    ads: { name: '광고', icon: 'ad', cls: 'k-ad' },
    sponsored: { name: '협찬', icon: 'gift', cls: 'k-sp' },
    affiliate: { name: '제휴', icon: 'link', cls: 'k-af' },
    slop: { name: 'AI·저품질', icon: 'warn', cls: 'k-ai' },
    mine: { name: '직접', icon: 'eyeoff', cls: 'k-me' },
    blocked: { name: '차단', icon: 'ban', cls: 'k-me' },
  };
  const PAGE = 5; // 목록은 5건씩
  const SEARCH_URL_RE = /^https:\/\/(m\.)?search\.naver\.com\//;
  let S = { ...D };
  let tabId = null;

  // 강도: filterLevel이 비어 있으면 저장된 숫자가 기본값(또는 이전 버전 기본값 70/45 — 자동 이전)일 때 '보통'.
  // scoring.js NCS.thresholds와 같은 규칙(이 화면은 config.js만 불러온다)
  const levelOf = (s) =>
    s.filterLevel ||
    ([{ collapse: D.slopCollapseThreshold, badge: D.slopBadgeThreshold }, ...(NCS.LEGACY_DEFAULT_THRESHOLDS || [])].some(
      (x) => Number(s.slopCollapseThreshold) === x.collapse && Number(s.slopBadgeThreshold) === x.badge
    )
      ? 'normal'
      : 'custom');
  const save = (obj) => chrome.storage.sync.set(obj, () => void chrome.runtime.lastError);
  const svg = (id) => `<svg class="ico" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function setRadio(groupSel, attr, value) {
    const btns = [...document.querySelectorAll(groupSel + ' button')];
    const any = btns.some((b) => b.dataset[attr] === value);
    btns.forEach((b, i) => {
      const on = b.dataset[attr] === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on || (!any && i === 0) ? 0 : -1; // 선택이 없으면(직접 설정) 첫 칸으로 들어온다
    });
  }

  // ---------------------------------------------------------------- 설정
  function reflect() {
    for (const k of BOOL_KEYS) $(k).checked = !!S[k];
    $('stateText').textContent = S.enabled ? '켜짐' : '꺼짐';
    $('filterBody').classList.toggle('dim', !S.enabled);
    for (const k of CAT_KEYS) $(k).closest('.cat').classList.toggle('off', !S[k]);
    const mode = S.affiliateMode === 'hide' ? 'hide' : 'quality';
    setRadio('#affiliateMode', 'mode', mode);
    $('affiliateOpt').hidden = !S.filterAffiliate;
    const lv = levelOf(S);
    setRadio('#level', 'level', lv);
    $('levelHint').textContent = LEVEL_HINT[lv] || '';
    // 강도는 AI·저품질 점수 기준 — 제휴 링크 '기준 이상만' 모드도 같은 숨김 기준을 쓴다
    const usesLevel = S.filterSlop || (S.filterAffiliate && mode === 'quality');
    $('levelBox').classList.toggle('dim', !S.enabled || !usesLevel);
    const nOn = CAT_KEYS.filter((k) => S[k]).length;
    $('filterSummary').textContent = S.enabled
      ? `${nOn}개 분류 켜짐 · 강도 ${LEVEL_NAME[lv] || '보통'}`
      : '꺼져 있어요';
  }

  chrome.storage.sync.get(D, (s) => {
    void chrome.runtime.lastError;
    S = { ...D, ...s };
    reflect();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const k of Object.keys(changes)) S[k] = changes[k].newValue === undefined ? D[k] : changes[k].newValue;
    reflect();
    soon();
  });
  for (const k of BOOL_KEYS) {
    $(k).addEventListener('change', () => {
      S[k] = $(k).checked;
      save({ [k]: S[k] });
      reflect();
      soon();
    });
  }
  // 라디오 그룹: 클릭 + 화살표 키 이동
  function radioGroup(groupId, attr, onPick) {
    const btns = [...document.querySelectorAll('#' + groupId + ' button')];
    btns.forEach((b, i) => {
      b.addEventListener('click', () => onPick(b.dataset[attr]));
      b.addEventListener('keydown', (ev) => {
        const d = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        ev.preventDefault();
        const nb = btns[(i + d + btns.length) % btns.length];
        nb.focus();
        onPick(nb.dataset[attr]);
      });
    });
  }
  radioGroup('level', 'level', (lv) => {
    S.filterLevel = lv;
    save({ filterLevel: lv });
    reflect();
    soon();
  });
  radioGroup('affiliateMode', 'mode', (mode) => {
    S.affiliateMode = mode;
    save({ affiliateMode: mode });
    reflect();
    soon();
  });

  // ---------------------------------------------------------------- 동의
  // 동의 전에는 고지 내용과 '동의하고 시작'만 보여 준다(검색 화면도 아무것도 읽지 않고 대기 중).
  let consentOk = false;
  $('consentItems').innerHTML = NCS.CONSENT_ITEMS.map((s) => '<li>' + s + '</li>').join('');
  function reflectConsent(ok) {
    consentOk = ok;
    $('consentBox').hidden = ok;
    $('tab').hidden = !ok;
    $('filterBox').hidden = !ok;
    $('switchWrap').hidden = !ok;
    $('stateText').hidden = !ok;
  }
  $('consentAgree').addEventListener('click', () => {
    chrome.storage.local.set({ [NCS.CONSENT_KEY]: { v: NCS.CONSENT_VERSION, at: Date.now() } }, () => {
      void chrome.runtime.lastError;
      reflectConsent(true);
      lastSig = '';
      setTimeout(refreshTab, 300); // 열린 검색 화면이 바로 판정을 시작한다
    });
  });

  // ---------------------------------------------------------------- 현재 탭
  function send(msg, cb) {
    if (tabId == null) return;
    chrome.tabs.sendMessage(tabId, msg, (r) => {
      void chrome.runtime.lastError;
      cb && cb(r);
    });
  }

  // 빈 상태·오류: 아이콘 + 한 줄 제목 + 설명 + (선택) 버튼 하나
  function showState(iconId, t1, t2, action) {
    const box = $('stateBox');
    box.textContent = '';
    const wrap = el('div', 'empty');
    const ill = el('div', 'ill');
    ill.innerHTML = svg(iconId);
    const txt = el('div');
    txt.append(el('p', 't1', t1));
    if (t2) txt.append(el('p', 't2', t2));
    if (action) txt.append(action);
    wrap.append(ill, txt);
    box.appendChild(wrap);
    box.hidden = false;
    $('pageBox').hidden = true;
  }
  function actionBtn(iconId, text, primary, fn) {
    const b = el('button', 'btn' + (primary ? ' primary' : ''));
    b.type = 'button';
    b.innerHTML = svg(iconId) + '<span></span>';
    b.lastChild.textContent = text;
    b.addEventListener('click', fn);
    return b;
  }

  let resp = null; // 마지막 응답
  let filter = null; // 목록 거르기: null | ads | sponsored | affiliate | slop | mine(직접 숨김 = mine + blocked)
  let shown = PAGE;
  const openActs = new Set(); // ⋯ 를 펼친 행(key)

  const postsOf = (s) => (s.sponsored || 0) + (s.affiliate || 0) + (s.slop || 0) + (s.mine || 0) + (s.blocked || 0);
  const matches = (it) => !filter || (filter === 'mine' ? it.kind === 'mine' || it.kind === 'blocked' : it.kind === filter);

  // 폴링이 같은 내용을 다시 그리면 클릭·포커스가 끊긴다 — 내용이 바뀔 때만 다시 그림
  let lastSig = '';
  function render(r, url) {
    const isSearch = SEARCH_URL_RE.test(url || '');
    const ok = !!(r && r.ok);
    const sig = JSON.stringify([
      ok, isSearch, ok && r.enabled, ok && r.reveal, ok && r.stats, ok && r.pending,
      ok && (r.items || []).map((it) => it.key + ':' + it.kind + ':' + (it.fb || '')),
      filter, shown, [...openActs],
    ]);
    if (sig === lastSig) return;
    lastSig = sig;
    resp = ok ? r : null;
    if (!ok) {
      if (isSearch) {
        showState('refresh', '새로고침이 필요해요', '이 탭은 클린 검색을 설치·업데이트하기 전에 열렸어요. 새로고침하면 바로 걸러 드려요.',
          actionBtn('refresh', '새로고침', true, () => {
            if (tabId != null) chrome.tabs.reload(tabId);
            window.close();
          }));
      } else {
        const a = el('a', 'btn primary');
        a.href = 'https://search.naver.com/search.naver?where=nexearch';
        a.target = '_blank';
        a.rel = 'noopener';
        a.innerHTML = svg('search') + '<span>네이버 검색 열기</span>';
        showState('search', '네이버 검색에서 동작해요', '네이버에서 검색하면 숨긴 글과 광고를 여기서 볼 수 있어요.', a);
      }
      return;
    }
    if (!r.enabled) {
      showState('power', '지금은 꺼져 있어요', '켜면 이 페이지에 바로 적용돼요.',
        actionBtn('power', '켜기', true, () => {
          S.enabled = true;
          save({ enabled: true });
          reflect();
          soon();
        }));
      return;
    }
    $('stateBox').hidden = true;
    $('pageBox').hidden = false;
    renderPage(r);
  }

  let pausedUntil = 0;
  try {
    chrome.runtime.sendMessage({ type: 'NCS_STATUS' }, (st) => {
      void chrome.runtime.lastError;
      pausedUntil = (st && st.pausedUntil) || 0;
      if (pausedUntil) soon(0);
    });
  } catch (e) {
    /* 배경 스크립트가 아직 없으면 안내 없이 진행 */
  }
  function renderPage(r) {
    const focusId = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.fid : null;
    const s = r.stats || {};
    const posts = postsOf(s);
    const ads = s.ads || 0;
    const items = r.items || [];

    // 상태 안내: 화면 구조가 바뀌어 글을 못 잡는 경우 / 네이버가 요청을 제한해 쉬는 경우
    const health = $('healthNote');
    if (r.broken) {
      health.textContent = '네이버 화면 구성이 바뀌어 지금은 글을 걸러내지 못하고 있어요. 숨기는 글 없이 그대로 보여 드리고, 업데이트로 고칠게요.';
      health.hidden = false;
    } else if (pausedUntil > Date.now()) {
      const min = Math.max(1, Math.ceil((pausedUntil - Date.now()) / 60000));
      health.textContent = `네이버가 요청을 제한해 새 글 확인을 잠시 쉬고 있어요(약 ${min}분). 그동안 확인하지 못한 글은 숨기지 않고 그대로 보여 드려요.`;
      health.hidden = false;
    } else health.hidden = true;

    // 요약 한 줄
    const sum = $('summary');
    sum.innerHTML = '이 페이지: 글 <b></b>건 숨김 · 광고 <b></b>곳';
    sum.children[0].textContent = String(posts);
    sum.children[1].textContent = String(ads);

    const rb = $('revealBtn');
    rb.hidden = !posts;
    rb.setAttribute('aria-pressed', r.reveal ? 'true' : 'false');
    rb.textContent = r.reveal ? '다시 숨기기' : '숨긴 글 보기';

    $('pending').hidden = !r.pending;
    $('pendingText').textContent = r.pending ? `검사 중 ${r.pending}건` : '';

    // 타일
    for (const b of document.querySelectorAll('#tiles .tile')) {
      const k = b.dataset.k;
      const n = s[k] || 0;
      b.querySelector('b').textContent = String(n);
      b.disabled = !n && filter !== k;
      b.setAttribute('aria-pressed', filter === k ? 'true' : 'false');
      b.setAttribute('aria-label', `${KIND[k].name} ${n}${k === 'ads' ? '곳' : '건'}${n ? ' — 누르면 목록을 이 분류만 보여 줘요' : ''}`);
    }
    // 직접 숨김 · 표시만 · 살펴본 글
    const ex = $('extras');
    ex.textContent = '';
    const mine = (s.mine || 0) + (s.blocked || 0);
    if (mine) {
      const b = el('button', 'linkish', `직접 숨김 ${mine}건`);
      b.type = 'button';
      b.dataset.fid = 'f-mine';
      b.setAttribute('aria-pressed', filter === 'mine' ? 'true' : 'false');
      b.title = '내가 숨긴 글·차단한 블로그 — 누르면 목록을 이것만 보여 줘요';
      b.addEventListener('click', () => setFilter('mine'));
      ex.appendChild(b);
    }
    if (s.badged) ex.appendChild(el('span', '', `표시만 단 글 ${s.badged}건`));
    if (!posts && !ads && !r.pending) ex.appendChild(el('span', '', `블로그 글 ${s.checked || 0}건을 살펴봤어요`));
    ex.hidden = !ex.childNodes.length;
    ex.parentNode.hidden = ex.hidden && !r.pending;

    // 목록
    const list = items.filter(matches);
    const box = $('itemsBox');
    const note = $('listNote');
    note.hidden = true;
    $('clearFilter').hidden = !filter;
    if (filter === 'ads') {
      box.hidden = true;
      note.hidden = false;
      note.innerHTML = '<b></b> 광고는 검색 화면에서 바로 숨겨요. 목록에는 글만 나와요.';
      note.firstChild.textContent = `광고 ${ads}곳`;
      appendClear(note);
    } else if (!items.length) {
      box.hidden = true;
      if (!r.pending) {
        note.hidden = false;
        note.textContent = posts
          ? '숨긴 글 목록을 불러오지 못했어요. 잠시 후 다시 열어 주세요.'
          : '이 페이지에서 숨긴 글이 없어요. 깨끗한 결과예요.';
      }
    } else {
      box.hidden = false;
      $('itemsTitle').firstChild.textContent = filter ? `숨긴 글 · ${KIND[filter].name} ` : '숨긴 글 ';
      $('itemsCount').textContent = String(list.length);
      renderItems(list.slice(0, shown));
      const rest = list.length - Math.min(shown, list.length);
      $('moreWrap').hidden = rest <= 0;
      $('moreBtn').textContent = rest <= PAGE ? `더보기 ${rest}건` : `더보기 ${PAGE}건 (남은 ${rest}건)`;
    }
    if (focusId) {
      const f = document.querySelector(`[data-fid="${CSS.escape(focusId)}"]`);
      if (f && !f.disabled) f.focus();
    }
  }
  function appendClear(parent) {
    const b = el('button', 'linkish', '전체 보기');
    b.type = 'button';
    b.style.marginLeft = '8px';
    b.addEventListener('click', () => setFilter(null));
    parent.appendChild(b);
  }
  function setFilter(k) {
    filter = filter === k ? null : k;
    shown = PAGE;
    rerender();
  }
  function rerender() {
    lastSig = '';
    if (resp) render(resp, 'https://search.naver.com/');
  }
  for (const b of document.querySelectorAll('#tiles .tile')) {
    b.dataset.fid = 'tile-' + b.dataset.k;
    b.addEventListener('click', () => setFilter(b.dataset.k));
  }
  $('clearFilter').addEventListener('click', () => setFilter(null));
  $('moreBtn').addEventListener('click', () => {
    shown += PAGE;
    rerender();
  });
  $('revealBtn').addEventListener('click', () => {
    if (resp) send({ type: 'NCS_REVEAL', on: !resp.reveal }, refreshTab);
  });

  // 숨긴 글 한 행: 분류 칩 · 제목(새 탭) · 주 동작 하나 · ⋯(다른 동작 펼치기)
  function renderItems(items) {
    const wrap = $('items');
    wrap.textContent = '';
    for (const it of items) {
      const k = KIND[it.kind] || { name: it.kind, icon: 'eyeoff', cls: 'k-me' };
      const row = el('li', 'item');
      const l1 = el('div', 'l1');
      const chip = el('span', 'chip ' + k.cls);
      chip.innerHTML = svg(k.icon);
      chip.appendChild(document.createTextNode(k.name));
      const a = el('a', 't', it.title);
      a.href = 'https://blog.naver.com/' + encodeURIComponent(it.blogId) + '/' + encodeURIComponent(it.logNo);
      a.target = '_blank';
      a.rel = 'noopener';
      a.title = it.title + '\n' + it.blogId + ' — 새 탭에서 열기';
      l1.append(chip, a);

      const mk = (parent, cls, text, title, fn, fid) => {
        const b = el('button', 'act ' + cls, text);
        b.type = 'button';
        b.title = title;
        b.dataset.fid = fid + ':' + it.key;
        b.addEventListener('click', fn);
        parent.appendChild(b);
        return b;
      };
      const unblock = () => send({ type: 'NCS_BLOCK_BLOG', blogId: it.blogId, block: false }, refreshTab);
      const block = () => send({ type: 'NCS_BLOCK_BLOG', blogId: it.blogId, block: true }, refreshTab);
      const locate = () => send({ type: 'NCS_LOCATE', key: it.key }, refreshTab);
      // 주 동작: 자동 판정 → '괜찮은 글'(잘못 숨김 바로잡기), 내가 숨김 → '숨김 취소', 차단 → '차단 해제'
      if (it.kind === 'blocked') {
        mk(l1, '', '차단 해제', it.blogId + ' 차단을 풀고 다시 보여 줘요', unblock, 'p');
      } else if (it.kind === 'mine') {
        mk(l1, '', '숨김 취소', '내가 숨긴 표시를 풀고 자동 판정으로 되돌려요', () =>
          send({ type: 'NCS_SET_FEEDBACK', blogId: it.blogId, logNo: it.logNo, label: null }, refreshTab), 'p');
      } else {
        mk(l1, 'good', '괜찮은 글', '잘못 숨겼어요 — 이 글은 앞으로 숨기지 않아요(이 브라우저에 저장)', () =>
          send({ type: 'NCS_SET_FEEDBACK', blogId: it.blogId, logNo: it.logNo, label: 'good' }, refreshTab), 'p');
      }
      const isOpen = openActs.has(it.key);
      const more = mk(l1, 'more', '', '다른 동작', () => {
        if (openActs.has(it.key)) openActs.delete(it.key);
        else openActs.add(it.key);
        rerender();
      }, 'm');
      more.innerHTML = svg('dots');
      more.setAttribute('aria-label', '다른 동작: ' + it.title);
      more.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      const accId = 'acts-' + String(it.key).replace(/[^A-Za-z0-9_-]/g, '_');
      more.setAttribute('aria-controls', accId);

      // 분류는 칩이 말해 주므로 이유는 구체적인 근거(detail)를 앞세운다
      const why = el('div', 'why', it.detail || it.msg || '');
      why.title = why.textContent;
      row.append(l1, why);

      const acts = el('div', 'acts2');
      acts.id = accId;
      acts.hidden = !isOpen;
      if (isOpen) {
        const lb = mk(acts, '', '', '검색 결과에서 이 글 위치로 이동해요', locate, 'loc');
        lb.innerHTML = svg('pin') + '<span>위치 보기</span>';
        if (it.kind !== 'blocked') {
          const bb = mk(acts, 'danger', '', '이 블로그(' + it.blogId + ')의 글을 항상 숨겨요', block, 'blk');
          bb.innerHTML = svg('ban') + '<span>블로그 차단</span>';
        }
      }
      row.appendChild(acts);
      wrap.appendChild(row);
    }
  }

  // 테스트·스크린샷용: popup.html?tab=<탭ID> 로 열면 그 탭을 대상으로 한다
  const forcedTab = Number(new URLSearchParams(location.search).get('tab')) || null;
  let inflight = false;
  function refreshTab() {
    if (!consentOk || inflight) return;
    inflight = true;
    const q = forcedTab
      ? (cb) => chrome.tabs.get(forcedTab, (t) => cb(t ? [t] : []))
      : (cb) => chrome.tabs.query({ active: true, currentWindow: true }, cb);
    q((tabs) => {
      void chrome.runtime.lastError;
      const tab = tabs && tabs[0];
      if (!tab || tab.id == null) {
        inflight = false;
        return render(null, '');
      }
      tabId = tab.id;
      chrome.tabs.sendMessage(tab.id, { type: 'NCS_GET_TAB_STATS' }, (r) => {
        void chrome.runtime.lastError;
        inflight = false;
        render(r, tab.url || '');
      });
    });
  }
  // 설정을 바꾼 직후: 콘텐츠 스크립트가 다시 그릴 틈을 주고 묻는다
  let soonTimer = null;
  function soon(ms) {
    clearTimeout(soonTimer);
    soonTimer = setTimeout(refreshTab, ms == null ? 250 : ms);
  }

  // 푸시: 콘텐츠 스크립트의 NCS_TAB_STATS(배경 스크립트용 방송)는 열린 팝업에도 온다 — 응답은 하지 않는다.
  // NCS_TAB_CHANGED 는 콘텐츠 스크립트에 요청한 전용 알림(있으면 같은 방식으로 처리).
  let pushSeen = false;
  if (chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
    chrome.runtime.onMessage.addListener((msg, sender) => {
      if (!msg || (msg.type !== 'NCS_TAB_STATS' && msg.type !== 'NCS_TAB_CHANGED')) return;
      const from = sender && sender.tab && sender.tab.id;
      if (tabId != null && from !== tabId) return;
      pushSeen = true;
      soon(120);
    });
  }
  // 폴링(대비책): 검사 중이면 1.5초, 푸시를 받고 있으면 8초, 그 밖엔 4초. 팝업이 가려져 있으면 쉰다.
  function tick() {
    const delay = resp && resp.pending ? (pushSeen ? 4000 : 1500) : pushSeen ? 8000 : 4000;
    setTimeout(() => {
      if (!document.hidden) refreshTab();
      tick();
    }, delay);
  }

  // 동의 여부를 먼저 확인한 뒤 현재 탭을 그린다(동의 전이면 고지만 표시)
  chrome.storage.local.get(NCS.CONSENT_KEY, (o) => {
    void chrome.runtime.lastError;
    reflectConsent(NCS.hasConsent(o && o[NCS.CONSENT_KEY]));
    refreshTab();
    tick();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    // 설정 화면·검색 화면에서 동의한 경우
    if (area === 'local' && NCS.CONSENT_KEY in changes && !consentOk && NCS.hasConsent(changes[NCS.CONSENT_KEY].newValue)) {
      reflectConsent(true);
      soon(300);
    }
  });

  const openOptions = (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  };
  $('openOptions').addEventListener('click', openOptions);
  $('openOptionsTop').addEventListener('click', openOptions);
  // 펼친 필터 설정이 팝업 아래로 잘리지 않게 보이는 곳으로 끌어온다
  $('filterBox').addEventListener('toggle', () => {
    if ($('filterBox').open) $('filterBox').scrollIntoView({ block: 'nearest' });
  });
})();
