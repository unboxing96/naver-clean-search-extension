/* 실서비스 수집기 — bg.js의 fetch 순서(모바일 우선 → 데스크톱 PostView 폴백)를 재현한다. */
'use strict';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

async function fetchText(url, timeoutMs = 20000) {
  const res = await fetch(url, {
    headers: {
      'user-agent': UA,
      'accept-language': 'ko-KR,ko;q=0.9,en;q=0.5',
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
  return await res.text();
}

/** 블로그 탭 검색 결과에서 노출 순서대로 (blogId, logNo) 추출 */
async function searchBlogPosts(keyword, limit = 12) {
  const url =
    'https://search.naver.com/search.naver?ssc=tab.blog.all&sm=tab_jum&query=' +
    encodeURIComponent(keyword);
  const html = await fetchText(url);
  const re = /https:\/\/(?:m\.)?blog\.naver\.com\/([A-Za-z0-9_.-]+)\/(\d{6,})/g;
  const seen = new Set();
  const out = [];
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const key = m[1] + '/' + m[2];
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ blogId: m[1], logNo: m[2] });
  }
  return out;
}

/** bg.js fetchPostHtml과 동일한 폴백 순서 */
async function fetchPostHtml(blogId, logNo) {
  const id = encodeURIComponent(blogId);
  try {
    return { html: await fetchText(`https://m.blog.naver.com/${id}/${logNo}`), source: 'mobile' };
  } catch (e) {
    return {
      html: await fetchText(
        `https://blog.naver.com/PostView.naver?blogId=${id}&logNo=${encodeURIComponent(logNo)}`
      ),
      source: 'desktop',
    };
  }
}

async function fetchRssXml(blogId) {
  try {
    return await fetchText(`https://rss.blog.naver.com/${encodeURIComponent(blogId)}.xml`);
  } catch (e) {
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 완만한 동시성 실행기 (기본 3, 잡 사이 지연) */
async function runPool(jobs, concurrency = 3, delayMs = 250) {
  const results = new Array(jobs.length);
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const i = next++;
      try {
        results[i] = await jobs[i]();
      } catch (e) {
        results[i] = { error: String((e && e.message) || e) };
      }
      await sleep(delayMs);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return results;
}

module.exports = { fetchText, searchBlogPosts, fetchPostHtml, fetchRssXml, runPool, sleep };
