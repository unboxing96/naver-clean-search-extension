/* 네이버 클린 검색 — background service worker (MV3)
 *
 * 판정 파이프라인의 중심. 콘텐츠 스크립트는 글 식별자만 보내고(NCS_JUDGE) 작은 판정 객체만 받는다.
 *   캐시 확인 → (없으면) 본문·RSS 병렬 fetch → 오프스크린 문서에서 파싱 → 판정 → 캐시 → 회신
 * v0.8까지는 본문 HTML(평균 170KB)과 RSS XML을 검색 페이지로 통째 보내 페이지 메인 스레드에서
 * 파싱했다. 이제 검색 페이지는 파싱·판정을 하지 않고, 같은 글을 여러 탭이 동시에 요청해도
 * fetch는 한 번만 한다. 판정 캐시·통계는 이 워커만 쓴다(여러 탭 동시 쓰기 경합 없음).
 */
importScripts('config.js', 'scoring.js');

const MAX_CONCURRENT = 8; // m.blog.naver.com은 HTTP/2 — 한 연결에 다중 스트림
const FETCH_TIMEOUT_MS = 15000;
const FB_PREFIX = 'ncsfb:';
const FB_FULL_MAX = 2000; // 이보다 오래된 피드백은 판정 스냅샷을 떼어 내고 라벨만 보관(삭제하지 않음)
// 압축 해제 설치(개발자 모드) 여부 — 스토어 설치본의 manifest에는 update_url이 있다
const IS_DEV = !!(chrome.runtime.getManifest && !('update_url' in chrome.runtime.getManifest()));

/* ------------------------------------------------------------ settings */
const D = NCS.DEFAULT_SETTINGS;
let settings = { ...D };
const settingsReady = new Promise((resolve) => {
  if (!chrome.storage.sync) return resolve(settings);
  chrome.storage.sync.get(D, (v) => {
    void chrome.runtime.lastError;
    settings = { ...D, ...(v || {}) };
    resolve(settings);
  });
});

/* ------------------------------------------------------------ storage */
function storageGet(keys) {
  return new Promise((r) =>
    chrome.storage.local.get(keys, (o) => {
      void chrome.runtime.lastError;
      r(o || {});
    })
  );
}
async function storageGetOne(key) {
  return (await storageGet(key))[key];
}
function storageSet(obj) {
  return new Promise((r) => {
    try {
      chrome.storage.local.set(obj, () => r(!chrome.runtime.lastError));
    } catch (e) {
      r(false);
    }
  });
}
function storageRemove(keys) {
  return new Promise((r) =>
    chrome.storage.local.remove(keys, () => {
      void chrome.runtime.lastError;
      r();
    })
  );
}
const verdictKey = (blogId, logNo) => `ncs:v${NCS.VERSION}:${blogId}:${logNo}`;

/** 저장소 정리 — 만료 데이터를 지우고, 쿼터(10MB) 초과로 쓰기가 조용히 실패하지 않게 한다.
 *  1차: 구버전 판정 캐시(ncs:v≠현재), 보관 기간(cacheTtlHours, 기본 7일)이 지난 판정,
 *       구형(xml 원문) RSS, 보관 기간(rssTtlHours, 기본 24h)이 지난 RSS 통계.
 *       개인정보 처리방침의 보관 기간 약속이 이 기준이다 — 바꾸면 privacy.html도 고칠 것.
 *  2차(비상): 그래도 8MB 이상이면 재생성 가능한 캐시(판정·RSS) 전량 삭제.
 *  피드백은 사용자 판정(좋은 글=항상 표시, AI/광고=항상 숨김)이므로 지우지 않는다 —
 *  FB_FULL_MAX보다 오래된 것은 분석용 스냅샷만 떼어 내 공간을 줄인다.
 *  실행: 브라우저 시작·설치/업데이트 때, 판정 요청이 오면 마지막 정리 후 PRUNE_EVERY_MS가 지났을 때,
 *  쓰기 실패 때. */
