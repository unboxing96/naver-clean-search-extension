/* 라벨(그라운드트루스) vs 확장 판정 대조 → 혼동행렬/미탐/오탐 목록
 * 사용: node e2e/eval.js [--verdicts corpus/corpus.json]
 *   corpus.json의 verdict를 기본 사용. --rejudge 로 현재 src 코드로 재판정 가능.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const dirArg = process.argv.indexOf('--dir');
const OUT =
  dirArg !== -1 ? path.resolve(process.argv[dirArg + 1]) : path.join(__dirname, '..', 'corpus');
const rejudge = process.argv.includes('--rejudge');

const rows = JSON.parse(fs.readFileSync(path.join(OUT, 'corpus.json'), 'utf8')).filter(
  (r) => !r.error
);

// 라벨 병합
const labels = new Map();
for (let b = 0; b < 8; b++) {
  const p = path.join(OUT, `labels_${b}.json`);
  if (!fs.existsSync(p)) continue;
  for (const l of JSON.parse(fs.readFileSync(p, 'utf8'))) labels.set(l.id, l);
}
// GT 보정(배너 확정 협찬 등 — 텍스트만 보는 라벨러의 사각지대)
const ovPath = path.join(OUT, 'labels_overrides.json');
if (fs.existsSync(ovPath)) {
  for (const ov of JSON.parse(fs.readFileSync(ovPath, 'utf8'))) {
    const base = labels.get(ov.id) || { id: ov.id, slop: false, confidence: 'high', evidence: [] };
    labels.set(ov.id, { ...base, ...ov, notes: [base.notes, ov.notes].filter(Boolean).join(' | ') });
  }
}

let judged;
if (rejudge) {
  // 저장된 원본 HTML에서 파서부터 다시 태워 현재 src 코드 기준으로 재판정
  const zlib = require('zlib');
  const NCS = require('../lib/env');
  judged = rows.map((r) => {
    const html = zlib
      .gunzipSync(fs.readFileSync(path.join(OUT, 'html', r.id + '.html.gz')))
      .toString();
    const post = NCS.extractPost(html);
    const sp = NCS.detectSponsored({
      text: post.text,
      imgSrcs: post.imgSrcs,
      linkHrefs: post.linkHrefs,
    });
    const sl = NCS.scoreSlop({
      text: post.text,
      bodyText: post.bodyText,
      imageCount: post.imageCount,
      title: post.title,
      query: r.keyword,
      imgSrcs: post.imgSrcs,
      rss: r.rss,
    });
    return {
      ...r,
      verdict: {
        sponsored: sp.sponsored,
        spMatches: sp.matches,
        slopScore: sl.score,
        signals: sl.signals,
      },
    };
  });
} else {
  judged = rows;
}

const joined = judged
  .filter((r) => labels.has(r.id))
  .map((r) => ({ ...r, label: labels.get(r.id) }));

console.log(`대조 표본: ${joined.length}건 (라벨 없음 ${judged.length - joined.length}건)\n`);

function pr(name, tp, fp, fn, tn) {
  const p = tp + fp ? ((tp / (tp + fp)) * 100).toFixed(0) : '-';
  const rc = tp + fn ? ((tp / (tp + fn)) * 100).toFixed(0) : '-';
  console.log(
    `${name}: TP=${tp} FP=${fp} FN=${fn} TN=${tn}  정밀도=${p}% 재현율=${rc}%`
  );
}

// ---- 1) 협찬 축 ----
let stp = 0, sfp = 0, sfn = 0, stn = 0;
const sponsorFN = [], sponsorFP = [];
for (const r of joined) {
  const pred = r.verdict.sponsored;
  const truth = !!r.label.sponsored;
  if (pred && truth) stp++;
  else if (pred && !truth) { sfp++; sponsorFP.push(r); }
  else if (!pred && truth) { sfn++; sponsorFN.push(r); }
  else stn++;
}
pr('협찬 감지          ', stp, sfp, sfn, stn);

// ---- 2) slop 축: 배지 이상(≥45) / 접기(≥70) ----
for (const [name, th] of [['slop 배지이상(≥45) ', 45], ['slop 접기(≥70)     ', 70]]) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const r of joined) {
    const pred = r.verdict.slopScore >= th;
    const truth = !!r.label.slop;
    if (pred && truth) tp++;
    else if (pred && !truth) fp++;
    else if (!pred && truth) fn++;
    else tn++;
  }
  pr(name, tp, fp, fn, tn);
}

// ---- 3) 제품 관점: "표시됨"(협찬∨점수≥45) vs "문제글"(협찬∨슬롭) ----
let mtp = 0, mfp = 0, mfn = 0, mtn = 0;
const markFN = [], markFP = [];
for (const r of joined) {
  const pred = r.verdict.sponsored || r.verdict.slopScore >= 45;
  const truth = !!r.label.sponsored || !!r.label.slop;
  if (pred && truth) mtp++;
  else if (pred && !truth) { mfp++; markFP.push(r); }
  else if (!pred && truth) { mfn++; markFN.push(r); }
  else mtn++;
}
pr('제품(표시 vs 문제글)', mtp, mfp, mfn, mtn);

// ---- 상세 목록 ----
const fmt = (r) =>
  `- [${r.id}] ${r.keyword} | 점수 ${r.verdict.slopScore}${r.verdict.sponsored ? ' 협찬감지' : ''} | 라벨: ${
    r.label.sponsored ? '협찬(' + r.label.sponsored_type + ')' : ''
  }${r.label.slop ? ' 슬롭' : ''}${!r.label.sponsored && !r.label.slop ? '클린' : ''} (${r.label.confidence})\n` +
  `  제목: ${(r.title || '').slice(0, 60)}\n` +
  `  신호: ${r.verdict.signals.filter((s) => s.pts > 0).map((s) => s.id + ':' + s.pts).join(' ') || '없음'}\n` +
  `  근거: ${(r.label.evidence || []).join(' / ')}${r.label.notes ? '\n  노트: ' + r.label.notes : ''}`;

const md = [];
md.push('# 평가 상세 (' + new Date().toISOString() + ')', '');
md.push('## 미탐 — 문제글인데 아무 표시 없음 (' + markFN.length + '건)', '');
markFN.sort((a, b) => b.verdict.slopScore - a.verdict.slopScore).forEach((r) => md.push(fmt(r), ''));
md.push('## 오탐 — 클린인데 표시됨 (' + markFP.length + '건)', '');
markFP.forEach((r) => md.push(fmt(r), ''));
md.push('## 협찬 축 미탐 (' + sponsorFN.length + '건)', '');
sponsorFN.forEach((r) => md.push(fmt(r), ''));
md.push('## 협찬 축 오탐 (' + sponsorFP.length + '건)', '');
sponsorFP.forEach((r) => md.push(fmt(r), ''));
fs.writeFileSync(path.join(OUT, 'eval.md'), md.join('\n'));
console.log('\n상세: corpus/eval.md');
