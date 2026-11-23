/* bg.js 요청 쉬기(차단 대응) 검증 — 429·연속 403에 요청을 멈추고, 실패한 글은 잠시 다시 요청하지 않는다 */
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

/** respond(url) → HTTP 상태 코드. 호출 기록은 calls에 쌓인다. */
function runBg(store, respond) {
  let msgListener = null;
  const calls = [];
  const ctx = {
    console, setTimeout, clearTimeout, Date, Promise, URL, Map, JSON, Math, Object,
    AbortController,
    fetch: async (url) => {
      calls.push(url);
      const status = respond(url);
      return { ok: status >= 200 && status < 300, status, text: async () => '<html></html>' };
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
        getManifest: () => ({ version: 'test', update_url: 'x' }),
        onStartup: { addListener() {} },
      },
      storage: {
        onChanged: { addListener() {} },
        local: {
          get: (k, cb) => setTimeout(() => cb(k === null ? { ...store } : { [k]: store[k] }), 0),
          set: (o, cb) => {
            Object.assign(store, JSON.parse(JSON.stringify(o)));
            cb && setTimeout(cb, 0);
          },
          remove: (keys, cb) => {
            (Array.isArray(keys) ? keys : [keys]).forEach((k) => delete store[k]);
            cb && setTimeout(cb, 0);
          },
        },
      },
    },
  };
  const context = vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(SRC, 'bg.js'), 'utf8'), context, { filename: 'bg.js' });
  const send = (msg) =>
    new Promise((resolve) => {
      const ret = msgListener(msg, null, resolve);
      if (ret !== true) resolve(undefined);
    });
  return {
    calls,
    judge: (blogId, logNo) => send({ type: 'NCS_JUDGE', blogId, logNo }),
    status: () => send({ type: 'NCS_STATUS' }),
  };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const posts = (calls) => calls.filter((u) => !/rss/.test(u)).length;

(async () => {
  const now = Date.now();
  const noRss = { 'ncs:lastPrune': now };

  // ---- 429: 바로 쉬기, 주소를 바꿔 다시 두드리지 않음 ----
  const s1 = { ...noRss };
  const bg1 = runBg(s1, (u) => (/rss/.test(u) ? 404 : 429));
  const r1 = await bg1.judge('a', '1111111');
  t('429: 판정 실패로 응답(숨기지 않음)', r1 && r1.ok === false);
  t('429: PC 주소로 재요청하지 않음', posts(bg1.calls) === 1);
  const n1 = bg1.calls.length;
  const r1b = await bg1.judge('b', '2222222');
  t('429: 쉬는 동안 다른 글도 요청하지 않음', r1b && r1b.paused === true && bg1.calls.length === n1);
  await wait(20);
  t('429: 쉬기 상태 저장(10분)', s1['ncs:pause'] && s1['ncs:pause'].until - now >= 9 * 60e3 && s1['ncs:pause'].until - now <= 11 * 60e3);
  const st1 = await bg1.status();
  t('429: 팝업이 쉬는 중임을 알 수 있음', st1 && st1.pausedUntil > now);

  // ---- 워커가 다시 떠도 쉬기 유지, 반복되면 2배 ----
  const bg1b = runBg(s1, () => 200);
  const r1c = await bg1b.judge('c', '3333333');
  t('재시작: 저장된 쉬기를 지킴', r1c && r1c.paused === true && bg1b.calls.length === 0);
  const s1c = { ...noRss, 'ncs:pause': { until: now - 1000, n: 1 } };
  const bg1c = runBg(s1c, (u) => (/rss/.test(u) ? 404 : 429));
  await bg1c.judge('d', '4444444');
  await wait(20);
  t('반복: 다음 쉬기는 20분', s1c['ncs:pause'].n === 2 && s1c['ncs:pause'].until - now >= 19 * 60e3);

  // ---- 403 한 번은 쉬지 않고, 연달아 3번이면 쉼 ----
  const s2 = { ...noRss };
  const bg2 = runBg(s2, (u) => (/rss/.test(u) ? 404 : 403));
  const a = await bg2.judge('e', '5555555');
  t('403 1회: 쉬지 않음', a && a.ok === false && !a.paused && !s2['ncs:pause']);
  await bg2.judge('f', '6666666');
  await bg2.judge('g', '7777777');
  await wait(20);
  t('403 연속 3회: 쉬기 시작', !!s2['ncs:pause']);

  // ---- 받아 오지 못한 글은 잠시 다시 요청하지 않음 ----
  const s3 = { ...noRss };
  const bg3 = runBg(s3, () => 500);
  await bg3.judge('h', '8888888');
  const n3 = bg3.calls.length;
  t('실패: 모바일·PC 주소 한 번씩만 시도', posts(bg3.calls) === 2);
  const again = await bg3.judge('h', '8888888');
  t('실패: 같은 글을 바로 다시 요청하지 않음', again && again.ok === false && bg3.calls.length === n3);
  await bg3.judge('h', '9999999');
  t('실패: 같은 블로그의 RSS도 다시 요청하지 않음', bg3.calls.filter((u) => /rss/.test(u)).length === 1);
  await wait(600);
  t('실패: 워커가 다시 떠도 기억', s3['ncs:fails'] && Object.keys(s3['ncs:fails']).length >= 2);
  const bg3b = runBg(s3, () => 200);
  await bg3b.judge('h', '8888888');
  t('실패: 재시작 뒤에도 요청하지 않음', bg3b.calls.length === 0);

  console.log(fail ? `\n${fail}건 실패` : '\nbg 요청 쉬기 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