const PRUNE_EVERY_MS = 12 * 3600e3;
async function pruneStorage() {
  await settingsReady;
  const all = await storageGet(null);
  const now = Date.now();
  const cur = 'ncs:v' + NCS.VERSION + ':';
  const verdictTtl = (settings.cacheTtlHours || D.cacheTtlHours) * 3600e3;
  const rssTtl = (settings.rssTtlHours || 24) * 3600e3;
  const dead = new Set();
  const fb = [];
  for (const k of Object.keys(all)) {
    const v = all[k];
    if (/^ncs:v\d+:/.test(k)) {
      if (!k.startsWith(cur) || !v || !v.t || now - v.t > verdictTtl) dead.add(k);
    } else if (k.startsWith('ncsrss:')) {
      if (!v || !v.t || v.xml || now - v.t > rssTtl) dead.add(k);
    } else if (k.startsWith(FB_PREFIX)) {
      fb.push([k, (v && v.at) || 0]);
    }
  }
  if (dead.size) await storageRemove([...dead]);
  if (fb.length > FB_FULL_MAX) {
    fb.sort((a, b) => a[1] - b[1]);
    const compact = {};
    for (const [k] of fb.slice(0, fb.length - FB_FULL_MAX)) {
      const r = all[k];
      if (r && (r.verdict || r.title || r.query))
        compact[k] = { label: r.label, at: r.at, blogId: r.blogId, logNo: r.logNo, v: r.v };
    }
    if (Object.keys(compact).length) await storageSet(compact);
  }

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
        await storageRemove(rest);
        emergency = rest.length;
      }
    }
  }
  await storageSet({ 'ncs:lastPrune': now });
  return dead.size + emergency;
}
let pruneScheduled = false;
function maybePrune() {
  // 쓰기 실패(쿼터 초과 추정)·주기 정리 — 한 번에 한 번만
  if (pruneScheduled) return;
  pruneScheduled = true;
  pruneStorage().finally(() => {
    pruneScheduled = false;
  });
}
let periodicPruneChecked = false;
function maybePeriodicPrune() {
  // 브라우저를 며칠씩 켜 두어도 보관 기간이 지난 판정이 남지 않게 한다.
  // 서비스 워커가 깨어날 때마다 한 번만 확인(키 하나 읽기) — 전체 정리는 최대 PRUNE_EVERY_MS마다.
  if (periodicPruneChecked) return;
  periodicPruneChecked = true;
  storageGetOne('ncs:lastPrune').then((t) => {
    if (!t || Date.now() - t > PRUNE_EVERY_MS) maybePrune();
  });
}

/** 구형 단일 맵('ncs:feedback') → 글별 키('ncsfb:') 이전. 설치/업데이트 때 1회만 한다
 *  (예전에는 검색 페이지를 열 때마다 저장소 전체를 읽어 이전 여부를 확인했다). */
async function migrateLegacyFeedback() {
  const legacy = await storageGetOne('ncs:feedback');
  if (!legacy || typeof legacy !== 'object') return;
  const keys = Object.keys(legacy).map((k) => FB_PREFIX + k);
  const have = await storageGet(keys);
  const put = {};
  for (const k of Object.keys(legacy)) if (!have[FB_PREFIX + k]) put[FB_PREFIX + k] = legacy[k];
  // 쓰기에 성공했을 때만 구형 맵을 지운다(쿼터 부족 시 다음 기회에 재시도)
  if (Object.keys(put).length && !(await storageSet(put))) return;
  await storageRemove('ncs:feedback');
}

/* ------------------------------------------------------------ 누적 통계 (단일 작성자) */
let statsChain = Promise.resolve();
function bumpGlobal(delta) {
  statsChain = statsChain.then(async () => {
    const cur = (await storageGetOne('ncs:stats')) || {};
    for (const k of Object.keys(delta)) cur[k] = (cur[k] || 0) + (delta[k] || 0);
    await storageSet({ 'ncs:stats': cur });
  });
  return statsChain;
}

