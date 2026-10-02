/* 팝업 — 설정은 바꾸는 즉시 검색 페이지에 반영된다(콘텐츠 스크립트가 storage 변경을 구독) */
(function () {
  'use strict';
  const D = NCS.DEFAULT_SETTINGS;
  const $ = (id) => document.getElementById(id);
  const BOOL_KEYS = ['enabled', 'hideAds', 'filterSponsored', 'filterAffiliate', 'filterSlop'];
  const LEVEL_HINT = {
    lenient: '확실한 글만 숨겨요. 괜찮은 글이 가려질 일이 가장 적어요',
    normal: '권장 — 정확도와 걸러내는 양의 균형',
    strict: '더 많이 숨겨요. 가끔 괜찮은 글도 숨겨질 수 있어요',
    custom: '설정에서 직접 정한 점수 기준을 쓰는 중이에요',
  };
  const KIND_LABEL = {
    sponsored: '협찬·체험단',
    affiliate: '제휴 링크',
    slop: 'AI·저품질',
    blocked: '차단 블로그',
    mine: '내가 숨김',
  };
  const SEARCH_URL_RE = /^https:\/\/(m\.)?search\.naver\.com\//;
  let S = { ...D };
  let tabId = null;

  const levelOf = (s) =>
    s.filterLevel ||
    (s.slopCollapseThreshold === D.slopCollapseThreshold && s.slopBadgeThreshold === D.slopBadgeThreshold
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
    document.querySelectorAll(groupSel + ' button').forEach((b) => {
      const on = b.dataset[attr] === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
  }

  function reflect() {
    for (const k of BOOL_KEYS) $(k).checked = !!S[k];
    $('stateText').textContent = S.enabled ? '켜짐' : '꺼짐';
    $('filterBox').classList.toggle('dim', !S.enabled);
    for (const k of ['hideAds', 'filterSponsored', 'filterAffiliate', 'filterSlop'])
      $(k).closest('.cat').classList.toggle('off', !S[k]);
    const mode = S.affiliateMode === 'hide' ? 'hide' : 'quality';
    setRadio('#affiliateMode', 'mode', mode);
    $('affiliateOpt').hidden = !S.filterAffiliate;
    const lv = levelOf(S);
    setRadio('#level', 'level', lv);
    $('levelHint').textContent = LEVEL_HINT[lv] || '';
    // 강도는 AI·저품질 점수 기준 — 제휴 링크 '저품질만' 모드도 같은 기준을 쓴다
    const usesLevel = S.filterSlop || (S.filterAffiliate && mode === 'quality');
    $('levelBox').classList.toggle('dim', !S.enabled || !usesLevel);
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
  });
  for (const k of BOOL_KEYS) {
    $(k).addEventListener('change', () => {
      S[k] = $(k).checked;
      save({ [k]: S[k] });
      reflect();
      setTimeout(refreshTab, 250);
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
    setTimeout(refreshTab, 250);
  });
  radioGroup('affiliateMode', 'mode', (mode) => {
    S.affiliateMode = mode;
    save({ affiliateMode: mode });
    reflect();
    setTimeout(refreshTab, 250);
  });

  // ---- 데이터 처리 고지·동의(config.js CONSENT_*) ----
  // 동의 전에는 고지 내용과 '동의하고 시작'만 보여 준다(검색 화면도 아무것도 읽지 않고 대기 중).
  let consentOk = false;
  $('consentItems').innerHTML = NCS.CONSENT_ITEMS.map((s) => '<li>' + s + '</li>').join('');
  function reflectConsent(ok) {
    consentOk = ok;
    $('consentBox').hidden = ok;
    $('tab').hidden = !ok;
    $('filterBox').hidden = !ok;
    $('levelBox').hidden = !ok;
    $('switchWrap').hidden = !ok;
    $('stateText').hidden = !ok;
    if (!ok) $('itemsBox').hidden = true;
  }
  $('consentAgree').addEventListener('click', () => {
    chrome.storage.local.set({ [NCS.CONSENT_KEY]: { v: NCS.CONSENT_VERSION, at: Date.now() } }, () => {
      void chrome.runtime.lastError;
      reflectConsent(true);
      lastTabSig = '';
      setTimeout(refreshTab, 300); // 열린 검색 화면이 바로 판정을 시작한다
    });
  });

  // ---- 누적 통계 ----
  function loadTotal() {
    chrome.storage.local.get('ncs:stats', (o) => {
      void chrome.runtime.lastError;
      const st = (o && o['ncs:stats']) || {};
      const n =
        (st.ads || 0) + (st.sponsored || 0) + (st.affiliate || 0) + (st.slop || 0) + (st.mine || 0) + (st.blocked || 0);
      $('total').textContent = n ? `지금까지 ${n.toLocaleString('ko-KR')}건 걸러냈어요` : '';
    });
  }
  loadTotal();

  // ---- 현재 탭 ----
  function send(msg, cb) {
    if (tabId == null) return;
    chrome.tabs.sendMessage(tabId, msg, (r) => {
      void chrome.runtime.lastError;
      cb && cb(r);
    });
  }

  function emptyState(box, iconId, t1, t2, action) {
    const wrap = el('div', 'empty-state');
    const ill = el('div', 'ill');
    ill.innerHTML = svg(iconId);
    const txt = el('div');
    txt.append(el('p', 't1', t1), el('p', 't2', t2));
    wrap.append(ill, txt);
    box.appendChild(wrap);
    if (action) {
      action.classList.add('after-empty');
      box.appendChild(action);
    }
  }

  // 1.5초마다 갱신하지만 내용이 같으면 다시 그리지 않는다(버튼 클릭·키보드 포커스 유지)
  let lastTabSig = '';
  function renderTab(resp, url) {
    const box = $('tab');
    const isSearch = SEARCH_URL_RE.test(url || '');
    const sig = JSON.stringify([resp && resp.ok, resp && resp.enabled, resp && resp.reveal, resp && resp.stats, resp && resp.pending, isSearch]);
    if (sig === lastTabSig) return renderItems((resp && resp.ok && resp.enabled && resp.items) || []);
    lastTabSig = sig;
    box.textContent = '';
    if (!resp || !resp.ok) {
      if (isSearch) {
        const btn = el('button', 'btn primary');
        btn.type = 'button';
        btn.innerHTML = svg('refresh') + '<span>새로고침</span>';
        btn.addEventListener('click', () => {
          if (tabId != null) chrome.tabs.reload(tabId);
          window.close();
        });
        emptyState(box, 'refresh', '새로고침이 필요해요', '확장을 설치·업데이트하기 전에 열린 탭이에요.', btn);
      } else {
        const a = el('a', 'btn');
        a.href = 'https://search.naver.com/search.naver?where=nexearch';
        a.target = '_blank';
        a.rel = 'noopener';
        a.innerHTML = svg('search') + '<span>네이버 검색 열기</span>';
        emptyState(box, 'search', '네이버 검색에서 동작해요', '검색하면 여기서 걸러낸 결과를 볼 수 있어요.', a);
      }
      renderItems([]);
      return;
    }
    if (!resp.enabled) {
      emptyState(box, 'power', '지금은 꺼져 있어요', '오른쪽 위 스위치를 켜면 바로 적용돼요.');
      renderItems([]);
      return;
    }
    const s = resp.stats || {};
    const posts = (s.sponsored || 0) + (s.affiliate || 0) + (s.slop || 0) + (s.mine || 0) + (s.blocked || 0);
    const total = posts + (s.ads || 0);

    const top = el('div', 'hero-top');
    const left = el('div');
    left.appendChild(el('div', 'hero-cap', '이 페이지에서'));
    const big = el('div', 'hero-big');
    big.append(el('span', 'num', String(total)), document.createTextNode(total ? '건 숨겼어요' : '건 — 깨끗해요'));
    left.appendChild(big);
    top.appendChild(left);
    if (posts) {
      const btn = el('button', 'btn' + (resp.reveal ? ' on' : ''), resp.reveal ? '다시 숨기기' : '숨긴 글 보기');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', resp.reveal ? 'true' : 'false');
      btn.title = '숨긴 글을 검색 결과에 이유와 함께 흐리게 보여 줘요(이 페이지에서만)';
      btn.addEventListener('click', () => send({ type: 'NCS_REVEAL', on: !resp.reveal }, refreshTab));
      top.appendChild(btn);
    }
    box.appendChild(top);

    const kinds = el('div', 'kinds');
    for (const [k, label, unit] of [
      ['ads', '광고', s.ads],
      ['sponsored', '협찬', s.sponsored],
      ['affiliate', '제휴', s.affiliate],
      ['slop', 'AI·저품질', s.slop],
    ]) {
      const n = unit || 0;
      const cell = el('div', 'kind ' + k + (n ? '' : ' zero'));
      cell.append(el('b', '', String(n)), el('span', '', label));
      kinds.appendChild(cell);
    }
    box.appendChild(kinds);

    const foot = [];
    if (s.mine || s.blocked) foot.push(`직접 숨김 ${(s.mine || 0) + (s.blocked || 0)}`);
    if (s.badged) foot.push(`표시만 한 글 ${s.badged}`);
    if (resp.pending) foot.push(`검사 중 ${resp.pending}`);
    if (!total && !resp.pending) foot.push(`블로그 글 ${s.checked || 0}건을 살펴봤어요`);
    if (foot.length) box.appendChild(el('div', 'hero-foot', foot.join(' · ')));
    renderItems(resp.items || []);
  }

  // 주기 갱신이 목록을 다시 그리면 클릭 중인 행이 교체되어 클릭이 유실된다 — 내용이 바뀔 때만 다시 그림
  let lastSig = '';
  function renderItems(items) {
    const wrap = $('items');
    const sig = items.map((it) => it.key + ':' + it.kind + ':' + (it.fb || '')).join(',');
    if (sig === lastSig) return;
    lastSig = sig;
    wrap.textContent = '';
    $('itemsBox').hidden = !items.length || !consentOk;
    $('itemsCount').textContent = items.length ? String(items.length) : '';
    for (const it of items) {
      const row = el('div', 'item');
      const l1 = el('div', 'l1');
      const chip = el('span', 'chip ' + it.kind, KIND_LABEL[it.kind] || it.kind);
      const a = el('a', 't', it.title);
      a.href = 'https://blog.naver.com/' + encodeURIComponent(it.blogId) + '/' + encodeURIComponent(it.logNo);
      a.target = '_blank';
      a.rel = 'noopener';
      a.title = it.title + '\n' + it.blogId + ' — 새 탭에서 열기';
      l1.append(chip, a);
      const why = el('div', 'why', [it.msg, it.detail].filter(Boolean).join(' · '));
      why.title = why.textContent;

      const acts = el('div', 'acts');
      const mk = (cls, text, title, fn) => {
        const b = el('button', 'mini ' + cls, text);
        b.type = 'button';
        b.title = title;
        b.addEventListener('click', fn);
        acts.appendChild(b);
        return b;
      };
      const block = () =>
        mk('block', '블로그 차단', '이 블로그(' + it.blogId + ')의 글을 항상 숨겨요', () =>
          send({ type: 'NCS_BLOCK_BLOG', blogId: it.blogId, block: true }, refreshTab)
        );
      if (it.kind === 'blocked') {
        mk('block', '차단 해제', it.blogId + ' 차단을 풀고 다시 보여 줘요', () =>
          send({ type: 'NCS_BLOCK_BLOG', blogId: it.blogId, block: false }, refreshTab)
        );
      } else if (it.kind === 'mine') {
        mk('', '숨김 취소', '내가 숨긴 표시를 풀고 자동 판정으로 되돌려요', () =>
          send({ type: 'NCS_SET_FEEDBACK', blogId: it.blogId, logNo: it.logNo, label: null }, refreshTab)
        );
        block();
      } else {
        mk('good', '괜찮은 글', '잘못 숨겼어요 — 이 글은 앞으로 숨기지 않아요(이 브라우저에 저장)', () =>
          send({ type: 'NCS_SET_FEEDBACK', blogId: it.blogId, logNo: it.logNo, label: 'good' }, refreshTab)
        );
        mk('', '위치 보기', '검색 결과에서 이 글 위치로 이동해요', () => send({ type: 'NCS_LOCATE', key: it.key }, refreshTab));
        block();
      }
      row.append(l1, why, acts);
      wrap.appendChild(row);
    }
  }

  // 테스트·스크린샷용: popup.html?tab=<탭ID> 로 열면 그 탭을 대상으로 한다
  const forcedTab = Number(new URLSearchParams(location.search).get('tab')) || null;
  function refreshTab() {
    if (!consentOk) return;
    const q = forcedTab
      ? (cb) => chrome.tabs.get(forcedTab, (t) => cb(t ? [t] : []))
      : (cb) => chrome.tabs.query({ active: true, currentWindow: true }, cb);
    q((tabs) => {
      void chrome.runtime.lastError;
      const tab = tabs && tabs[0];
      if (!tab || tab.id == null) return renderTab(null, '');
      tabId = tab.id;
      chrome.tabs.sendMessage(tab.id, { type: 'NCS_GET_TAB_STATS' }, (resp) => {
        void chrome.runtime.lastError;
        renderTab(resp, tab.url || '');
      });
    });
  }
  // 동의 여부를 먼저 확인한 뒤 현재 탭을 그린다(동의 전이면 고지만 표시)
  chrome.storage.local.get(NCS.CONSENT_KEY, (o) => {
    void chrome.runtime.lastError;
    reflectConsent(NCS.hasConsent(o && o[NCS.CONSENT_KEY]));
    refreshTab();
  });
  setInterval(refreshTab, 1500);

  $('openOptions').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });
})();
