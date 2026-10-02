/* 실제 Chromium에 확장을 올려 검증하는 E2E (네트워크 없이 재현 가능)
 *
 *  - 로컬 HTTP 서버가 코퍼스 원본 HTML(블로그 본문)·RSS를 지연(기본 본문 350ms·RSS 200ms)을 두고 제공
 *  - 확장의 ncs_test_hosts 설정으로 본문 fetch를 로컬 서버로 돌림
 *  - search.naver.com 요청은 가짜 검색 결과 페이지(코퍼스 글 카드 N개)로 응답
 *  - 확인: ① 브라우저 판정 결과가 Node 하네스(같은 src) 예측과 일치 ② 화면 근처 카드 판정 시간
 *          ③ 전체 판정 시간 ④ 검색 페이지 렌더러의 스크립트 시간·JS 힙
 *
 * 사용: node e2e/browser_e2e.js [--ext <확장 폴더>] [--label 이름] [--n 30] [--json out.json]
 *   --ext 를 주면 다른 버전(예: 이전 커밋을 풀어둔 폴더)을 같은 조건으로 측정해 비교할 수 있다.
 *   예측 일치 검사(①)는 기본 확장 폴더(현재 저장소)일 때만 수행한다.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { chromium } = require('playwright');

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(n);
  return i === -1 ? d : argv[i + 1];
};
const REPO = path.join(__dirname, '..', '..');
const EXT = path.resolve(arg('--ext', REPO));
const LABEL = arg('--label', path.basename(EXT));
const N = Number(arg('--n', 30));
const POST_DELAY = Number(arg('--post-delay', 350));
const RSS_DELAY = Number(arg('--rss-delay', 200));
const DIR = path.join(__dirname, '..', 'corpus_fresh3');
const isCurrent = EXT === path.resolve(REPO);

// ---- 코퍼스에서 N개 선택(노출 순서 그대로) ----
const corpus = JSON.parse(fs.readFileSync(path.join(DIR, 'corpus.json'), 'utf8')).filter((r) => !r.error).slice(0, N);
const htmlOf = (r) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'html', r.id + '.html.gz'))).toString();

function rssFor(r) {
  // 코퍼스에 기록된 발행 빈도(postsPerDay)를 재현하는 합성 RSS
  const ppd = (r.rss && r.rss.postsPerDay) || 0.5;
  const n = 20;
  const spanMs = (n / ppd) * 86400e3;
  const now = Date.now();
  let items = '';
  for (let i = 0; i < n; i++) {
    const d = new Date(now - (spanMs * i) / (n - 1)).toUTCString();
    items += `<item><title>글 ${i}</title><category>카테고리${i % 3}</category><pubDate>${d}</pubDate></item>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`;
}

// ---- 로컬 서버 ----
const byPath = new Map();
for (const r of corpus) {
  byPath.set(`/blog/${r.blogId}/${r.logNo}`, { html: htmlOf(r), r });
  byPath.set(`/rss/${r.blogId}.xml`, { xml: rssFor(r), r });
}
// 본문·RSS를 서로 다른 포트(=다른 호스트)로 제공 — 실서비스(m.blog / rss.blog)처럼 연결 풀이 분리되게.
// (한 포트에 몰면 HTTP/1.1 호스트당 6연결 제한에 걸려 실제보다 느리게 측정된다)
let postRequests = 0;
const handler = (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/blog/')) postRequests += 1;
  const hit = byPath.get(u.pathname);
  const send = (code, type, body) => {
    res.writeHead(code, { 'content-type': type, 'access-control-allow-origin': '*' });
    res.end(body);
  };
  if (!hit) return send(404, 'text/plain', 'nf');
  setTimeout(
    () => (hit.html ? send(200, 'text/html; charset=utf-8', hit.html) : send(200, 'application/xml; charset=utf-8', hit.xml)),
    hit.html ? POST_DELAY : RSS_DELAY
  );
};
const server = http.createServer(handler);
const rssServer = http.createServer(handler);

// ---- 가짜 검색 결과 페이지 ----
function serpHtml() {
  const cards = corpus
    .map(
      (r, i) => `<li class="bx" id="card${i}" style="min-height:120px;border-bottom:1px solid #eee;padding:10px">
      <div class="view_wrap"><div class="user_box"><a class="name" href="https://blog.naver.com/${r.blogId}">${r.blogId}</a></div>
      <div class="title_area"><a class="title_link" href="https://blog.naver.com/${r.blogId}/${r.logNo}">${(r.title || '').replace(/[<>&]/g, '')}<span class="blind">새 창 열림</span></a></div>
      <div class="dsc_area">미리보기 본문 ${i}</div></div></li>`
    )
    .join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>검색</title></head><body style="margin:0;font-family:sans-serif">
    <div id="main_pack"><section class="sc_new sp_nreview"><h2>블로그</h2><ul class="lst_view">${cards}</ul></section></div></body></html>`;
}

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  await new Promise((r) => rssServer.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const rssBase = `http://127.0.0.1:${rssServer.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ncs-e2e-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  await sw.evaluate(
    (hosts) =>
      // 테스트 호스트 + 데이터 처리 동의(설치 직후 설정 화면에서 누르는 '동의하고 시작'과 같은 기록)
      new Promise((r) =>
        chrome.storage.local.set({ ncs_test_hosts: hosts, 'ncs:consent': { v: 1e9, at: Date.now() } }, () =>
          chrome.storage.sync.set({ debug: false }, r)
        )
      ),
    { blog: base + '/blog', blogDesktop: base + '/blog', rss: rssBase + '/rss' }
  );
  // 장기 사용자 재현: 판정 캐시 N건을 미리 채움(구버전은 페이지마다 저장소 전체를 읽었다)
  const PREFILL = Number(arg('--prefill', 0));
  if (PREFILL) {
    await sw.evaluate(async (n) => {
      const sig = [{ id: 'stuffing', pts: 12, detail: "'키워드' 9.1회/1k자" }, { id: 'no_experience', pts: 28 }, { id: 'farm_volume', pts: 25, detail: '일 4.2건 발행' }];
      for (let b = 0; b < n; b += 500) {
        const put = {};
        for (let i = b; i < Math.min(n, b + 500); i++)
          put[`ncs:v8:fakeblog${i}:22433${String(i).padStart(7, '0')}`] = { t: Date.now(), v: 8, title: '가짜 캐시 글 제목입니다 '.repeat(3), len: 3000, img: 12, sp: { sponsored: false, matches: [], negation: false }, sl: { score: 45, signals: sig }, rss: { ppd: 4.2, cats: 5 } };
        await new Promise((r) => chrome.storage.local.set(put, r));
      }
    }, PREFILL);
  }
  await ctx.route('https://search.naver.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: serpHtml() })
  );

  const page = await ctx.newPage();
  // 카드별 판정 완료 시각 기록(탐색 시작 기준 ms)
  await page.addInitScript(() => {
    window.__judgedAt = {};
    const mark = () => {
      document.querySelectorAll('li.bx[id^="card"]').forEach((el) => {
        const st = el.getAttribute('data-ncs-state');
        if (st && st !== 'pending' && !(el.id in window.__judgedAt)) window.__judgedAt[el.id] = Math.round(performance.now());
      });
    };
    new MutationObserver(mark).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-ncs-state'] });
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  const t0 = Date.now();
  await page.goto('https://search.naver.com/search.naver?query=' + encodeURIComponent('테스트 검색'));

  // 판정 완료 여부: 구버전은 data-ncs-state=done|error, 신버전은 hidden|badged|shown|error
  const judgedCount = (ids) =>
    page.evaluate((ids) => {
      let n = 0;
      for (const id of ids) {
        const el = document.getElementById(id);
        const st = el && el.getAttribute('data-ncs-state');
        if (st && st !== 'pending') n += 1;
      }
      return n;
    }, ids);
  const waitJudged = async (ids, timeoutMs) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if ((await judgedCount(ids)) === ids.length) return Date.now();
      await page.waitForTimeout(25);
    }
    return null;
  };
  // 처음 화면(뷰포트 800px ≈ 카드 5~6장) + 여유: 앞 8장
  const firstIds = corpus.slice(0, 8).map((_, i) => 'card' + i);
  const allIds = corpus.map((_, i) => 'card' + i);
  const tFirst = await waitJudged(firstIds, 30000);
  await page.waitForTimeout(1500); // 스크롤 전 대기 — 화면 근처만 검사하는지 확인
  const postsBeforeScroll = postRequests;
  // 사람처럼 끝까지 스크롤
  for (let y = 0; y < 30; y++) {
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(120);
  }
  const tAll = await waitJudged(allIds, 60000);
  await page.waitForTimeout(300);
  const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

  // 결과 수집(구·신버전 공통 표지로 판별)
  const outcomes = await page.evaluate((n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const el = document.getElementById('card' + i);
      const hidden = el.classList.contains('ncs-removed');
      const badged = !!el.querySelector(':scope > .ncs-badge, :scope > .ncs-note-badge');
      out.push(hidden ? 'hidden' : badged ? 'badged' : 'shown');
    }
    return out;
  }, corpus.length);
  const offscreen = await sw.evaluate(async () =>
    chrome.runtime.getContexts ? (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length : -1
  );

  const judgedAt = await page.evaluate(() => window.__judgedAt);
  // 재검색(같은 결과) — 판정 캐시 적중 시 첫 화면 판정 시간
  const page2 = await ctx.newPage();
  await page2.addInitScript(() => {
    window.__judgedAt = {};
    new MutationObserver(() => {
      document.querySelectorAll('li.bx[id^="card"]').forEach((el) => {
        const st = el.getAttribute('data-ncs-state');
        if (st && st !== 'pending' && !(el.id in window.__judgedAt)) window.__judgedAt[el.id] = Math.round(performance.now());
      });
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['data-ncs-state'] });
  });
  const postsBeforeRevisit = postRequests;
  await page2.goto('https://search.naver.com/search.naver?query=' + encodeURIComponent('테스트 검색'));
  await page2.waitForTimeout(1500);
  const j2 = await page2.evaluate(() => window.__judgedAt);
  const t2 = firstIds.map((id) => j2[id]).filter((x) => x != null);
  const revisitFirstScreenMs = t2.length === firstIds.length ? Math.max(...t2) : null;
  const revisitFetches = postRequests - postsBeforeRevisit;
  const tsFirst = firstIds.map((id) => judgedAt[id]).filter((x) => x != null);
  const tm = await sw.evaluate(() => ({ tm: globalThis.__tm, jq: globalThis.__jq, origin: performance.timeOrigin }));
  if (tm && tm.tm) {
    const o = tm.origin;
    console.log('SW 판정 타이밍(ms, 첫 8건): 요청→시작 | fetch | offscreen대기 | 파싱 | 판정·저장');
    const jqMap = Object.fromEntries((tm.jq || []).map(([k, t]) => [k, t]));
    tm.tm.slice(0, 8).forEach((T) => console.log(`  ${T.k.padEnd(20)} req@${Math.round(jqMap[T.k] + o - (t0))} start+${Math.round(T.a - jqMap[T.k])} fetch ${Math.round(T.c - T.b)} off ${Math.round((T.d || T.c) - T.c)} parse ${Math.round((T.e || 0) - (T.d || 0))} judge ${Math.round((T.f || 0) - (T.e || 0))}`));
  }
  const res = {
    label: LABEL,
    firstCardMs: tsFirst.length ? Math.min(...tsFirst) : null,
    firstScreenAllMs: tsFirst.length === firstIds.length ? Math.max(...tsFirst) : null,
    n: corpus.length,
    firstScreenMs: tFirst ? tFirst - t0 : null,
    allMs: tAll ? tAll - t0 : null,
    pageScriptMs: Math.round((metrics.ScriptDuration || 0) * 1000),
    pageTaskMs: Math.round((metrics.TaskDuration || 0) * 1000),
    pageHeapMB: +((metrics.JSHeapUsedSize || 0) / 1048576).toFixed(1),
    postsFetchedBeforeScroll: postsBeforeScroll,
    revisitFirstScreenMs,
    revisitFetches,
    offscreenDocs: offscreen,
    hidden: outcomes.filter((o) => o === 'hidden').length,
    badged: outcomes.filter((o) => o === 'badged').length,
  };

  let mismatch = [];
  if (isCurrent) {
    // Node에서 같은 src로 예측(같은 합성 RSS 사용) → 브라우저 결과와 비교
    process.env.NCS_SRC = path.join(REPO, 'src');
    const NCS = require('../lib/env');
    const th = NCS.thresholds(NCS.DEFAULT_SETTINGS);
    corpus.forEach((r, i) => {
      const post = NCS.extractPost(htmlOf(r));
      const items = NCS.parseRss(rssFor(r));
      const v = NCS.judgePost(post, items ? NCS.rssStats(items) : null);
      const want = v.sp.sponsored || v.sl.score >= th.collapse ? 'hidden' : v.sl.score >= th.badge ? 'badged' : 'shown';
      if (want !== outcomes[i]) mismatch.push(`${r.id}: 예측 ${want} / 브라우저 ${outcomes[i]} (점수 ${v.sl.score})`);
    });
    res.predictionMatch = `${corpus.length - mismatch.length}/${corpus.length}`;
  }

  console.log(JSON.stringify(res));
  if (mismatch.length) console.log('불일치:\n  ' + mismatch.join('\n  '));
  const out = arg('--json', null);
  if (out) fs.writeFileSync(out, JSON.stringify(res, null, 1));
  await ctx.close();
  server.close();
  rssServer.close();
  fs.rmSync(profile, { recursive: true, force: true });
  if (isCurrent && (mismatch.length || res.offscreenDocs === 0 || !tAll)) process.exit(1);
}

main().catch((e) => {
  console.error('E2E 오류:', e);
  server.close();
  rssServer.close();
  process.exit(1);
});