/** 페이지에서 온 '숨김/배지/광고' 집계를 같은 글 하루 1회로 줄인다.
 *  예전에는 같은 검색을 다시 하거나 다른 탭에서 같은 글을 만나면 매번 다시 셌다(누적 수치 부풀림).
 *  keys가 없는 옛 메시지는 delta를 그대로 더한다. 본 글 표(ncs:statsSeen)는 날짜가 바뀌면 비운다. */
const STATS_SEEN_KEY = 'ncs:statsSeen';
const STATS_SEEN_MAX = 5000;
const dayOf = (t) => {
  const d = new Date(t);
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
};
function bumpFromPage(delta, keys) {
  if (!keys || typeof keys !== 'object') return bumpGlobal(delta);
  statsChain = statsChain.then(async () => {
    const today = dayOf(Date.now());
    const got = await storageGet([STATS_SEEN_KEY, 'ncs:stats']);
    let seen = got[STATS_SEEN_KEY];
    if (!seen || seen.day !== today || !seen.k) seen = { day: today, k: {} };
    const cur = got['ncs:stats'] || {};
    let changed = false;
    for (const kind of Object.keys(delta)) {
      const list = Array.isArray(keys[kind]) ? keys[kind] : null;
      if (!list) {
        cur[kind] = (cur[kind] || 0) + (delta[kind] || 0);
        changed = true;
        continue;
      }
      // 숨김 사유(협찬·AI·차단…)가 달라도 같은 글은 숨김 1회 — 페이지 쪽 규칙과 같다
      const group = kind === 'badged' || kind === 'ads' ? kind : 'hidden';
      for (const key of list) {
        const sk = group + ':' + String(key).slice(0, 120);
        if (seen.k[sk]) continue;
        seen.k[sk] = 1;
        cur[kind] = (cur[kind] || 0) + 1;
        changed = true;
      }
    }
    const ks = Object.keys(seen.k);
    if (ks.length > STATS_SEEN_MAX) for (const k of ks.slice(0, ks.length - STATS_SEEN_MAX)) delete seen.k[k];
    const put = { [STATS_SEEN_KEY]: seen };
    if (changed) put['ncs:stats'] = cur;
    await storageSet(put);
  });
  return statsChain;
}

/* ------------------------------------------------------------ fetch */
/** 테스트에서 ncs_test_hosts로 엔드포인트를 로컬 픽스처 서버로 바꿀 수 있다.
 *  압축 해제 설치(개발·테스트)에서만 적용 — 스토어 설치본은 항상 네이버 주소만 쓴다. */
let hostsCache = null;
async function getHosts() {
  if (!hostsCache) {
    const override = IS_DEV ? await storageGetOne('ncs_test_hosts') : null;
    hostsCache = Object.assign({}, NCS.ENDPOINTS, override || {});
    setTimeout(() => (hostsCache = null), 60000);
  }
  return hostsCache;
}

/* ------------------------------------------------------------ 요청 쉬기(차단 대응)
 * 네이버가 요청을 제한(429)하거나 연달아 거부(403)하면 일정 시간 새 요청을 보내지 않는다.
 * 쉬는 동안에는 캐시에 있는 판정만 쓰고 나머지 글은 그대로 보여 준다(숨기지 않음).
 * 받아 오지 못한 글은 잠시 기억해, 같은 글을 검색할 때마다 다시 요청하지 않는다. */
