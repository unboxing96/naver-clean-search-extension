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
      bools.forEach((k) => ($(k).checked = !!s[k]));
      nums.forEach((k) => ($(k).value = s[k]));
      $('sponsoredAction').value = s.sponsoredAction;
      lists.forEach((k) => ($(k).value = (s[k] || []).join('\n')));
      reflectMaster();
    });
    chrome.storage.local.get('ncs:stats', (o) => {
      const st = o['ncs:stats'] || {};
      $('stats').textContent =
        `누적 — 광고 숨김 ${st.ads || 0} · 협찬 접음 ${st.sponsored || 0} · ` +
        `AI 의심 접음 ${st.slop || 0} · 배지 ${st.badged || 0} · 본문 검사 ${st.checked || 0}건`;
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
      const el = $('saved');
      el.classList.add('on');
      setTimeout(() => el.classList.remove('on'), 2500);
    });
  }

  function clearCache() {
    chrome.storage.local.get(null, (all) => {
      const keys = Object.keys(all).filter(
        (k) => k.startsWith('ncs:v1:') || k.startsWith('ncsrss:')
      );
      chrome.storage.local.remove(keys, () => {
        $('clearCache').textContent = `비웠습니다 (${keys.length}건)`;
        setTimeout(() => ($('clearCache').textContent = '판정 캐시 비우기'), 2500);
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
  document.addEventListener('DOMContentLoaded', load);
  load();
})();
