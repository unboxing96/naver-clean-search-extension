/* bg.js pruneStorage 검증 — 일반 정리와 비상(8MB+) 전량 정리 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = path.join(__dirname, '..', '..', 'src');

let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};

const DAY = 24 * 3600e3;

function makeStore(now) {
  return {
    'ncs:v6:old:1': { t: now },                                   // 구버전 판정 → 1차 삭제
    'ncs:v7:fresh:1': { t: now },                                 // 현재 버전, 신선
    'ncs:v7:stale:1': { t: now - 15 * DAY },                      // 2주 경과 → 1차 삭제
    'ncsrss:xmlform': { t: now, xml: '<rss/>' },                  // 구형(XML) → 1차 삭제
    'ncsrss:freshstats': { t: now, stats: { postsPerDay: 1 } },   // 신선
    'ncsrss:oldstats': { t: now - 2 * DAY, stats: { postsPerDay: 1 } }, // 만료 → 1차 삭제
    'ncsfb:a/1': { label: 'ai' },                                 // 피드백 — 항상 보존
    'ncs:stats': { checked: 3 },                                  // 통계 — 항상 보존
  };
}

function runBg(store, bytesInUse) {
  let msgListener = null;
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    URL,
    Map,
    JSON,
    fetch: async () => {
      throw new Error('network not expected');
    },
    importScripts: (...names) => {
      for (const n of names)
        vm.runInContext(fs.readFileSync(path.join(SRC, n), 'utf8'), context, { filename: n });
    },
    chrome: {
      runtime: {
        lastError: undefined,
        onMessage: { addListener: (fn) => (msgListener = fn) },
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
        sendNativeMessage: (h, p, cb) => cb && setTimeout(() => cb({ ok: true }), 0),
      },
      storage: {
        onChanged: { addListener() {} },
        local: {
          get: (k, cb) => setTimeout(() => cb(k === null ? { ...store } : { [k]: store[k] }), 0),
          set: (o, cb) => {
            Object.assign(store, o);
            cb && setTimeout(cb, 0);
          },
          remove: (keys, cb) => {
            (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
            cb && setTimeout(cb, 0);
          },
          getBytesInUse: (k, cb) => setTimeout(() => cb(bytesInUse), 0),
        },
      },
    },
  };
  const context = vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'bg.js'), 'utf8'), context, { filename: 'bg.js' });
  return {
    prune: () =>
      new Promise((resolve) => {
        const ret = msgListener({ type: 'NCS_PRUNE_STORAGE' }, null, resolve);
        if (ret !== true) resolve(undefined);
      }),
  };
}

(async () => {
  const now = Date.now();

  // ---- 시나리오 1: 일반 정리(공간 여유) ----
  const s1 = makeStore(now);
  const bg1 = runBg(s1, 1 * 1048576);
  const r1 = await bg1.prune();
  t('일반: 응답 ok', r1 && r1.ok === true);
  t('일반: 구버전 판정 삭제', !('ncs:v6:old:1' in s1));
  t('일반: 현재 버전 신선 판정 보존', 'ncs:v7:fresh:1' in s1);
  t('일반: 2주 경과 판정 삭제', !('ncs:v7:stale:1' in s1));
  t('일반: XML형 RSS 삭제', !('ncsrss:xmlform' in s1));
  t('일반: 신선 통계형 RSS 보존', 'ncsrss:freshstats' in s1);
  t('일반: 만료 통계형 RSS 삭제', !('ncsrss:oldstats' in s1));
  t('일반: 피드백 보존', 'ncsfb:a/1' in s1);
  t('일반: 통계 보존', 'ncs:stats' in s1);

  // ---- 시나리오 2: 비상 정리(정리 후에도 8MB 초과 → 캐시 전량 삭제) ----
  const s2 = makeStore(now);
  const bg2 = runBg(s2, 9 * 1048576);
  await bg2.prune();
  t('비상: 신선 판정도 삭제', !('ncs:v7:fresh:1' in s2));
  t('비상: 신선 RSS도 삭제', !('ncsrss:freshstats' in s2));
  t('비상: 피드백은 보존', 'ncsfb:a/1' in s2);
  t('비상: 통계는 보존', 'ncs:stats' in s2);

  console.log(fail ? `\n${fail}건 실패` : '\nbg 프룬 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
