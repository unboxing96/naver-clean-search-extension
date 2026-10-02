/* 사용자 피드백 vs 현재 판정 대조 — 개선 반복의 표준 입력
 * 사용: node e2e/feedback_eval.js            (test/feedback/*.json 전부 로드, 실수집·재판정)
 *       node e2e/feedback_eval.js --snapshot (재수집 없이 피드백에 저장된 당시 판정만 대조)
 * 산출: test/feedback/feedback_eval.md — 불일치 목록(개선 대상)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const NCS = require('../lib/env');
const { fetchPostHtml, fetchRssXml, runPool } = require('../lib/naver');

const FB_DIR = path.join(__dirname, '..', 'feedback');
const snapshotMode = process.argv.includes('--snapshot');

function loadRows() {
  if (!fs.existsSync(FB_DIR)) return [];
  const byKey = new Map();
  for (const f of fs.readdirSync(FB_DIR).filter((n) => n.endsWith('.json'))) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(FB_DIR, f), 'utf8'));
    } catch (e) {
      console.error(`무시(파싱 실패): ${f}`);
      continue;
    }
    const rows = Array.isArray(data) ? data : data.feedback || [];
    for (const r of rows) {
      if (!r || !r.blogId || !r.logNo || !r.label) continue;
      const key = r.blogId + '/' + r.logNo;
      const prev = byKey.get(key);
      if (!prev || (r.at || 0) > (prev.at || 0)) byKey.set(key, r); // 최신 라벨 우선
    }
  }
  return [...byKey.values()];
}

/** 라벨 기대치와 판정 비교. verdict: {sponsored, score} */
function judgeAgainstLabel(row, verdict) {
  const flagged = verdict.sponsored || verdict.score >= 45;
  if (row.label === 'good') return { want: '클린', got: flagged ? '표시됨' : '클린', agree: !flagged };
  if (row.label === 'ad')
    return {
      want: '협찬/광고',
      got: verdict.sponsored ? '협찬' : flagged ? 'slop만' : '무표시',
      agree: flagged, // 제품 관점: 표시됐으면 커버(협찬 여부는 참고)
    };
  return { want: 'AI/저품질', got: flagged ? '표시됨' : '무표시', agree: flagged }; // 'ai', 'hide'(분류 없는 숨기기)
}

(async () => {
  const rows = loadRows();
  if (!rows.length) {
    console.log('피드백 없음 — test/feedback/*.json 이 비어 있습니다');
    process.exit(0);
  }
  console.log(`피드백 ${rows.length}건 로드 (라벨: hide ${rows.filter((r) => r.label === 'hide').length} · ai ${rows.filter((r) => r.label === 'ai').length} · ad ${rows.filter((r) => r.label === 'ad').length} · good ${rows.filter((r) => r.label === 'good').length})`);

  let judged;
  if (snapshotMode) {
    judged = rows.map((r) => ({
      row: r,
      verdict: r.verdict
        ? { sponsored: !!r.verdict.sponsored, score: r.verdict.score || 0, sig: (r.verdict.sig || []).join(' ') }
        : null,
      source: 'snapshot(v' + (r.v || '?') + ')',
    }));
  } else {
    const jobs = rows.map((r) => async () => {
      const { html } = await fetchPostHtml(r.blogId, r.logNo);
      const post = NCS.extractPost(html);
      const rssXml = await fetchRssXml(r.blogId);
      const rssItems = rssXml ? NCS.parseRss(rssXml) : null;
      const rss = rssItems ? NCS.rssStats(rssItems) : null;
      const sp = NCS.detectSponsored({ text: post.text, imgSrcs: post.imgSrcs, linkHrefs: post.linkHrefs });
      const sl = NCS.scoreSlop({
        text: post.text,
        bodyText: post.bodyText,
        imageCount: post.imageCount,
        title: post.title,
        query: r.query || '',
        imgSrcs: post.imgSrcs,
        rss,
      });
      return {
        row: r,
        verdict: {
          sponsored: sp.sponsored,
          score: sl.score,
          sig: sl.signals.filter((s) => s.pts > 0).slice(0, 4).map((s) => s.id + ':' + s.pts).join(' '),
        },
        source: 'live(v' + NCS.VERSION + ')',
      };
    });
    const results = await runPool(jobs, 3, 300);
    judged = results.map((r, i) => (r && !r.error ? r : { row: rows[i], verdict: null, source: 'error:' + (r && r.error) }));
  }

  let agree = 0;
  const misses = [];
  for (const j of judged) {
    if (!j.verdict) {
      misses.push({ ...j, cmp: { want: j.row.label, got: '판정 불가(' + j.source + ')', agree: false } });
      continue;
    }
    const cmp = judgeAgainstLabel(j.row, j.verdict);
    if (cmp.agree) agree += 1;
    else misses.push({ ...j, cmp });
  }
  const pct = ((agree / judged.length) * 100).toFixed(0);
  console.log(`일치 ${agree}/${judged.length} (${pct}%) — 불일치 ${misses.length}건`);

  const md = ['# 피드백 대조 (' + new Date().toISOString() + ', ' + (snapshotMode ? 'snapshot' : 'live v' + NCS.VERSION) + ')', ''];
  md.push(`일치 ${agree}/${judged.length} (${pct}%)`, '', '## 불일치 — 개선 대상', '');
  for (const m of misses) {
    const r = m.row;
    md.push(
      `- [${r.blogId}/${r.logNo}] 라벨 **${r.label}** (기대: ${m.cmp.want} / 현재: ${m.cmp.got})` +
        (m.verdict ? ` — 점수 ${m.verdict.score}${m.verdict.sponsored ? ' 협찬' : ''}` : ''),
      `  제목: ${(r.title || '').slice(0, 70)}`,
      `  검색어: ${r.query || '-'} · 피드백 시점 판정: ${r.verdict ? (r.verdict.score ?? '?') + '점' + (r.verdict.sponsored ? ' 협찬' : '') : '없음'}` +
        (m.verdict && m.verdict.sig ? `\n  현재 신호: ${m.verdict.sig}` : ''),
      ''
    );
  }
  fs.mkdirSync(FB_DIR, { recursive: true });
  fs.writeFileSync(path.join(FB_DIR, 'feedback_eval.md'), md.join('\n'));
  console.log('상세: test/feedback/feedback_eval.md');
})();
