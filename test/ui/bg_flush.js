/* bg.js 피드백 자동 동기화 검증 — ncsfb: 변경 → 네이티브 호스트로 덤프 전송 */
'use strict';
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', '..', 'src');
let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};

const store = {
  'ncsfb:a/1': { blogId: 'a', logNo: '1', label: 'ai', at: 2 },
  'ncsfb:b/2': { blogId: 'b', logNo: '2', label: 'good', at: 1 },
  'ncs:v7:x:1': { t: Date.now() }, // 판정 캐시는 덤프에 포함되면 안 됨
};
let msgListener = null;
let changeListener = null;
const nativeCalls = [];

global.importScripts = (f) => require(SRC + '/' + f);
global.chrome = {
  runtime: {
    lastError: undefined,
    onMessage: { addListener: (fn) => (msgListener = fn) },
    onInstalled: { addListener() {} },
    getManifest: () => ({ version: 'test' }), // update_url 없음 = 개발 설치
    onStartup: { addListener() {} },
    sendNativeMessage: (host, payload, cb) => {
      nativeCalls.push({ host, payload });
      setTimeout(() => cb({ ok: true, count: payload.count }), 0);
    },
  },
  storage: {
    onChanged: { addListener: (fn) => (changeListener = fn) },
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
  // 1) 수동 동기화 메시지
  const st = await new Promise((resolve) => {
    const ret = msgListener({ type: 'NCS_FLUSH_FEEDBACK' }, null, resolve);
    if (ret !== true) resolve(undefined);
  });
  t('동기화 응답 ok', st && st.ok === true && st.count === 2);
  t('호스트 호출됨', nativeCalls.length === 1 && nativeCalls[0].host === 'com.ncs.feedback_sink');
  const p = nativeCalls[0].payload;
  t('덤프에 피드백만 포함', p.count === 2 && p.feedback.length === 2);
  t('시간순 정렬', p.feedback[0].label === 'good' && p.feedback[1].label === 'ai');
  t('lastFlush 기록', store['ncs:lastFlush'] && store['ncs:lastFlush'].ok === true);

  // 2) ncsfb: 변경 → 디바운스 후 자동 전송
  t('storage 변경 리스너 등록됨', typeof changeListener === 'function');
  changeListener({ 'ncsfb:c/3': { newValue: { label: 'ad' } } }, 'local');
  store['ncsfb:c/3'] = { blogId: 'c', logNo: '3', label: 'ad', at: 3 };
  await new Promise((r) => setTimeout(r, 3300));
  t('변경 감지 자동 동기화', nativeCalls.length === 2 && nativeCalls[1].payload.count === 3);

  console.log(fail ? `\n${fail}건 실패` : '\nbg 동기화 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
