/* 설정 페이지 로직 */
(function () {
  'use strict';
  const D = NCS.DEFAULT_SETTINGS;
  const $ = (id) => document.getElementById(id);
  const bools = ['enabled', 'hideAds', 'filterSponsored', 'filterSlop', 'useRss', 'debug'];
  const nums = ['slopCollapseThreshold', 'slopBadgeThreshold', 'cacheTtlHours'];
  const lists = ['allowBlogs', 'blockBlogs'];

  function load() {
    chrome.storage.sync.get(D, (s) => {
      void chrome.runtime.lastError;
      bools.forEach((k) => ($(k).checked = !!s[k]));
      nums.forEach((k) => ($(k).value = s[k]));
      // 구버전 'collapse' 저장값은 hide로 취급
      $('sponsoredAction').value = s.sponsoredAction === 'badge' ? 'badge' : 'hide';
      lists.forEach((k) => ($(k).value = (s[k] || []).join('\n')));
      reflectMaster();
    });
    chrome.storage.local.get('ncs:stats', (o) => {
      void chrome.runtime.lastError;
      const st = o['ncs:stats'] || {};
      const base =
        `누적 — 광고 숨김 ${st.ads || 0} · 협찬 숨김 ${st.sponsored || 0} · ` +
        `AI 의심 숨김 ${st.slop || 0} · 배지 ${st.badged || 0} · 본문 검사 ${st.checked || 0}건`;
      $('stats').textContent = base;
      // 저장 공간 사용량 — 10MB 쿼터가 차면 피드백 저장이 실패하므로 상시 노출
      if (chrome.storage.local.getBytesInUse) {
        chrome.storage.local.getBytesInUse(null, (b) => {
          void chrome.runtime.lastError;
          $('stats').textContent = base + ` · 저장 공간 ${(b / 1048576).toFixed(1)}MB / 10MB`;
        });
      }
    });
  }

  function save() {
    const out = {};
    bools.forEach((k) => (out[k] = $(k).checked));
    nums.forEach((k) => (out[k] = Math.max(0, parseInt($(k).value, 10) || D[k])));
    out.sponsoredAction = $('sponsoredAction').value;
    lists.forEach((k) => {
      out[k] = $(k).value.split('\n').map((s) => s.trim()).filter(Boolean);
    });
    chrome.storage.sync.set(out, () => {
      void chrome.runtime.lastError;
      const el = $('saved');
      el.classList.add('on');
      setTimeout(() => el.classList.remove('on'), 2500);
    });
  }

  function clearCache() {
    chrome.storage.local.get(null, (all) => {
      void chrome.runtime.lastError;
      // 모든 버전의 판정 캐시(ncs:vN:)와 RSS 캐시만 지운다 — 통계·피드백은 유지
      const keys = Object.keys(all).filter(
        (k) => /^ncs:v\d+:/.test(k) || k.startsWith('ncsrss:')
      );
      chrome.storage.local.remove(keys, () => {
        void chrome.runtime.lastError;
        $('clearCache').textContent = `비웠습니다 (${keys.length}건)`;
        setTimeout(() => ($('clearCache').textContent = '판정 캐시 비우기'), 2500);
      });
    });
  }

  // ---- 피드백 데이터 (글마다 'ncsfb:' 키로 저장, 구형 단일 맵도 집계에 포함) ----
  function readFb(cb) {
    chrome.storage.local.get(null, (all) => {
      void chrome.runtime.lastError;
      const m = {};
      for (const k of Object.keys(all || {})) {
        if (k.startsWith('ncsfb:')) m[k.slice(6)] = all[k];
      }
      const legacy = all && all['ncs:feedback'];
      if (legacy) for (const k of Object.keys(legacy)) if (!m[k]) m[k] = legacy[k];
      cb(m);
    });
  }
  function loadFb() {
    readFb((m) => {
      const n = Object.keys(m).length;
      const c = { ai: 0, ad: 0, good: 0 };
      Object.values(m).forEach((r) => {
        if (c[r.label] != null) c[r.label] += 1;
      });
      $('fbinfo').textContent = n
        ? `수집 ${n}건 — AI ${c.ai} · 광고 ${c.ad} · 좋은 글 ${c.good}`
        : '아직 수집된 피드백이 없습니다. 검색 결과 카드에 마우스를 올리면 버튼이 나타납니다.';
    });
    chrome.storage.local.get('ncs:lastFlush', (o) => {
      void chrome.runtime.lastError;
      const f = o['ncs:lastFlush'];
      if (!f) {
        $('fbsync').textContent = '자동 동기화 기록 없음 — 호스트 등록 전이거나 피드백이 아직 없습니다';
        return;
      }
      const when = new Date(f.t).toLocaleString('ko-KR');
      $('fbsync').textContent = f.ok
        ? `마지막 동기화 성공 — ${when} · ${f.count}건`
        : `마지막 동기화 실패 — ${when} · ${f.error || '원인 미상'} (install_native_host.sh 실행 여부 확인)`;
    });
  }
  function flushFb() {
    $('fbFlush').textContent = '동기화 중…';
    chrome.runtime.sendMessage({ type: 'NCS_FLUSH_FEEDBACK' }, (st) => {
      void chrome.runtime.lastError;
      $('fbFlush').textContent = '지금 파일로 동기화';
      loadFb();
    });
  }
  function exportFb() {
    readFb((m) => {
      const rows = Object.values(m).sort((a, b) => a.at - b.at);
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
    if (!confirm('수집한 피드백을 모두 삭제할까요? 내보내지 않은 데이터는 복구할 수 없습니다.')) return;
    chrome.storage.local.get(null, (all) => {
      void chrome.runtime.lastError;
      const keys = Object.keys(all || {}).filter((k) => k.startsWith('ncsfb:'));
      keys.push('ncs:feedback');
      chrome.storage.local.remove(keys, () => {
        void chrome.runtime.lastError;
        loadFb();
      });
    });
  }

  // 마스터 스위치 off 시 하위 설정 비활성화 표시
  function reflectMaster() {
    const off = !$('enabled').checked;
    for (const id of ['filters-box', 'behavior-box', 'lists-box']) {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('off', off);
    }
  }
  $('enabled').addEventListener('change', reflectMaster);

  $('save').addEventListener('click', save);
  $('clearCache').addEventListener('click', clearCache);
  $('fbFlush').addEventListener('click', flushFb);
  $('fbExport').addEventListener('click', exportFb);
  $('fbClear').addEventListener('click', clearFb);
  document.addEventListener('DOMContentLoaded', () => {
    load();
    loadFb();
  });
  load();
  loadFb();
})();
