(function () {
  'use strict';
  const keys = ['enabled', 'hideAds', 'filterSponsored', 'filterSlop'];
  const $ = (id) => document.getElementById(id);

  function reflectMaster() {
    $('filters').classList.toggle('off', !$('enabled').checked);
  }

  chrome.storage.sync.get(NCS.DEFAULT_SETTINGS, (s) => {
    keys.forEach((k) => {
      const el = $(k);
      el.checked = !!s[k];
      el.addEventListener('change', () => {
        chrome.storage.sync.set({ [k]: el.checked });
        if (k === 'enabled') reflectMaster();
      });
    });
    reflectMaster();
  });

  // 클릭 편의: 스위치 트랙 클릭도 토글
  $('knob').addEventListener('click', () => {
    const el = $('enabled');
    el.checked = !el.checked;
    el.dispatchEvent(new Event('change'));
  });

  // 현재 탭의 실제 동작 상태 조회
  function renderTabState() {
    const box = $('tabstate');
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || tab.id == null) {
        box.textContent = '탭 정보를 가져올 수 없습니다';
        return;
      }
      chrome.tabs.sendMessage(tab.id, { type: 'NCS_GET_TAB_STATS' }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          box.className = 'na';
          box.textContent = '이 페이지에서는 동작하지 않습니다 (네이버 검색 결과 페이지에서 동작)';
          return;
        }
        if (!resp.enabled) {
          box.className = 'na';
          box.textContent = '이 탭: 전체 사용이 꺼진 상태로 로드됨 — 켠 뒤 새로고침하세요';
          return;
        }
        const s = resp.stats || {};
        box.className = '';
        box.innerHTML =
          '이 탭에서 — 광고 숨김 <span class="num">' + (s.ads || 0) + '</span> · ' +
          '협찬 접음 <span class="num">' + (s.sponsored || 0) + '</span> · ' +
          'AI 접음 <span class="num">' + (s.slop || 0) + '</span> · ' +
          '본문 검사 <span class="num">' + (s.checked || 0) + '</span>건';
        renderItems(tab.id, resp.items || []);
      });
    });
  }

  const KIND_LABEL = { sponsored: '협찬', slop: 'AI', blocked: '차단' };
  // 주기 갱신이 목록을 다시 그리면 클릭 중인 행이 교체되어 클릭이 유실된다.
  // 내용이 실제로 바뀌었을 때만 다시 그린다.
  let lastItemsSig = '';
  function renderItems(tabId, items) {
    const wrap = $('items');
    const list = $('itemlist');
    if (!items.length) {
      wrap.hidden = true;
      lastItemsSig = '';
      return;
    }
    const sig = items.map((it) => it.id).join(',');
    if (sig === lastItemsSig && !wrap.hidden) return;
    lastItemsSig = sig;
    wrap.hidden = false;
    list.textContent = '';
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'item';
      row.title =
        (it.msg || '') + (it.detail ? '\n' + it.detail : '') + '\n' + it.blogId + ' — 클릭하면 글을 새 탭에서 엽니다';

      const chip = document.createElement('span');
      chip.className = 'chip ' + it.kind;
      chip.textContent = KIND_LABEL[it.kind] || it.kind;

      const t = document.createElement('span');
      t.className = 't';
      t.textContent = it.title;

      const go = document.createElement('span');
      go.className = 'go';
      go.textContent = '위치';
      go.title = '검색 결과 페이지에서 위치 표시';

      row.append(chip, t, go);
      // 제목/행 클릭: 글을 새 탭에서 열기
      row.addEventListener('click', () => {
        chrome.tabs.create({
          url: 'https://blog.naver.com/' + encodeURIComponent(it.blogId) + '/' + it.logNo,
        });
      });
      // '위치' 클릭: 검색 결과 페이지에서 해당 항목으로 스크롤
      go.addEventListener('click', (e) => {
        e.stopPropagation();
        chrome.tabs.sendMessage(tabId, { type: 'NCS_LOCATE', id: it.id }, () => {
          void chrome.runtime.lastError;
          window.close();
        });
      });
      list.appendChild(row);
    }
  }
  renderTabState();
  setInterval(renderTabState, 1500);

  $('openOptions').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });
})();