const PAUSE_KEY = 'ncs:pause';
const FAILS_KEY = 'ncs:fails';
const PAUSE_BASE_MS = 10 * 60e3; // 첫 쉬기 10분, 반복되면 2배씩
const PAUSE_MAX_MS = 6 * 3600e3;
const PAUSE_RESET_MS = 24 * 3600e3; // 마지막 쉬기가 끝나고 하루가 지나면 단계 초기화
const BLOCK_STREAK = 3; // 403은 비공개 글 하나일 수도 있어, 연달아 이만큼일 때만 차단으로 본다
const FAIL_TTL_MS = 10 * 60e3;
const RSS_FAIL_TTL_MS = 3600e3;
const FAILS_MAX = 300;
let pauseState = null; // { until, n }
let blockStreak = 0;
let fails = {}; // key → 다시 시도해도 되는 시각
const guardReady = Promise.all([storageGetOne(PAUSE_KEY), storageGetOne(FAILS_KEY)]).then(([p, f]) => {
  if (p && p.until) pauseState = p;
  if (f && typeof f === 'object') fails = Object.assign(f, fails);
});
function isPaused() {
  return !!(pauseState && pauseState.until > Date.now());
}
function tripPause(status) {
  if (isPaused()) return;
  const now = Date.now();
  const n = pauseState && now - pauseState.until < PAUSE_RESET_MS ? (pauseState.n || 1) + 1 : 1;
  pauseState = { until: now + Math.min(PAUSE_BASE_MS * 2 ** (n - 1), PAUSE_MAX_MS), n, status };
  blockStreak = 0;
  storageSet({ [PAUSE_KEY]: pauseState });
}
function noteHttp(status) {
  if (status === 429) return tripPause(429);
  if (status === 403) {
    blockStreak += 1;
    if (blockStreak >= BLOCK_STREAK) tripPause(403);
    return;
  }
  if (status >= 200 && status < 300) blockStreak = 0;
}
function recentlyFailed(key) {
  const until = fails[key];
  if (!until) return false;
  if (until > Date.now()) return true;
  delete fails[key];
  return false;
}
let failsTimer = null;
function noteFailure(key, ttl) {
  fails[key] = Date.now() + (ttl || FAIL_TTL_MS);
  if (failsTimer) return;
  failsTimer = setTimeout(() => {
    failsTimer = null;
    const now = Date.now();
    let live = Object.entries(fails).filter(([, until]) => until > now);
    if (live.length > FAILS_MAX) live = live.sort((a, b) => b[1] - a[1]).slice(0, FAILS_MAX);
    fails = Object.fromEntries(live);
    storageSet({ [FAILS_KEY]: fails });
  }, 500);
}
const PAUSED_RESP = () => ({ ok: false, paused: true, error: 'paused', until: pauseState && pauseState.until });

async function fetchText(url) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    const res = await fetch(url, {
      credentials: 'omit',
      redirect: 'follow',
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status + ' ' + url);
      err.status = res.status;
      noteHttp(res.status);
      throw err;
    }
    noteHttp(200);
    return await res.text();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchPostHtml(hosts, blogId, logNo) {
  const id = encodeURIComponent(blogId);
  try {
    return await fetchText(`${hosts.blog}/${id}/${logNo}`);
  } catch (e) {
    // 요청 제한(429)·거부(403)에는 주소를 바꿔 다시 두드리지 않는다
    if (e && (e.status === 429 || e.status === 403)) throw e;
    if (isPaused()) throw e;
    return await fetchText(
      `${hosts.blogDesktop}/PostView.naver?blogId=${id}&logNo=${encodeURIComponent(logNo)}`
    );
  }
}

// 같은 블로그 글 여러 건이 동시에 처리될 때 RSS 중복 fetch 방지
const rssInflight = new Map();
/** 반환: { stats } (캐시 히트) | { xml } (신규 — 파싱 후 통계만 캐시) | null */
function getRss(hosts, blogId) {
  if (rssInflight.has(blogId)) return rssInflight.get(blogId);
  const p = (async () => {
    const hit = await storageGetOne('ncsrss:' + blogId);
    const ttl = (settings.rssTtlHours || 24) * 3600e3;
    if (hit && hit.stats && Date.now() - hit.t < ttl) return { stats: hit.stats };
    await guardReady;
    if (isPaused() || recentlyFailed('rss:' + blogId)) return null;
    try {
      return { xml: await fetchText(`${hosts.rss}/${encodeURIComponent(blogId)}.xml`) };
    } catch (e) {
      noteFailure('rss:' + blogId, RSS_FAIL_TTL_MS);
      return null;
    }
  })().finally(() => rssInflight.delete(blogId));
  rssInflight.set(blogId, p);
  return p;
}

