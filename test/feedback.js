'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const SRC = ['config.js', 'scoring.js', 'parse.js', 'content.js'].map((name) =>
  fs.readFileSync(path.join(ROOT, 'src', name), 'utf8')
);

const CONSENT_V = Number(/CONSENT_VERSION = (\d+)/.exec(SRC[0])[1]); // 데이터 처리 동의 버전(config.js)

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function makeSharedChrome() {
  // 데이터 처리 동의(config.js CONSENT_*) — 동의한 상태로 시작
  const localData = { 'ncs:consent': { v: CONSENT_V, at: 1 } };
  const localListeners = new Set();
  const backgroundMessageListeners = new Set();
  const contentMessageListeners = [];
  const installedListeners = [];
  const pendingSets = [];
  let holdSets = false;

  function emitLocal(changes) {
    for (const listener of localListeners) listener(changes, 'local');
  }

  const storage = {
    sync: {
      get(defaults, cb) {
        cb({ ...defaults, enabled: true, hideAds: false, filterSponsored: false, filterSlop: false });
      },
      set(_obj, cb) { cb && cb(); },
    },
    local: {
      get(key, cb) {
        if (key == null) return queueMicrotask(() => cb(clone(localData)));
        const result = {};
        // 실제 chrome.storage처럼 문자열·배열 키를 모두 지원
        for (const k of Array.isArray(key) ? key : [key]) {
          if (typeof k === 'string' && Object.prototype.hasOwnProperty.call(localData, k)) {
            result[k] = clone(localData[k]);
          }
        }
        queueMicrotask(() => cb(result));
      },
      set(obj, cb) {
        const run = () => {
          const changes = {};
          for (const [key, value] of Object.entries(obj)) {
            changes[key] = { oldValue: clone(localData[key]), newValue: clone(value) };
            localData[key] = clone(value);
          }
          emitLocal(changes);
          cb && cb();
        };
        if (holdSets) pendingSets.push(run);
        else queueMicrotask(run);
      },
      remove(key, cb) {
        const keys = Array.isArray(key) ? key : [key];
        const changes = {};
        for (const k of keys) {
          if (!Object.prototype.hasOwnProperty.call(localData, k)) continue;
          changes[k] = { oldValue: clone(localData[k]), newValue: undefined };
          delete localData[k];
        }
        emitLocal(changes);
        cb && cb();
      },
    },
    onChanged: { addListener: (fn) => localListeners.add(fn) },
  };

  function dispatchBackground(msg, cb) {
    const listener = [...backgroundMessageListeners][0];
    if (!listener) return cb && cb(null);
    let answered = false;
    const sendResponse = (value) => {
      if (answered) return;
      answered = true;
      cb && cb(value);
    };
    const async = listener(msg, { tab: { id: 1 } }, sendResponse);
    if (async !== true && !answered) sendResponse(undefined);
  }

  const backgroundChrome = {
    runtime: {
      id: 'test-extension',
      lastError: null,
      onMessage: { addListener: (fn) => backgroundMessageListeners.add(fn) },
      onInstalled: { addListener: (fn) => (installedListeners.push(fn)) },
      getManifest: () => ({ version: 'test' }),
      onStartup: { addListener() {} },
    },
    storage,
    action: {
      setBadgeText() {}, setBadgeBackgroundColor() {}, setBadgeTextColor() {},
    },
  };

  const bgContext = vm.createContext({
    chrome: backgroundChrome,
    fetch: async () => { throw new Error('network not expected'); },
    URL,
    Date,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
    console,
  });
  bgContext.importScripts = (...names) => {
    for (const name of names) {
      const source = fs.readFileSync(path.join(ROOT, 'src', name), 'utf8');
      vm.runInContext(source, bgContext, { filename: name });
    }
  };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'bg.js'), 'utf8'), bgContext, {
    filename: 'bg.js',
  });

  function contentChrome() {
    const listeners = new Set();
    contentMessageListeners.push(listeners);
    return {
      runtime: {
        id: 'test-extension',
        lastError: null,
        onMessage: { addListener: (fn) => listeners.add(fn) },
        sendMessage: dispatchBackground,
      },
      storage,
    };
  }

  return {
    contentChrome,
    localData,
    async fireInstalled(reason) {
      for (const fn of installedListeners) fn({ reason });
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    holdWrites() { holdSets = true; },
    async drainWritesNewestFirst() {
      while (pendingSets.length) {
        const job = pendingSets.pop();
        job();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      holdSets = false;
    },
    async sendToContent(index, msg) {
      const listener = [...contentMessageListeners[index]].at(-1);
      assert(listener, 'content message listener missing');
      return await new Promise((resolve) => {
        const async = listener(msg, {}, resolve);
        if (async !== true) resolve(undefined);
      });
    },
  };
}

async function openPage(shared, suffix) {
  const html = `<!doctype html><body>
    <article><a href="https://blog.naver.com/blogA/111111${suffix}">글 A</a></article>
    <article><a href="https://blog.naver.com/blogB/222222${suffix}">글 B</a></article>
  </body>`;
  const dom = new JSDOM(html, {
    url: 'https://search.naver.com/search.naver?query=test',
    runScripts: 'outside-only',
  });
  dom.window.chrome = shared.contentChrome();
  for (const code of SRC) dom.window.eval(code);
  await dom.window.__ncs.ready;
  await new Promise((resolve) => setTimeout(resolve, 10));
  return dom;
}

function selectedLabels(dom) {
  return [...dom.window.document.querySelectorAll('.ncs-fb-btn.ncs-on')].map((el) => el.textContent);
}

// 피드백은 글마다 'ncsfb:' 접두 키로 저장된다(단일 맵은 동시 저장 레이스가 있어 폐기)
function storedFeedbackCount(shared) {
  return Object.keys(shared.localData).filter((k) => k.startsWith('ncsfb:')).length;
}

async function testSamePageKeepsMultipleSelections() {
  const shared = makeSharedChrome();
  const page = await openPage(shared, '');
  const buttons = page.window.document.querySelectorAll('.ncs-fb-hide');
  buttons[0].click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  buttons[1].click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(storedFeedbackCount(shared), 2);
  assert.equal(selectedLabels(page).length, 2);
  assert.equal(shared.localData['ncsfb:blogA/111111'].label, 'hide'); // 새 라벨 값
  page.window.__ncs.destroy();
  page.window.close();
}

async function testConcurrentPagesDoNotLoseSelections() {
  const shared = makeSharedChrome();
  const pageA = await openPage(shared, '');
  const pageB = await openPage(shared, '');
  shared.holdWrites();
  pageA.window.document.querySelectorAll('.ncs-fb-hide')[0].click();
  pageB.window.document.querySelectorAll('.ncs-fb-good')[1].click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  // 나중 요청이 먼저 끝나는 실제 비결정적 스케줄을 강제로 재현한다.
  await shared.drainWritesNewestFirst();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(storedFeedbackCount(shared), 2);
  pageA.window.__ncs.destroy();
  pageB.window.__ncs.destroy();
  pageA.window.close();
  pageB.window.close();
}

async function testRefreshRestoresAllSelections() {
  const shared = makeSharedChrome();
  shared.localData['ncsfb:blogA/111111'] = { label: 'ai', blogId: 'blogA', logNo: '111111', at: 1 };
  shared.localData['ncsfb:blogB/222222'] = { label: 'good', blogId: 'blogB', logNo: '222222', at: 2 };
  const page = await openPage(shared, '');
  assert.deepEqual(selectedLabels(page).sort(), ['괜찮은 글', '숨기기']); // 구버전 'ai' = 숨기기
  page.window.__ncs.destroy();
  page.window.close();
}

// 새 라벨('hide')과 구버전 라벨('ad')은 모두 숨김 — 카드가 숨고 '숨기기'가 눌린 상태로 복원
async function testHideAndLegacyAdLabelsHide() {
  const shared = makeSharedChrome();
  shared.localData['ncsfb:blogA/111111'] = { label: 'hide', blogId: 'blogA', logNo: '111111', at: 1 };
  shared.localData['ncsfb:blogB/222222'] = { label: 'ad', blogId: 'blogB', logNo: '222222', at: 2 };
  const page = await openPage(shared, '');
  assert.deepEqual(selectedLabels(page), ['숨기기', '숨기기']);
  const cards = [...page.window.document.querySelectorAll('article')];
  assert.ok(cards.every((c) => c.classList.contains('ncs-removed')), '사용자가 숨긴 글이 보임');
  const items = page.window.__ncs.items();
  assert.ok(items.length === 2 && items.every((i) => i.kind === 'mine' && i.msg === '내가 숨긴 글'));
  page.window.__ncs.destroy();
  page.window.close();
}

// 구형 단일 맵('ncs:feedback')은 업데이트 설치 때 백그라운드가 한 번만 이전한다
// (예전에는 검색 페이지마다 저장소 전체를 읽어 확인했다)
async function testLegacyMapMigratedOnUpdate() {
  const shared = makeSharedChrome();
  shared.localData['ncs:feedback'] = {
    'blogA/111111': { label: 'ai', blogId: 'blogA', logNo: '111111', at: 1 },
    'blogB/222222': { label: 'good', blogId: 'blogB', logNo: '222222', at: 2 },
  };
  await shared.fireInstalled('update');
  assert.ok(!('ncs:feedback' in shared.localData), '구형 맵이 남아 있음');
  assert.equal(shared.localData['ncsfb:blogA/111111'].label, 'ai');
  const page = await openPage(shared, '');
  assert.deepEqual(selectedLabels(page).sort(), ['괜찮은 글', '숨기기']); // 구버전 'ai' = 숨기기
  page.window.__ncs.destroy();
  page.window.close();
}

(async () => {
  const tests = [
    ['같은 페이지에서 여러 글 선택 유지', testSamePageKeepsMultipleSelections],
    ['동시 페이지 저장도 여러 글 선택 유지', testConcurrentPagesDoNotLoseSelections],
    ['새로고침 후 모든 선택 복원', testRefreshRestoresAllSelections],
    ["'hide'·구버전 'ad' 라벨 모두 숨김", testHideAndLegacyAdLabelsHide],
    ['구형 피드백 맵은 업데이트 때 이전', testLegacyMapMigratedOnUpdate],
  ];
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('ok', name);
    } catch (error) {
      failed += 1;
      console.error('FAIL', name, '\n ', error.message);
    }
  }
  process.exit(failed ? 1 : 0);
})();
