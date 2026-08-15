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
  return new Promise((r) =>
    chrome.storage.local.get(key, (o) => {
      void chrome.runtime.lastError;
      r(o ? o[key] : undefined);
    })
  );
}
function storageSet(obj) {
  return new Promise((r) =>
    chrome.storage.local.set(obj, () => r(!chrome.runtime.lastError))
  );
}

/** 저장소 정리 — 쿼터(10MB) 초과 시 모든 쓰기가 조용히 실패하므로 주기적으로 비운다.
 *  1차: 구버전 판정 캐시(ncs:v≠현재), 만료 판정(2주+), 구형(xml 원문) RSS, 만료 RSS(24h+).
 *  2차(비상): 그래도 8MB 이상이면 재생성 가능한 캐시(판정·RSS) 전량 삭제.
 *  피드백(ncsfb:)·통계·설정은 어떤 경우에도 건드리지 않는다. */
async function pruneStorage() {
  const all = await new Promise((r) =>
    chrome.storage.local.get(null, (o) => {
      void chrome.runtime.lastError;
      r(o || {});
    })
  );
  const now = Date.now();
  const cur = 'ncs:v' + NCS.VERSION + ':';
  const dead = new Set();
  for (const k of Object.keys(all)) {
    const v = all[k];
    if (/^ncs:v\d+:/.test(k)) {
      if (!k.startsWith(cur) || !v || !v.t || now - v.t > 14 * 24 * 3600e3) dead.add(k);
    } else if (k.startsWith('ncsrss:')) {
      if (!v || !v.t || v.xml || now - v.t > 24 * 3600e3) dead.add(k);
    }
  }
  const remove = (keys) =>
    new Promise((r) =>
      chrome.storage.local.remove(keys, () => {
        void chrome.runtime.lastError;
        r();
      })
    );
  if (dead.size) await remove([...dead]);

  let emergency = 0;
  if (chrome.storage.local.getBytesInUse) {
    const bytes = await new Promise((r) =>
      chrome.storage.local.getBytesInUse(null, (b) => {
        void chrome.runtime.lastError;
        r(b || 0);
      })
    );
    if (bytes > 8 * 1048576) {
      const rest = Object.keys(all).filter(
        (k) => (/^ncs:v\d+:/.test(k) || k.startsWith('ncsrss:')) && !dead.has(k)
      );
      if (rest.length) {
        await remove(rest);
        emergency = rest.length;
      }
    }
  }
  return dead.size + emergency;
}
if (chrome.runtime.onInstalled) chrome.runtime.onInstalled.addListener(() => pruneStorage());
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(() => pruneStorage());

/* ---- 피드백 자동 동기화(네이티브 메시징) ----
 * 피드백('ncsfb:')이 바뀌면 잠시 후 전체 덤프를 로컬 호스트(com.ncs.feedback_sink)로
 * 보내 저장소 test/feedback/feedback-latest.json에 기록한다. 호스트 미등록이면 조용히
 * 건너뛰고 상태를 'ncs:lastFlush'에 남긴다(옵션 페이지에서 확인).
 * 최초 1회 tools/install_native_host.sh <확장ID> 실행 필요. */
const FLUSH_HOST = 'com.ncs.feedback_sink';
let flushTimer = null;

async function flushFeedback() {
  flushTimer = null;
  const all = await new Promise((r) =>
    chrome.storage.local.get(null, (o) => {
      void chrome.runtime.lastError;
      r(o || {});
    })
  );
  const rows = [];
  for (const k of Object.keys(all)) if (k.startsWith('ncsfb:')) rows.push(all[k]);
  rows.sort((a, b) => (a.at || 0) - (b.at || 0));
  const payload = {
    exportedAt: new Date().toISOString(),
    logicVersion: NCS.VERSION,
    count: rows.length,
    feedback: rows,
  };
  const status = await new Promise((resolve) => {
    if (!rows.length) return resolve({ ok: true, count: 0, skipped: 'empty' });
    if (!chrome.runtime.sendNativeMessage)
      return resolve({ ok: false, count: rows.length, error: 'nativeMessaging 미지원' });
    try {
      chrome.runtime.sendNativeMessage(FLUSH_HOST, payload, (resp) => {
        const err = chrome.runtime.lastError;
        resolve({
          ok: !err && !!(resp && resp.ok),
          count: rows.length,
          error: err ? err.message : (resp && resp.error) || null,
        });
      });
    } catch (e) {
      resolve({ ok: false, count: rows.length, error: String((e && e.message) || e) });
    }
  });
  await storageSet({ 'ncs:lastFlush': { t: Date.now(), ...status } });
  return status;
}

function scheduleFeedbackFlush() {
  if (flushTimer) clearTimeout(flushTimer);
  // 서비스 워커 수명(유휴 ~30초) 안에서 눌린 피드백들을 묶어 보낸다
  flushTimer = setTimeout(() => flushFeedback(), 3000);
}
if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (Object.keys(changes).some((k) => k.startsWith('ncsfb:'))) scheduleFeedbackFlush();
  });
}
if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(() => flushFeedback());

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

/** 캐시는 파싱된 통계만 저장(XML 원문은 블로그당 ~70KB로 쿼터를 먹는 주범이었다).
 *  워커에는 DOMParser가 없어 파싱은 content가 하고 NCS_CACHE_RSS_STATS로 돌려준다.
 *  반환: { stats } (캐시 히트) 또는 { xml } (신규 — content가 파싱 후 통계 회신) 또는 null */
function fetchRss(hosts, blogId, ttlHours) {
  if (rssInflight.has(blogId)) return rssInflight.get(blogId);
  const p = (async () => {
    const key = 'ncsrss:' + blogId;
    const hit = await storageGet(key);
    const ttl = (ttlHours || 24) * 3600e3;
    if (hit && hit.stats && Date.now() - hit.t < ttl) return { stats: hit.stats };
    try {
      const xml = await fetchText(`${hosts.rss}/${encodeURIComponent(blogId)}.xml`);
      return { xml };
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
        const r = await fetchRss(hosts, msg.blogId, msg.rssTtlHours);
        if (r && r.stats) out.rssStats = r.stats;
        else if (r && r.xml) out.rss = r.xml;
      }
      return out;
    }).then(sendResponse);
    return true; // 비동기 응답
  }

  if (msg.type === 'NCS_CACHE_RSS_STATS') {
    // content가 XML을 파싱해 돌려준 소형 통계만 캐시
    if (msg.blogId && msg.stats) {
      storageSet({ ['ncsrss:' + msg.blogId]: { t: Date.now(), stats: msg.stats } }).then(() =>
        sendResponse({ ok: true })
      );
      return true;
    }
    sendResponse({ ok: false });
    return;
  }

  if (msg.type === 'NCS_PRUNE_STORAGE') {
    pruneStorage().then((removed) => sendResponse({ ok: true, removed }));
    return true; // 비동기 응답
  }

  if (msg.type === 'NCS_FLUSH_FEEDBACK') {
    // 옵션 페이지의 '지금 파일로 동기화' 버튼
    flushFeedback().then((status) => sendResponse(status));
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
