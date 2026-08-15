/* bg.js pruneStorage 검증 — 구버전/만료/XML형 캐시는 지우고 피드백·최신은 보존 */
'use strict';
const fs = require('fs');
const SRC = require('path').join(__dirname, '..', '..', 'src');
let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};

const now = Date.now();
const DAY = 24 * 3600e3;
const store = {
  'ncs:v6:old:1': { t: now },                       // 구버전 판정 → 삭제
  'ncs:v7:fresh:1': { t: now },                     // 현재 버전, 신선 → 보존
  'ncs:v7:stale:1': { t: now - 15 * DAY },          // 현재 버전, 2주 경과 → 삭제
  'ncsrss:xmlform': { t: now, xml: '<rss/>' },      // 구형(XML 원문) → 삭제
  'ncsrss:freshstats': { t: now, stats: { postsPerDay: 1 } },      // 보존
  'ncsrss:oldstats': { t: now - 2 * DAY, stats: { postsPerDay: 1 } }, // 만료 → 삭제
  'ncs:feedback': { 'a/1': { label: 'ai' } },       // 보존
  'ncs:stats': { checked: 3 },                      // 보존
};

let msgListener = null;
global.importScripts = (f) => require(SRC + '/' + f);
global.chrome = {
  runtime: {
    lastError: undefined,
    onMessage: { addListener: (fn) => (msgListener = fn) },
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
  },
  storage: {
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
    },
  },
};

eval(fs.readFileSync(SRC + '/bg.js', 'utf8'));

(async () => {
  const resp = await new Promise((resolve) => {
    const ret = msgListener({ type: 'NCS_PRUNE_STORAGE' }, null, resolve);
    if (ret !== true) resolve({ ok: false, sync: true });
  });
  t('프룬 응답 ok', resp && resp.ok === true);
  t('구버전 판정 삭제', !('ncs:v6:old:1' in store));
  t('현재 버전 신선 판정 보존', 'ncs:v7:fresh:1' in store);
  t('2주 경과 판정 삭제', !('ncs:v7:stale:1' in store));
  t('XML형 RSS 캐시 삭제', !('ncsrss:xmlform' in store));
  t('신선 통계형 RSS 보존', 'ncsrss:freshstats' in store);
  t('만료 통계형 RSS 삭제', !('ncsrss:oldstats' in store));
  t('피드백 보존', 'ncs:feedback' in store);
  t('통계 보존', 'ncs:stats' in store);
  console.log(fail ? `\n${fail}건 실패` : '\nbg 프룬 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
