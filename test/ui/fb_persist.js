/* 피드백 영속성·병합·쿼터 실패·차단 테스트 — chrome.storage 스텁 공유 "페이지" 시뮬레이션 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SRC = require('path').join(__dirname, '..', '..', 'src');
let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};

// 데이터 처리 동의(config.js CONSENT_*) — 동의한 상태로 시작
const CONSENT_V = Number(/CONSENT_VERSION = (\d+)/.exec(fs.readFileSync(path.join(SRC, 'config.js'), 'utf8'))[1]);
function makeChrome(backing) {
  if (!('ncs:consent' in backing.local)) backing.local['ncs:consent'] = { v: CONSENT_V, at: 1 };
  backing.listeners = backing.listeners || [];
  backing.msgs = backing.msgs || [];
  function notify(area, obj) {
    const changes = {};
    for (const k of Object.keys(obj)) changes[k] = { newValue: obj[k] };
    backing.listeners.forEach((fn) => {
      try {
        fn(changes, area);
      } catch (e) {}
    });
  }
  const c = {
    runtime: {
      id: 'test',
      lastError: undefined,
      sendMessage: (m, cb) => {
        backing.msgs.push(m);
        if (m && m.type === 'NCS_PRUNE_STORAGE') {
          if (backing.pruneClears) backing.quotaFull = false;
          cb && setTimeout(() => cb({ ok: true, removed: 1 }), 0);
          return;
        }
        cb && setTimeout(() => cb(null), 0);
      },
      onMessage: { addListener() {} },
    },
    storage: {
      local: {
        get: (k, cb) =>
          setTimeout(
            () => cb(typeof k === 'string' ? { [k]: backing.local[k] } : { ...backing.local }),
            0
          ),
        set: (o, cb) => {
          if (backing.quotaFull) {
            // 쿼터 초과 재현: lastError를 세팅한 채 콜백
            c.runtime.lastError = { message: 'QUOTA_BYTES exceeded' };
            cb && cb();
            c.runtime.lastError = undefined;
            return;
          }
          Object.assign(backing.local, JSON.parse(JSON.stringify(o)));
          cb && setTimeout(cb, 0);
          setTimeout(() => notify('local', o), 0);
        },
        remove: (k, cb) => {
          (Array.isArray(k) ? k : [k]).forEach((key) => delete backing.local[key]);
          cb && setTimeout(cb, 0);
        },
      },
      sync: {
        get: (d, cb) => setTimeout(() => cb({ ...d, ...backing.sync }), 0),
        set: (o, cb) => {
          Object.assign(backing.sync, JSON.parse(JSON.stringify(o)));
          cb && setTimeout(cb, 0);
        },
      },
      onChanged: { addListener: (fn) => backing.listeners.push(fn) },
    },
  };
  return c;
}

async function newPage(backing) {
  const dom = new JSDOM(
    `<!doctype html><html><body><ul>
      <li id="c1"><a href="https://blog.naver.com/testblog/223000000001">테스트 글 A</a><p>본문</p></li>
      <li id="c2"><a href="https://blog.naver.com/otherblog/223000000002">테스트 글 B</a><p>본문</p></li>
     </ul></body></html>`,
    { url: 'https://search.naver.com/search.naver?query=test', runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.chrome = makeChrome(backing);
  for (const f of ['config.js', 'scoring.js', 'parse.js', 'content.js'])
    w.eval(fs.readFileSync(path.join(SRC, f), 'utf8'));
  await w.__ncs.ready;
  await new Promise((r) => setTimeout(r, 80));
  return w;
}
const click = (w, el) =>
  el.dispatchEvent(new w.Event('click', { bubbles: true, cancelable: true }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // ===== 시나리오 1: 정상 저장 + 페이지 간 유지 =====
  const b1 = { local: {}, sync: {} };
  const p1 = await newPage(b1);
  click(p1, p1.document.querySelector('#c1 .ncs-fb-good'));
  await wait(60);
  t('저장: storage 기록(글별 독립 키)', b1.local['ncsfb:testblog/223000000001']?.label === 'good');
  const p2 = await newPage(b1);
  t(
    '재검색(새 페이지)에서 선택 복원',
    p2.document.querySelector('#c1 .ncs-fb-good').classList.contains('ncs-on')
  );

  // ===== 시나리오 2: 쿼터 초과(쓰기 실패)에서도 다른 글 선택이 이전 선택을 지우지 않음 =====
  const b2 = { local: {}, sync: {}, quotaFull: true, pruneClears: false };
  const p3 = await newPage(b2);
  const a = p3.document.querySelector('#c1 .ncs-fb-good');
  const bBtn = p3.document.querySelector('#c2 .ncs-fb-hide');
  click(p3, a);
  await wait(80);
  t('쿼터 실패: A 선택은 메모리 유지', a.classList.contains('ncs-on'));
  click(p3, bBtn);
  await wait(80);
  t('쿼터 실패: B 선택 후에도 A 유지(증상2 회귀)', a.classList.contains('ncs-on'));
  t('쿼터 실패: B도 선택 표시', bBtn.classList.contains('ncs-on'));
  t(
    '쓰기 실패 시 정리 요청 발신',
    b2.msgs.some((m) => m && m.type === 'NCS_PRUNE_STORAGE')
  );

  // ===== 시나리오 3: 정리로 공간 확보되면 재시도 저장 성공 =====
  const b3 = { local: {}, sync: {}, quotaFull: true, pruneClears: true };
  const p4 = await newPage(b3);
  click(p4, p4.document.querySelector('#c1 .ncs-fb-hide'));
  await wait(100);
  t(
    '정리 후 재시도로 저장 성공',
    b3.local['ncsfb:testblog/223000000001']?.label === 'hide'
  );

  // ===== 시나리오 4: 차단 — 해당 블로그만 숨김 =====
  const b4 = { local: {}, sync: {} };
  const p5 = await newPage(b4);
  click(p5, p5.document.querySelector('#c1 .ncs-fb-block'));
  await wait(60);
  t('차단: 대상 카드 숨김', p5.document.querySelector('#c1').classList.contains('ncs-removed'));
  t('차단: 다른 블로그 카드는 유지', !p5.document.querySelector('#c2').classList.contains('ncs-removed'));
  t('차단: blockBlogs 저장', (b4.sync.blockBlogs || []).includes('testblog'));
  const p6 = await newPage(b4);
  t('차단: 다음 페이지에서도 유지', p6.document.querySelector('#c1').classList.contains('ncs-removed'));

  console.log(fail ? `\n${fail}건 실패` : '\n영속성·쿼터·차단 테스트 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
