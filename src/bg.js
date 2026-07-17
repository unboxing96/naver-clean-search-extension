/* 네이버 클린 검색 — background service worker (MV3)
 * content script의 요청을 받아 blog.naver.com 본문/RSS를 교차 출처 fetch한다.
 * (content script는 페이지 CORS에 묶여 직접 fetch 불가)
 */
importScripts('config.js');

const MAX_CONCURRENT = 4;
const queue = [];
let active = 0;

function pump() {
  while (active < MAX_CONCURRENT && queue.length) {
    const job = queue.shift();
    active += 1;
    job()
      .catch(() => {})
      .finally(() => {
        active -= 1;
        pump();
      });
  }
}
function enqueue(fn) {
  return new Promise((resolve) => {
    queue.push(async () => resolve(await fn()));
    pump();
  });
}

function storageGet(key) {
  return new Promise((r) => chrome.storage.local.get(key, (o) => r(o ? o[key] : undefined)));
}
function storageSet(obj) {
  return new Promise((r) => chrome.storage.local.set(obj, () => r()));
}

/** 테스트에서 ncs_test_hosts로 엔드포인트를 로컬 픽스처 서버로 바꿀 수 있다. */
async function getHosts() {
  const override = await storageGet('ncs_test_hosts');
  return Object.assign({}, NCS.ENDPOINTS, override || {});
}

async function fetchText(url) {
  const res = await fetch(url, { credentials: 'omit', redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
  return await res.text();
}

async function fetchPostHtml(hosts, blogId, logNo) {
  const id = encodeURIComponent(blogId);
  try {
    return await fetchText(`${hosts.blog}/${id}/${logNo}`);
  } catch (e) {
    return await fetchText(
      `${hosts.blogDesktop}/PostView.naver?blogId=${id}&logNo=${encodeURIComponent(logNo)}`
    );
  }
}

// 같은 블로그의 글 여러 건이 동시에 처리될 때 RSS 중복 fetch 방지
const rssInflight = new Map();

function fetchRss(hosts, blogId, ttlHours) {
  if (rssInflight.has(blogId)) return rssInflight.get(blogId);
  const p = (async () => {
    const key = 'ncsrss:' + blogId;
    const hit = await storageGet(key);
    const ttl = (ttlHours || 24) * 3600e3;
    if (hit && Date.now() - hit.t < ttl) return hit.xml;
    try {
      const xml = await fetchText(`${hosts.rss}/${encodeURIComponent(blogId)}.xml`);
      await storageSet({ [key]: { t: Date.now(), xml } });
      return xml;
    } catch (e) {
      return null;
    }
  })().finally(() => rssInflight.delete(blogId));
  rssInflight.set(blogId, p);
  return p;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'NCS_FETCH_POST') {
    enqueue(async () => {
      const hosts = await getHosts();
      const out = { ok: false, html: null, rss: null, error: null };
      try {
        out.html = await fetchPostHtml(hosts, msg.blogId, msg.logNo);
        out.ok = true;
      } catch (e) {
        out.error = String((e && e.message) || e);
      }
      if (out.ok && msg.wantRss) {
        out.rss = await fetchRss(hosts, msg.blogId, msg.rssTtlHours);
      }
      return out;
    }).then(sendResponse);
    return true; // 비동기 응답
  }

  if (msg.type === 'NCS_TAB_STATS') {
    // 툴바 아이콘 배지에 이 탭에서 거른 건수를 표시 ("동작 중" 신호)
    const tabId = sender && sender.tab && sender.tab.id;
    if (tabId != null && chrome.action) {
      if (msg.enabled === false) {
        chrome.action.setBadgeText({ tabId, text: '' });
      } else {
        const s = msg.stats || {};
        const filtered = (s.ads || 0) + (s.sponsored || 0) + (s.slop || 0);
        chrome.action.setBadgeText({ tabId, text: String(filtered) });
        chrome.action.setBadgeBackgroundColor({
          tabId,
          color: filtered > 0 ? '#2f6b4f' : '#9aa4af',
        });
        if (chrome.action.setBadgeTextColor) {
          chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
        }
      }
    }
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'NCS_PING') {
    sendResponse({ ok: true, v: NCS.VERSION });
  }
});
