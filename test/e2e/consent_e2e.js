/* 데이터 처리 고지·동의 흐름 E2E — 실제 Chromium에 확장을 새로 설치해 확인 (네트워크 없이 재현 가능)
 *
 *  ① 설치 직후 설정 화면이 열리고 맨 위에 고지·동의 카드가 보인다
 *  ② 동의 전: 검색 화면에서 아무것도 숨기지 않고, 블로그 글을 한 건도 받아 오지 않으며, '시작하기' 안내만 뜬다
 *  ③ 안내의 '시작하기' → 설정(동의) 화면이 열린다
 *  ④ 팝업도 동의 전에는 고지와 '동의하고 시작'만 보여 준다
 *  ⑤ 팝업에서 동의 → 열려 있던 검색 화면이 새로고침 없이 바로 판정·숨김을 시작한다
 *  ⑥ 동의 뒤 팝업·설정 화면이 정상 화면으로 바뀐다
 *
 * 사용: node e2e/consent_e2e.js [--ext <확장 폴더>]   (기본: 저장소 루트. 제출본 확인은 --ext ../dist/store)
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
const DIR = path.join(__dirname, '..', 'corpus_fresh3');
const corpus = JSON.parse(fs.readFileSync(path.join(DIR, 'corpus.json'), 'utf8')).filter((r) => !r.error).slice(0, 10);
const htmlOf = (r) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'html', r.id + '.html.gz'))).toString();

let fail = 0;
const t = (name, cond, extra) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name + (extra ? ` (${extra})` : ''));
  if (!cond) fail++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000, step = 100) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await wait(step);
  }
  return false;
}

// ---- 로컬 서버(블로그 본문·RSS) ----
const byPath = new Map();
for (const r of corpus) {
  byPath.set(`/blog/${r.blogId}/${r.logNo}`, htmlOf(r));
  const ppd = (r.rss && r.rss.postsPerDay) || 0.5;
  let items = '';
  for (let i = 0; i < 20; i++)
    items += `<item><title>글 ${i}</title><category>c${i % 3}</category><pubDate>${new Date(Date.now() - (i / ppd) * 86400e3).toUTCString()}</pubDate></item>`;
  byPath.set(`/rss/${r.blogId}.xml`, `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>t</title>${items}</channel></rss>`);
}
let postRequests = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/blog/')) postRequests += 1;
  const body = byPath.get(u.pathname);
  res.writeHead(body ? 200 : 404, {
    'content-type': u.pathname.endsWith('.xml') ? 'application/xml; charset=utf-8' : 'text/html; charset=utf-8',
    'access-control-allow-origin': '*',
  });
  res.end(body || 'nf');
});

function serpHtml() {
  const cards = corpus
    .map(
      (r, i) => `<li class="bx" id="card${i}" style="min-height:90px;border-bottom:1px solid #eee;padding:8px">
      <div class="view_wrap"><div class="user_box"><a class="name" href="https://blog.naver.com/${r.blogId}">${r.blogId}</a></div>
      <div class="title_area"><a class="title_link" href="https://blog.naver.com/${r.blogId}/${r.logNo}">${(r.title || '').replace(/[<>&]/g, '')}</a></div>
      <div class="dsc_area">미리보기 ${i}</div></div></li>`
    )
    .join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>검색</title></head><body style="margin:0;font-family:sans-serif">
    <div id="main_pack"><section class="sc_new sp_power"><h2>파워링크</h2><ul><li id="ad0"><span>광고</span> <a href="https://ad.example.com/">광고 문구</a></li></ul></section>
    <section class="sc_new sp_nreview"><h2>블로그</h2><ul class="lst_view">${cards}</ul></section></div></body></html>`;
}

async function main() {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ncs-consent-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1200, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  const errors = [];
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = sw.url().split('/')[2];
  // 본문·RSS만 로컬 서버로(개발 설치 전용 설정). 동의 기록은 넣지 않는다.
  await sw.evaluate(
    (h) => new Promise((r) => chrome.storage.local.set({ ncs_test_hosts: h }, r)),
    { blog: base + '/blog', blogDesktop: base + '/blog', rss: base + '/rss' }
  );
  await ctx.route('https://search.naver.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: serpHtml() })
  );
  const optionsUrl = `chrome-extension://${extId}/options.html`;
  const findOptions = () => ctx.pages().find((p) => p.url().startsWith(optionsUrl));

  // ① 설치 직후 설정 화면 + 고지 카드
  await until(() => !!findOptions(), 8000);
  let opt = findOptions();
  t('① 설치 직후 설정 화면이 열림', !!opt);
  if (opt) {
    await opt.waitForLoadState();
    await wait(300);
    const st = await opt.evaluate(() => ({
      consent: !document.getElementById('consent').hidden,
      items: document.querySelectorAll('#consentItems li').length,
      welcome: !document.getElementById('welcome').hidden,
      top: document.getElementById('consent').getBoundingClientRect().top,
    }));
    t('① 고지·동의 카드가 첫 화면에 보임', st.consent && st.items === 4 && st.top < 400, `항목 ${st.items}개, 위치 ${Math.round(st.top)}px`);
    t('① 동의 전에는 사용법 안내 대신 고지', !st.welcome);
    await opt.close();
  }

  // ② 동의 전 검색 화면
  const page = await ctx.newPage();
  await page.goto('https://search.naver.com/search.naver?query=%EB%A7%9B%EC%A7%91');
  await wait(2000);
  const pre = await page.evaluate(() => ({
    removed: document.querySelectorAll('.ncs-removed').length,
    ui: document.querySelectorAll('.ncs-fb, .ncs-note').length,
    pill: (() => {
      const p = document.querySelector('.ncs-pill');
      return p && !p.hidden ? p.textContent : '';
    })(),
  }));
  t('② 동의 전: 숨긴 것 없음(광고 포함)', pre.removed === 0 && pre.ui === 0);
  t('② 동의 전: 블로그 글 요청 0건', postRequests === 0, `${postRequests}건`);
  t('② 동의 전: 시작 안내 알약', /시작하기/.test(pre.pill), pre.pill);

  // ③ '시작하기' → 설정(동의) 화면
  const newPage = ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null);
  await page.click('.ncs-pill .ncs-pill-btn');
  const opened = await newPage;
  t('③ 시작하기 → 설정 화면 열림', !!opened && opened.url().startsWith(optionsUrl), opened ? opened.url() : '없음');
  if (opened) await opened.close();

  // ④ 팝업(동의 전)
  await page.bringToFront();
  const tabId = await sw.evaluate(
    () => new Promise((r) => chrome.tabs.query({ active: true, lastFocusedWindow: true }, (tabs) => r(tabs[0] && tabs[0].id)))
  );
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 340, height: 600 });
  await popup.goto(`chrome-extension://${extId}/popup.html?tab=${tabId}`);
  await wait(500);
  const pp = await popup.evaluate(() => ({
    consent: !document.getElementById('consentBox').hidden,
    tab: !document.getElementById('tab').hidden,
    filters: !document.getElementById('filterBox').hidden,
  }));
  t('④ 팝업: 동의 전에는 고지만', pp.consent && !pp.tab && !pp.filters);

  // ⑤ 팝업에서 동의 → 검색 화면이 새로고침 없이 시작
  await popup.click('#consentAgree');
  const started = await until(
    async () => postRequests > 0 && (await page.evaluate(() => document.querySelectorAll('.ncs-fb').length > 0)),
    8000
  );
  t('⑤ 동의하면 새로고침 없이 판정 시작', started && postRequests > 0, `글 요청 ${postRequests}건`);
  await until(() => page.evaluate(() => !document.querySelector('.ncs-pill') || !/시작하기/.test(document.querySelector('.ncs-pill').textContent)), 4000);
  const post = await page.evaluate(() => ({
    ad: document.getElementById('ad0').closest('.ncs-removed, [data-ncs-ad]') !== null || getComputedStyle(document.querySelector('.sp_power')).display === 'none',
    removed: document.querySelectorAll('.ncs-removed').length,
    pill: (() => {
      const p = document.querySelector('.ncs-pill');
      return p && !p.hidden ? p.textContent : '';
    })(),
  }));
  t('⑤ 광고 영역 숨김', post.ad);
  t('⑤ 안내 알약이 사라지거나 요약으로 바뀜', !/시작하기/.test(post.pill), post.pill || '(숨김)');

  // ⑥ 동의 뒤 팝업·설정 화면
  await popup.reload();
  await wait(700);
  const pp2 = await popup.evaluate(() => ({
    consent: !document.getElementById('consentBox').hidden,
    tab: !document.getElementById('tab').hidden,
    text: document.getElementById('tab').textContent.trim(),
  }));
  t('⑥ 팝업: 정상 화면', !pp2.consent && pp2.tab && /이 페이지|걸러낼 글 없음/.test(pp2.text), pp2.text.slice(0, 40));
  const opt2 = await ctx.newPage();
  await opt2.goto(optionsUrl);
  await wait(500);
  const o2 = await opt2.evaluate(() => ({
    consent: !document.getElementById('consent').hidden,
    welcome: !document.getElementById('welcome').hidden,
  }));
  t('⑥ 설정: 고지 카드 사라지고 사용법 안내 표시', !o2.consent && o2.welcome);

  t('페이지 스크립트 오류 없음', errors.length === 0, errors.slice(0, 3).join(' | '));
  await ctx.close();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });
  console.log(fail ? `\n${fail}건 실패` : '\n동의 흐름 E2E 통과');
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error('오류:', e);
  process.exit(1);
});
