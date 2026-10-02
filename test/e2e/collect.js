/* 실검색 E2E 수집 + 판정 덤프
 * 사용: node e2e/collect.js [키워드...]   (생략 시 기본 키워드 세트)
 * 산출:
 *   corpus/corpus.json         — 포스트별 추출 텍스트 + 확장 판정(현행 코드 기준)
 *   corpus/html/*.html.gz      — 원본 HTML (extractPost 회귀용)
 *   corpus/report.md           — 사람이 읽는 요약
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const NCS = require('../lib/env');
const { searchBlogPosts, fetchPostHtml, fetchRssXml, runPool } = require('../lib/naver');

const DEFAULT_KEYWORDS = [
  '강남 맛집',
  '제주도 가볼만한곳',
  '노트북 추천',
  '유산균 추천',
  '연말정산 환급금',
  '임플란트 가격',
  '강아지 사료 추천',
  '부산 숙소 추천',
];
const PER_KEYWORD = 12;

const OUT = process.env.NCS_OUT
  ? path.resolve(process.env.NCS_OUT)
  : path.join(__dirname, '..', 'corpus');
const HTML_DIR = path.join(OUT, 'html');
fs.mkdirSync(HTML_DIR, { recursive: true });

// parse.js 내부 컨테이너 목록과 동일(진단용 — 어떤 컨테이너에 매칭됐는지 기록)
const CONTAINER_PROBES = [
  '.se-main-container',
  '#viewTypeSelector',
  '.post_ct',
  '#postViewArea',
  '.se_component_wrap',
  '#post-view',
];

function probeContainer(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const sel of CONTAINER_PROBES) {
    if (doc.querySelector(sel)) return sel;
  }
  return null;
}

async function collectOne(keyword, kwIdx, post, rank) {
  const { blogId, logNo } = post;
  const t0 = Date.now();
  const { html, source } = await fetchPostHtml(blogId, logNo);
  const rssXml = await fetchRssXml(blogId);

  const extracted = NCS.extractPost(html);
  const rssItems = rssXml ? NCS.parseRss(rssXml) : null;
  const rss = rssItems ? NCS.rssStats(rssItems) : null;

  const sp = NCS.detectSponsored({
    text: extracted.text,
    imgSrcs: extracted.imgSrcs,
    linkHrefs: extracted.linkHrefs,
  });
  const sl = NCS.scoreSlop({
    text: extracted.text,
    bodyText: extracted.bodyText,
    imageCount: extracted.imageCount,
    title: extracted.title,
    query: keyword,
    imgSrcs: extracted.imgSrcs,
    rss,
  });

  const id = `${kwIdx}-${String(rank).padStart(2, '0')}_${blogId}_${logNo}`;
  fs.writeFileSync(path.join(HTML_DIR, id + '.html.gz'), zlib.gzipSync(html));

  return {
    id,
    keyword,
    rank,
    blogId,
    logNo,
    url: `https://m.blog.naver.com/${blogId}/${logNo}`,
    fetchSource: source,
    fetchMs: Date.now() - t0,
    container: probeContainer(html),
    title: extracted.title,
    textLen: extracted.text.length,
    imageCount: extracted.imageCount,
    rss,
    verdict: {
      sponsored: sp.sponsored,
      spStrength: sp.strength,
      spMatches: sp.matches,
      spNegation: sp.negation,
      slopScore: sl.score,
      signals: sl.signals,
    },
    text: extracted.text,
  };
}

(async () => {
  const keywords = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_KEYWORDS;
  const rows = [];

  for (let k = 0; k < keywords.length; k++) {
    const keyword = keywords[k];
    process.stderr.write(`[검색] ${keyword} ... `);
    let posts;
    try {
      posts = await searchBlogPosts(keyword, PER_KEYWORD);
    } catch (e) {
      process.stderr.write(`실패: ${e.message}\n`);
      continue;
    }
    process.stderr.write(`${posts.length}건\n`);

    const jobs = posts.map((p, i) => () => collectOne(keyword, k, p, i + 1));
    const results = await runPool(jobs, 3, 300);
    results.forEach((r, i) => {
      if (r && !r.error) {
        rows.push(r);
      } else {
        rows.push({
          id: `${k}-${String(i + 1).padStart(2, '0')}_${posts[i].blogId}_${posts[i].logNo}`,
          keyword,
          rank: i + 1,
          blogId: posts[i].blogId,
          logNo: posts[i].logNo,
          error: r ? r.error : 'unknown',
        });
        process.stderr.write(`  [오류] ${posts[i].blogId}/${posts[i].logNo}: ${r && r.error}\n`);
      }
    });
  }

  fs.writeFileSync(path.join(OUT, 'corpus.json'), JSON.stringify(rows, null, 1));

  // 요약 리포트
  const ok = rows.filter((r) => !r.error);
  const lines = [];
  lines.push(`# E2E 수집 리포트 (${new Date().toISOString()})`);
  lines.push('');
  lines.push(`- 총 ${rows.length}건 중 성공 ${ok.length}건, 오류 ${rows.length - ok.length}건`);
  lines.push(`- 협찬 판정: ${ok.filter((r) => r.verdict.sponsored).length}건`);
  lines.push(`- slop ≥70(접기): ${ok.filter((r) => r.verdict.slopScore >= 70).length}건 / ≥45(배지): ${ok.filter((r) => r.verdict.slopScore >= 45).length}건`);
  lines.push(`- 본문<200자(판정보류): ${ok.filter((r) => r.textLen < 200).length}건`);
  lines.push('');
  for (const kw of keywords) {
    const g = ok.filter((r) => r.keyword === kw);
    if (!g.length) continue;
    lines.push(`## ${kw}`);
    lines.push('');
    lines.push('| # | blog | 컨테이너 | 글자 | 사진 | 협찬 | slop | 신호 | 제목 |');
    lines.push('|---|------|----------|------|------|------|------|------|------|');
    for (const r of g) {
      const sig = r.verdict.signals.filter((s) => s.pts > 0).map((s) => `${s.id}:${s.pts}`).join(' ');
      lines.push(
        `| ${r.rank} | ${r.blogId} | ${r.container || 'body폴백'} | ${r.textLen} | ${r.imageCount} | ${
          r.verdict.sponsored ? '✅ ' + (r.verdict.spMatches[0] || '') : ''
        } | ${r.verdict.slopScore} | ${sig} | ${(r.title || '').slice(0, 40)} |`
      );
    }
    lines.push('');
  }
  fs.writeFileSync(path.join(OUT, 'report.md'), lines.join('\n'));
  console.log(`완료: ${ok.length}/${rows.length}건 → corpus/corpus.json, corpus/report.md`);
})();