/* ------------------------------------------------------------ 오프스크린 파서 */
let offscreenCreating = null;
async function hasOffscreen() {
  if (!chrome.runtime.getContexts) return false;
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return ctx.length > 0;
}
async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('offscreen API 없음');
  // 생성 중이면 완료를 기다린다 — getContexts는 문서 스크립트가 리스너를 등록하기 전에도
  // 문서를 보고하므로, 그 틈에 메시지를 보내면 'Receiving end does not exist'가 난다
  if (offscreenCreating) return offscreenCreating;
  if (await hasOffscreen()) return;
  if (!offscreenCreating) {
    offscreenCreating = chrome.offscreen
      .createDocument({
        url: 'src/offscreen.html',
        reasons: ['DOM_PARSER'],
        justification: '블로그 본문 HTML을 파싱해 협찬·AI 글 여부를 판정',
      })
      .catch((e) => {
        // 경합으로 이미 만들어진 경우는 정상
        if (!/single offscreen|already/i.test(String((e && e.message) || e))) throw e;
      })
      .finally(() => {
        offscreenCreating = null;
      });
  }
  await offscreenCreating;
}
function sendToOffscreen(html, rssXml) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ target: 'ncs-offscreen', type: 'NCS_PARSE', html, rssXml }, (resp) => {
      const err = chrome.runtime.lastError;
      if (err || !resp || !resp.ok)
        return reject(new Error((err && err.message) || (resp && resp.error) || '파싱 실패'));
      resolve(resp);
    });
  });
}
async function parseOffscreen(html, rssXml) {
  await ensureOffscreen();
  try {
    return await sendToOffscreen(html, rssXml);
  } catch (e) {
    // 문서가 막 만들어져 리스너 등록 전이면 한 번만 잠시 뒤 재시도
    if (!/Receiving end does not exist|message port closed/i.test(String(e && e.message))) throw e;
    await new Promise((r) => setTimeout(r, 120));
    return await sendToOffscreen(html, rssXml);
  }
}

/* ------------------------------------------------------------ 판정 큐 */
const queue = [];
let active = 0;
function pump() {
  while (active < MAX_CONCURRENT && queue.length) {
    const job = queue.shift();
    active += 1;
    job().finally(() => {
      active -= 1;
      pump();
    });
  }
}
function enqueue(fn) {
  return new Promise((resolve) => {
    queue.push(() =>
      fn().then(resolve, (e) => resolve({ ok: false, error: String((e && e.message) || e) }))
    );
    pump();
  });
}

async function fetchAndJudge(blogId, logNo, key, titleHint) {
  if (isPaused()) return PAUSED_RESP(); // 줄 서 있는 동안 쉬기가 시작된 경우
  const hosts = await getHosts();
  const wantRss = !!(settings.useRss && settings.filterSlop);
  // 오프스크린 문서 준비를 fetch와 동시에 시작(첫 판정 지연 단축)
  const offscreenReady = ensureOffscreen().catch(() => null);
  // 본문과 RSS를 병렬로 — 예전에는 본문 다음에 RSS를 순차로 받아 글당 왕복이 2배였다
  const [htmlRes, rssRes] = await Promise.allSettled([
    fetchPostHtml(hosts, blogId, logNo),
    wantRss ? getRss(hosts, blogId) : Promise.resolve(null),
  ]);
  if (htmlRes.status !== 'fulfilled') {
    const r = htmlRes.reason;
    if (isPaused()) return PAUSED_RESP();
    noteFailure(key);
    return { ok: false, error: String((r && r.message) || r) };
  }
  const html = htmlRes.value;
  const rssPart = rssRes.status === 'fulfilled' ? rssRes.value : null;

  let parsed;
  try {
    await offscreenReady;
    parsed = await parseOffscreen(html, rssPart && rssPart.xml);
  } catch (e) {
    // 오프스크린 문서를 쓸 수 없는 환경 — 콘텐츠 스크립트가 파싱하도록 원문을 넘긴다(구 경로)
    return {
      ok: false,
      needsLocalParse: true,
      html,
      rssXml: (rssPart && rssPart.xml) || null,
      rssStats: (rssPart && rssPart.stats) || null,
      key,
    };
  }
  let rss = (rssPart && rssPart.stats) || null;
  if (!rss && parsed.rssStats) {
    rss = parsed.rssStats;
    storageSet({ ['ncsrss:' + blogId]: { t: Date.now(), stats: rss } });
  }
  // og:title이 없는 글은 검색 결과 카드의 제목으로 대신(키워드 반복 신호용)
  if (!parsed.post.title && titleHint) parsed.post.title = String(titleHint).slice(0, 120);
  const verdict = NCS.judgePost(parsed.post, rss);
  if (!(await storageSet({ [key]: verdict }))) maybePrune();
  bumpGlobal({ checked: 1 });
  return { ok: true, verdict, fresh: true };
}

