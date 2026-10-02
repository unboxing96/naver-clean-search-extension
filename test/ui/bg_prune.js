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

// 현재 판정 로직 버전(config.js) — 버전을 올려도 테스트가 따라가도록 소스에서 읽는다
const CUR = Number(/NCS\.VERSION = (\d+)/.exec(fs.readFileSync(path.join(SRC, 'config.js'), 'utf8'))[1]);

function makeStore(now) {
  return {
    [`ncs:v${CUR - 1}:old:1`]: { t: now },                        // 구버전 판정 → 1차 삭제
    [`ncs:v${CUR}:fresh:1`]: { t: now },                          // 현재 버전, 신선
    [`ncs:v${CUR}:stale:1`]: { t: now - 15 * DAY },               // 2주 경과 → 1차 삭제
    [`ncs:v${CUR}:week:1`]: { t: now - 8 * DAY },                 // 보관 기간(기본 7일) 경과 → 1차 삭제
    [`ncs:v${CUR}:six:1`]: { t: now - 6 * DAY },                  // 보관 기간 안 → 보존
    'ncs:consent': { v: 1, at: now },                              // 데이터 처리 동의 — 항상 보존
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
        getManifest: () => ({ version: 'test' }), // update_url 없음 = 개발 설치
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
    judge: (blogId, logNo) =>
      new Promise((resolve) => {
        const ret = msgListener({ type: 'NCS_JUDGE', blogId, logNo }, null, resolve);
        if (ret !== true) resolve(undefined);
      }),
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
  t('일반: 구버전 판정 삭제', !(`ncs:v${CUR - 1}:old:1` in s1));
  t('일반: 현재 버전 신선 판정 보존', `ncs:v${CUR}:fresh:1` in s1);
  t('일반: 2주 경과 판정 삭제', !(`ncs:v${CUR}:stale:1` in s1));
  t('일반: 보관 기간(7일) 지난 판정 삭제', !(`ncs:v${CUR}:week:1` in s1));
  t('일반: 보관 기간 안의 판정 보존', `ncs:v${CUR}:six:1` in s1);
  t('일반: 동의 기록 보존', 'ncs:consent' in s1);
  t('일반: 정리 시각 기록', s1['ncs:lastPrune'] >= now);
  t('일반: XML형 RSS 삭제', !('ncsrss:xmlform' in s1));
  t('일반: 신선 통계형 RSS 보존', 'ncsrss:freshstats' in s1);
  t('일반: 만료 통계형 RSS 삭제', !('ncsrss:oldstats' in s1));
  t('일반: 피드백 보존', 'ncsfb:a/1' in s1);
  t('일반: 통계 보존', 'ncs:stats' in s1);

  // ---- 시나리오 2: 비상 정리(정리 후에도 8MB 초과 → 캐시 전량 삭제) ----
  const s2 = makeStore(now);
  const bg2 = runBg(s2, 9 * 1048576);
  await bg2.prune();
  t('비상: 신선 판정도 삭제', !(`ncs:v${CUR}:fresh:1` in s2));
  t('비상: 신선 RSS도 삭제', !('ncsrss:freshstats' in s2));
  t('비상: 피드백은 보존', 'ncsfb:a/1' in s2);
  t('비상: 통계는 보존', 'ncs:stats' in s2);
  t('비상: 동의 기록 보존', 'ncs:consent' in s2);

  // ---- 시나리오 3: 피드백이 많아도 지우지 않고 오래된 것만 스냅샷을 떼어 냄 ----
  const s3 = makeStore(now);
  for (let i = 0; i < 2100; i++)
    s3[`ncsfb:b${i}/${i}`] = { label: i % 2 ? 'good' : 'ai', at: i, blogId: 'b' + i, logNo: String(i), title: '제목', query: 'q', verdict: { score: 50 } };
  const bg3 = runBg(s3, 1 * 1048576);
  await bg3.prune();
  const fbKeys = Object.keys(s3).filter((k) => k.startsWith('ncsfb:'));
  t('피드백 상한 초과여도 삭제 없음', fbKeys.length === 2101);
  t('오래된 피드백은 라벨만 보관', !s3['ncsfb:b0/0'].verdict && s3['ncsfb:b0/0'].label === 'ai');
  t('최근 피드백은 스냅샷 유지', !!s3['ncsfb:b2099/2099'].verdict);

  // ---- 시나리오 4: 브라우저를 계속 켜 둬도 판정 요청 때 주기 정리(12시간마다) ----
  const s4 = makeStore(now);
  s4['ncs:lastPrune'] = now - 13 * 3600e3;
  const bg4 = runBg(s4, 1 * 1048576);
  const j1 = await bg4.judge('fresh', '1'); // 캐시 적중(네트워크 없음)
  await new Promise((r) => setTimeout(r, 30));
  t('주기 정리: 판정은 캐시로 응답', j1 && j1.ok && j1.fresh === false);
  t('주기 정리: 12시간 지나면 만료 판정 삭제', !(`ncs:v${CUR}:week:1` in s4) && s4['ncs:lastPrune'] >= now);
  s4[`ncs:v${CUR}:week:2`] = { t: now - 8 * DAY };
  await bg4.judge('fresh', '1');
  await new Promise((r) => setTimeout(r, 30));
  t('주기 정리: 워커당 한 번만 확인', `ncs:v${CUR}:week:2` in s4);
  const s5 = makeStore(now);
  s5['ncs:lastPrune'] = now - 1 * 3600e3;
  const bg5 = runBg(s5, 1 * 1048576);
  await bg5.judge('fresh', '1');
  await new Promise((r) => setTimeout(r, 30));
  t('주기 정리: 최근에 정리했으면 건너뜀', `ncs:v${CUR}:week:1` in s5);

  console.log(fail ? `\n${fail}건 실패` : '\nbg 프룬 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
