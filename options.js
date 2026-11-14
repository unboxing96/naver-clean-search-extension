/* 설정 페이지 — 모든 변경은 즉시 저장되고 열린 검색 페이지에 바로 반영된다 */
(function () {
  'use strict';
  const D = NCS.DEFAULT_SETTINGS;
  const $ = (id) => document.getElementById(id);
  const bools = ['enabled', 'hideAds', 'filterSponsored', 'filterAffiliate', 'filterSlop', 'showPageSummary', 'campaignBadge', 'useRss', 'debug'];
  const lists = ['allowBlogs', 'blockBlogs'];
  const isDev = !('update_url' in chrome.runtime.getManifest()); // 스토어 설치본에는 update_url이 있다
  let S = { ...D };

  let toastTimer = null;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), 1800);
  }
  function save(obj, msg) {
    Object.assign(S, obj);
    chrome.storage.sync.set(obj, () => {
      if (chrome.runtime.lastError) return toast('저장 실패: ' + chrome.runtime.lastError.message);
      toast(msg || '저장했어요 — 열린 검색 화면에도 바로 반영돼요');
    });
  }
  // 강도: filterLevel이 비어 있으면 저장된 숫자가 기본값(또는 이전 버전 기본값 70/45 — 자동 이전)일 때 '보통'.
  // scoring.js NCS.thresholds와 같은 규칙(이 화면은 config.js만 불러온다)
  const levelOf = (s) =>
    s.filterLevel ||
    ([{ collapse: D.slopCollapseThreshold, badge: D.slopBadgeThreshold }, ...(NCS.LEGACY_DEFAULT_THRESHOLDS || [])].some(
      (x) => Number(s.slopCollapseThreshold) === x.collapse && Number(s.slopBadgeThreshold) === x.badge
    )
      ? 'normal'
      : 'custom');

  const AFF_HINT = {
    quality: 'AI·저품질 숨김 기준 이상일 때만 숨김 — 그 아래는 ‘제휴’ 표시만 달아요 (권장)',
    hide: '제휴 링크 글은 내용과 상관없이 모두 숨겨요',
  };
  function setRadio(groupId, value) {
    document.querySelectorAll('#' + groupId + ' [role="radio"]').forEach((b) => {
      const on = (b.dataset.v || b.dataset.level) === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
  }
  // 라디오 그룹: 클릭 + 화살표 키 이동
  function radioGroup(groupId, onPick) {
    const btns = [...document.querySelectorAll('#' + groupId + ' [role="radio"]')];
    btns.forEach((b, i) => {
      b.addEventListener('click', () => onPick(b.dataset.v || b.dataset.level));
      b.addEventListener('keydown', (ev) => {
        const d = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        ev.preventDefault();
        const nb = btns[(i + d + btns.length) % btns.length];
        nb.focus();
        onPick(nb.dataset.v || nb.dataset.level);
      });
    });
  }

  function reflect() {
    bools.forEach((k) => ($(k).checked = !!S[k]));
    $('masterState').textContent = S.enabled ? '사용 중' : '꺼짐';
    $('masterWrap').classList.toggle('is-off', !S.enabled);
    setRadio('sponsoredAction', S.sponsoredAction === 'badge' ? 'badge' : 'hide');
    const affMode = S.affiliateMode === 'hide' ? 'hide' : 'quality';
    setRadio('affiliateMode', affMode);
    $('affiliateHint').textContent = AFF_HINT[affMode];
    $('cat-ads').classList.toggle('off', !S.hideAds);
    $('cat-spon').classList.toggle('off', !S.filterSponsored);
    $('cat-aff').classList.toggle('off', !S.filterAffiliate);
    $('cat-slop').classList.toggle('off', !S.filterSlop);
    $('slopCollapseThreshold').value = S.slopCollapseThreshold;
    $('slopBadgeThreshold').value = S.slopBadgeThreshold;
    $('cacheTtlHours').value = S.cacheTtlHours;
    lists.forEach((k) => {
      if (document.activeElement !== $(k)) $(k).value = (S[k] || []).join('\n');
    });
    const nAllow = (S.allowBlogs || []).length;
    const nBlock = (S.blockBlogs || []).length;
    $('allowCount').textContent = nAllow ? nAllow + '개' : '';
    $('blockCount').textContent = nBlock ? nBlock + '개' : '';
    $('listsSummary').textContent =
      nAllow || nBlock ? `항상 보이기 ${nAllow}개 · 차단 ${nBlock}개` : '항상 보이거나 항상 숨길 블로그';
    const lv = levelOf(S);
    setRadio('levels', lv);
    $('customBox').classList.toggle('show', lv === 'custom');
    const usesLevel = S.filterSlop || (S.filterAffiliate && affMode === 'quality');
    $('level-box').classList.toggle('dim', !usesLevel);
    $('main').classList.toggle('off-all', !S.enabled);
  }

  function load() {
    chrome.storage.sync.get(D, (s) => {
      void chrome.runtime.lastError;
      S = { ...D, ...s };
      reflect();
    });
  }

  // ---- 입력 → 즉시 저장 ----
  bools.forEach((k) =>
    $(k).addEventListener('change', () => {
      save({ [k]: $(k).checked });
      reflect();
    })
  );
  radioGroup('sponsoredAction', (v) => {
    save({ sponsoredAction: v });
    reflect();
  });
  radioGroup('affiliateMode', (v) => {
    save({ affiliateMode: v });
    reflect();
  });
  radioGroup('levels', (lv) => {
    const obj = { filterLevel: lv };
    if (lv === 'custom' && levelOf(S) !== 'custom') {
      // 직접 설정으로 바꾸면 현재 프리셋 값을 출발점으로 채운다
      const p = NCS.FILTER_LEVELS[levelOf(S)] || NCS.FILTER_LEVELS.normal;
      obj.slopCollapseThreshold = p.collapse;
      obj.slopBadgeThreshold = p.badge;
    }
    save(obj);
    reflect();
  });
  for (const k of ['slopCollapseThreshold', 'slopBadgeThreshold', 'cacheTtlHours']) {
    $(k).addEventListener('change', () => {
      let v = parseInt($(k).value, 10);
      if (!Number.isFinite(v)) v = D[k];
      v = k === 'cacheTtlHours' ? Math.max(1, v) : Math.min(100, Math.max(0, v));
      const obj = { [k]: v };
      if (k !== 'cacheTtlHours') obj.filterLevel = 'custom';
      save(obj);
      reflect();
    });
  }
  lists.forEach((k) =>
    $(k).addEventListener('change', () => {
      // 블로그 주소를 통째로 붙여넣어도 아이디만 뽑아 저장
      const ids = [
        ...new Set(
          $(k)
            .value.split(/[\s,]+/)
            .map((s) => {
              const m = s.match(/blog\.naver\.com\/([A-Za-z0-9_.-]+)/);
              return (m ? m[1] : s).trim();
            })
            .filter((s) => /^[A-Za-z0-9_.-]+$/.test(s))
        ),
      ];
      save({ [k]: ids });
      reflect();
    })
  );
  // 다른 곳(팝업·검색 화면의 차단 버튼)에서 바뀐 설정도 반영
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync') {
      for (const k of Object.keys(changes)) S[k] = changes[k].newValue === undefined ? D[k] : changes[k].newValue;
      reflect();
    } else if (area === 'local') {
      const ks = Object.keys(changes);
      if (ks.includes('ncs:stats')) loadStats();
      if (ks.some((k) => k.startsWith('ncsfb:'))) loadFb(); // 전체 읽기라 피드백이 바뀔 때만
    }
  });

  // ---- 통계 ----
  function loadStats() {
    chrome.storage.local.get('ncs:stats', (o) => {
      void chrome.runtime.lastError;
      const st = (o && o['ncs:stats']) || {};
      const n = (x) => (x || 0).toLocaleString('ko-KR');
      // 숫자 규칙은 팝업과 같다: 글 N건 숨김(협찬+제휴+AI·저품질+직접 숨김) · 광고 M곳
      const posts = (st.sponsored || 0) + (st.affiliate || 0) + (st.slop || 0) + (st.mine || 0) + (st.blocked || 0);
      const ico = (id) => `<svg class="ico" aria-hidden="true"><use href="#i-${id}"/></svg>`;
      const cell = (cls, icon, v, label) =>
        `<div class="kind ${cls}"><span class="row1">${ico(icon)}<b>${n(v)}</b></span><span>${label}</span></div>`;
      const foot = [`직접 숨김 ${n((st.mine || 0) + (st.blocked || 0))}건`, `표시만 단 글 ${n(st.badged)}건`];
      if (st.checked) foot.push(`살펴본 글 ${n(st.checked)}건`);
      $('stats').innerHTML =
        `<div class="stats-head"><div class="big">누적: 글 <b>${n(posts)}</b>건 숨김 · 광고 <b>${n(st.ads)}</b>곳</div></div>` +
        '<div class="kinds">' +
        cell('k-ad', 'ad', st.ads, '광고') +
        cell('k-sp', 'gift', st.sponsored, '협찬') +
        cell('k-af', 'link', st.affiliate, '제휴') +
        cell('k-ai', 'warn', st.slop, 'AI·저품질') +
        '</div>' +
        `<div class="stats-foot">${foot.join(' · ')}</div>`;
    });
    if (chrome.storage.local.getBytesInUse) {
      chrome.storage.local.getBytesInUse(null, (b) => {
        void chrome.runtime.lastError;
        $('storage').textContent = `저장 공간 ${(b / 1048576).toFixed(1)}MB / 10MB — 오래된 판정은 자동으로 정리돼요`;
      });
    }
  }

  function clearCache() {
    chrome.storage.local.get(null, (all) => {
      void chrome.runtime.lastError;
      // 모든 버전의 판정 캐시(ncs:vN:)와 RSS 캐시만 지운다 — 통계·표시 기록은 유지
      const keys = Object.keys(all || {}).filter((k) => /^ncs:v\d+:/.test(k) || k.startsWith('ncsrss:'));
      chrome.storage.local.remove(keys, () => {
        void chrome.runtime.lastError;
        toast(`판정 캐시 ${keys.length}건을 비웠어요`);
        loadStats();
      });
    });
  }

  // ---- 내가 표시한 글(피드백) ----
  function readFb(cb) {
    chrome.storage.local.get(null, (all) => {
      void chrome.runtime.lastError;
      const m = {};
      for (const k of Object.keys(all || {})) if (k.startsWith('ncsfb:')) m[k.slice(6)] = all[k];
      cb(m);
    });
  }
  function loadFb() {
    readFb((m) => {
      // 구버전 라벨 'ai'·'ad'도 숨기기로 센다
      const c = { hide: 0, good: 0 };
      Object.values(m).forEach((r) => {
        if (!r) return;
        if (r.label === 'good') c.good += 1;
        else if (r.label === 'hide' || r.label === 'ai' || r.label === 'ad') c.hide += 1;
      });
      const n = Object.keys(m).length;
      $('fbinfo').textContent = n
        ? `숨기기 ${c.hide}건 · 괜찮은 글 ${c.good}건`
        : '아직 없어요 — 검색 결과 카드 오른쪽 위 ⋯ 메뉴에서 표시할 수 있어요';
    });
    if (!isDev) return;
    chrome.storage.local.get('ncs:lastFlush', (o) => {
      void chrome.runtime.lastError;
      const f = o && o['ncs:lastFlush'];
      if (!f) {
        $('fbsync').textContent = '자동 동기화 기록 없음 — 호스트 등록 전이거나 표시한 글이 아직 없어요';
        return;
      }
      const when = new Date(f.t).toLocaleString('ko-KR');
      $('fbsync').textContent = f.ok
        ? `마지막 동기화 성공 — ${when} · ${f.count}건`
        : `마지막 동기화 실패 — ${when} · ${f.error || '원인 미상'} (install_native_host.sh 실행 여부 확인)`;
    });
  }
  function exportFb() {
    readFb((m) => {
      const rows = Object.values(m).sort((a, b) => (a.at || 0) - (b.at || 0));
      const payload = {
        exportedAt: new Date().toISOString(),
        extensionVersion: chrome.runtime.getManifest().version,
        logicVersion: NCS.VERSION,
        count: rows.length,
        feedback: rows,
      };
      const blob = new Blob([JSON.stringify(payload, null, 1)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'ncs-feedback-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
  }
  function clearFb() {
    if (!confirm('표시한 기록을 모두 삭제할까요? 숨기기·괜찮은 글 표시가 모두 풀리고 되돌릴 수 없어요.')) return;
    chrome.storage.local.get(null, (all) => {
      void chrome.runtime.lastError;
      const keys = Object.keys(all || {}).filter((k) => k.startsWith('ncsfb:'));
      keys.push('ncs:feedback');
      chrome.storage.local.remove(keys, () => {
        void chrome.runtime.lastError;
        toast('삭제했어요');
        loadFb();
      });
    });
  }
  function flushFb() {
    $('fbFlush').textContent = '동기화 중…';
    chrome.runtime.sendMessage({ type: 'NCS_FLUSH_FEEDBACK' }, () => {
      void chrome.runtime.lastError;
      $('fbFlush').textContent = '지금 파일로 동기화';
      loadFb();
    });
  }

  // ---- 데이터 처리 고지·동의(config.js CONSENT_*) + 첫 설치 안내 ----
  // 설치 직후 이 페이지가 열린다. 동의 전에는 고지 카드를 맨 위에 보여 주고, 동의하면 사용법 안내로 바꾼다.
  $('consentItems').innerHTML = NCS.CONSENT_ITEMS.map((s) => '<li>' + s + '</li>').join('');
  let welcomePending = false;
  function reflectConsent(ok) {
    $('consent').hidden = ok;
    if (!ok) $('welcome').hidden = true;
    else if (welcomePending) $('welcome').hidden = false;
  }
  chrome.storage.local.get([NCS.CONSENT_KEY, 'ncs:welcome'], (o) => {
    void chrome.runtime.lastError;
    welcomePending = !!(o && o['ncs:welcome']);
    reflectConsent(NCS.hasConsent(o && o[NCS.CONSENT_KEY]));
  });
  $('consentAgree').addEventListener('click', () => {
    chrome.storage.local.set({ [NCS.CONSENT_KEY]: { v: NCS.CONSENT_VERSION, at: Date.now() } }, () => {
      if (chrome.runtime.lastError) return toast('저장 실패: ' + chrome.runtime.lastError.message);
      welcomePending = true;
      reflectConsent(true);
      toast('시작했어요 — 열려 있는 네이버 검색 화면에도 바로 적용돼요');
    });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    // 팝업에서 동의한 경우 등
    if (area === 'local' && NCS.CONSENT_KEY in changes) reflectConsent(NCS.hasConsent(changes[NCS.CONSENT_KEY].newValue));
  });
  $('welcomeClose').addEventListener('click', () => {
    welcomePending = false;
    $('welcome').hidden = true;
    chrome.storage.local.remove('ncs:welcome', () => void chrome.runtime.lastError);
  });

  $('devbox').hidden = !isDev;
  $('ver').textContent = chrome.runtime.getManifest().version;
  if (NCS.SUPPORT_URL) {
    // 문의·오판 신고 창구(구글 폼·메일 등) — config.js에서 설정, 비어 있으면 숨김
    $('supportLink').href = NCS.SUPPORT_URL;
    $('supportWrap').hidden = false;
  }
  $('clearCache').addEventListener('click', clearCache);
  $('fbExport').addEventListener('click', exportFb);
  $('fbClear').addEventListener('click', clearFb);
  $('fbFlush').addEventListener('click', flushFb);
  load();
  loadStats();
  loadFb();
})();