const judgeInflight = new Map();
function judge(blogId, logNo, titleHint) {
  const key = verdictKey(blogId, logNo);
  if (judgeInflight.has(key)) return judgeInflight.get(key);
  const p = (async () => {
    await settingsReady;
    const hit = await storageGetOne(key);
    if (hit && hit.t && Date.now() - hit.t < (settings.cacheTtlHours || 168) * 3600e3)
      return { ok: true, verdict: hit, fresh: false };
    await guardReady;
    if (isPaused()) return PAUSED_RESP();
    if (recentlyFailed(key)) return { ok: false, error: 'recent-failure' };
    return enqueue(() => fetchAndJudge(blogId, logNo, key, titleHint));
  })().finally(() => judgeInflight.delete(key));
  judgeInflight.set(key, p);
  return p;
}

/* ------------------------------------------------------------ 피드백 자동 동기화(개발용)
 * 압축 해제 설치(개발자 모드)에서 네이티브 호스트(com.ncs.feedback_sink)가 등록돼 있으면
 * 피드백 전체를 저장소 test/feedback/feedback-latest.json으로 보낸다. 스토어 설치본(IS_DEV
 * 거짓)에서는 동작하지 않는다. 스토어 제출 시 manifest의 nativeMessaging 권한은 빼야 한다
 * (설치 경고 '네이티브 앱과 통신'이 뜬다). */
const FLUSH_HOST = 'com.ncs.feedback_sink';
let flushTimer = null;

async function flushFeedback() {
  flushTimer = null;
  const all = await storageGet(null);
  const rows = [];
  for (const k of Object.keys(all)) if (k.startsWith(FB_PREFIX)) rows.push(all[k]);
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
  if (!IS_DEV || !chrome.runtime.sendNativeMessage) return;
  if (flushTimer) clearTimeout(flushTimer);
  // 서비스 워커 수명(유휴 ~30초) 안에서 눌린 피드백들을 묶어 보낸다
  flushTimer = setTimeout(() => flushFeedback(), 3000);
}

/* ------------------------------------------------------------ 이벤트 */
if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync') {
      for (const k of Object.keys(changes)) {
        const nv = changes[k].newValue;
        settings[k] = nv === undefined ? D[k] : nv;
      }
      return;
    }
    if (area !== 'local') return;
    if ('ncs_test_hosts' in changes) hostsCache = null;
    if (Object.keys(changes).some((k) => k.startsWith(FB_PREFIX))) scheduleFeedbackFlush();
  });
}

if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener((details) => {
    pruneStorage().then(() => migrateLegacyFeedback());
    if (details && details.reason === 'install' && chrome.runtime.openOptionsPage) {
      // 첫 설치: 사용법 안내(설정 페이지 상단 환영 카드)
      chrome.storage.local.set({ 'ncs:welcome': true }, () => {
        void chrome.runtime.lastError;
        chrome.runtime.openOptionsPage();
      });
    }
  });
}
if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    pruneStorage();
    if (IS_DEV && chrome.runtime.sendNativeMessage) flushFeedback();
  });
}

/** 툴바 배지 — 검색 화면 요약·팝업과 같은 숫자 규칙.
 *  배지 숫자 = 이 탭에서 숨긴 블로그 글 수 N(협찬 + 제휴 + AI·저품질 + 내가 숨김; 광고·차단 블로그는 빼고),
 *  마우스를 올리면 '글 N건 숨김 · 광고 M곳'. 광고만 숨긴 페이지는 회색 '0'. */
const postsOf = (s) => (s.sponsored || 0) + (s.affiliate || 0) + (s.slop || 0) + (s.mine || 0);
function summaryTextOf(s) {
  const posts = postsOf(s);
  const ads = s.ads || 0;
  if (posts && ads) return `글 ${posts}건 숨김 · 광고 ${ads}곳`;
  if (posts) return `글 ${posts}건 숨김`;
  if (ads) return `광고 ${ads}곳 숨김`;
  return '숨긴 글 없음';
}
function setToolbarBadge(tabId, enabled, s, consent) {
  if (tabId == null || !chrome.action) return;
  if (enabled === false || consent === false) {
    chrome.action.setBadgeText({ tabId, text: '' });
    if (chrome.action.setTitle) chrome.action.setTitle({ tabId, title: '클린 검색' });
    return;
  }
  const posts = postsOf(s);
  chrome.action.setBadgeText({ tabId, text: String(posts) });
  chrome.action.setBadgeBackgroundColor({ tabId, color: posts > 0 ? '#2f6b4f' : '#9aa4af' });
  if (chrome.action.setBadgeTextColor) chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' });
  if (chrome.action.setTitle) chrome.action.setTitle({ tabId, title: '클린 검색 — ' + summaryTextOf(s) });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type || msg.target === 'ncs-offscreen') return;

  if (msg.type === 'NCS_JUDGE') {
    maybePeriodicPrune();
    judge(String(msg.blogId), String(msg.logNo), msg.titleHint || '').then(sendResponse);
    return true; // 비동기 응답
  }

  if (msg.type === 'NCS_STORE_VERDICT') {
    // 오프스크린 불가 환경에서 콘텐츠가 직접 판정한 결과를 캐시
    if (msg.key && /^ncs:v\d+:/.test(msg.key) && msg.verdict) {
      const put = { [msg.key]: msg.verdict };
      if (msg.blogId && msg.rssStats) put['ncsrss:' + msg.blogId] = { t: Date.now(), stats: msg.rssStats };
      storageSet(put).then((ok) => {
        if (!ok) maybePrune();
        bumpGlobal({ checked: 1 });
        sendResponse({ ok });
      });
      return true;
    }
    sendResponse({ ok: false });
    return;
  }

  if (msg.type === 'NCS_STATS_DELTA') {
    // 콘텐츠가 새로 숨긴 건수(글당 1회) — 설정 페이지의 누적 통계
    const d = {};
    for (const k of ['ads', 'sponsored', 'affiliate', 'slop', 'badged', 'mine', 'blocked'])
      if (msg.delta && msg.delta[k] > 0) d[k] = msg.delta[k];
    if (Object.keys(d).length) bumpFromPage(d, msg.keys);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'NCS_PRUNE_STORAGE') {
    pruneStorage().then((removed) => sendResponse({ ok: true, removed }));
    return true;
  }

  if (msg.type === 'NCS_FLUSH_FEEDBACK') {
    // 설정 페이지의 '지금 파일로 동기화' 버튼(개발용)
    flushFeedback().then((status) => sendResponse(status));
    return true;
  }

  if (msg.type === 'NCS_TAB_STATS') {
    // 툴바 아이콘 배지에 이 탭에서 숨긴 건수를 표시("동작 중" 신호)
    setToolbarBadge(sender && sender.tab && sender.tab.id, msg.enabled, msg.stats || {}, msg.consent);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'NCS_OPEN_OPTIONS') {
    // 검색 화면의 '시작하기'(동의 전 안내) → 설정 화면의 고지·동의 카드
    if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage(() => void chrome.runtime.lastError);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'NCS_STATUS') {
    // 팝업: 요청을 쉬는 중인지
    guardReady.then(() => sendResponse({ ok: true, pausedUntil: isPaused() ? pauseState.until : 0 }));
    return true;
  }

  if (msg.type === 'NCS_PING') {
    sendResponse({ ok: true, v: NCS.VERSION });
  }
});
