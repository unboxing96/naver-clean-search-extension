/* 제품 동작 기준 평가 — 기본 설정 그대로 "숨김 / 배지 / 표시" 3단 결과를 라벨과 대조한다.
 *
 * eval.js의 '제품' 지표는 배지(≥45)도 잡은 것으로 치지만, 실제 사용자는
 * 숨김(협찬 ∨ 점수≥접기 임계값)과 배지를 전혀 다르게 체감한다. 이 스크립트는
 *   - 클린 글이 숨겨진 건수(최악의 오류: 좋은 글을 못 보게 됨)
 *   - 문제 글이 아무 표시 없이 노출된 건수(최악의 미탐)
 * 를 1급 지표로 보고한다.
 *
 * 사용: node e2e/product_eval.js [--dirs a,b,c] [--high] [--detail] [--collapse 70] [--badge 45]
 *        [--scorer hand|v2] [--campaign on|off]
 *   --scorer  : hand(손 가중치) | v2(학습형 도전자, src/scoring.js의 <v2-model>). 기본은 확장 기본값(judgeModel)
 *   --campaign: 페이지 단위 캠페인 의심 배지(키워드 묶음 = 검색 결과 한 페이지). 기본은 확장 기본값(campaignBadge)
 *   기본 코퍼스 목록은 test/lib/corpora.js(OPEN). 봉인 홀드아웃은 지정해도 거부한다.
 *   --high    : 라벨 신뢰도 high만 집계
 *   --detail  : 오류 사례 목록 출력(숨김된 클린 · 무표시 문제글 · 배지만 된 문제글)
 *   --json F  : 행 단위 결과를 JSON으로 저장(분석용)
 * 파싱 결과는 parse.js 해시 기준으로 test/.cache/에 캐시(판정 로직 반복 속도용).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const NCS = require('../lib/env');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i === -1 ? def : argv[i + 1];
};
const DIRS = (arg('--dirs', '') || '')
  .split(',')
  .filter(Boolean);
const CORPORA = require('../lib/corpora');
const ALL_DIRS = CORPORA.OPEN;
const dirs = CORPORA.assertNotSealed(DIRS.length ? DIRS : ALL_DIRS);
const highOnly = argv.includes('--high');
const detail = argv.includes('--detail');
const S = NCS.DEFAULT_SETTINGS;
const COLLAPSE = Number(arg('--collapse', S.slopCollapseThreshold));
const BADGE = Number(arg('--badge', S.slopBadgeThreshold));
const jsonOut = arg('--json', null);
// 제휴 링크 글 처리(quality | hide) — 기본은 확장 기본값
const AFF_MODE = arg('--aff', S.affiliateMode);
const SCORER = arg('--scorer', S.judgeModel || 'hand');
const CAMPAIGN = arg('--campaign', S.campaignBadge === false ? 'off' : 'on') !== 'off';
if (SCORER === 'v2' && !NCS.V2_MODEL) throw new Error('V2 모델 없음 — node e2e/train_v2.js 먼저 실행');

// ---- 파싱 캐시 (parse.js가 바뀌면 자동 무효화) ----
const SRC_DIR = process.env.NCS_SRC ? path.resolve(process.env.NCS_SRC) : path.join(ROOT, '..', 'src');
const parseSrc = fs.readFileSync(path.join(SRC_DIR, 'parse.js'), 'utf8');
const parseHash = crypto.createHash('sha1').update(parseSrc).digest('hex').slice(0, 10);
const CACHE_DIR = path.join(ROOT, '.cache');
const CACHE_FILE = path.join(CACHE_DIR, `parsed_${parseHash}.json`);
let parseCache = {};
if (fs.existsSync(CACHE_FILE)) {
  try {
    parseCache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch (e) {
    parseCache = {};
  }
}
let cacheDirty = false;

function loadLabels(dir) {
  const labels = new Map();
  for (let b = 0; b < 10; b++) {
    const p = path.join(ROOT, dir, `labels_${b}.json`);
    if (!fs.existsSync(p)) continue;
    for (const l of JSON.parse(fs.readFileSync(p, 'utf8'))) labels.set(l.id, l);
  }
  const ov = path.join(ROOT, dir, 'labels_overrides.json');
  if (fs.existsSync(ov)) {
    for (const o of JSON.parse(fs.readFileSync(ov, 'utf8'))) {
      const base = labels.get(o.id) || { id: o.id, slop: false, confidence: 'high', evidence: [] };
      labels.set(o.id, { ...base, ...o, notes: [base.notes, o.notes].filter(Boolean).join(' | ') });
    }
  }
  return labels;
}

function parsed(dir, id) {
  const k = dir + '/' + id;
  if (parseCache[k]) return parseCache[k];
  const html = zlib
    .gunzipSync(fs.readFileSync(path.join(ROOT, dir, 'html', id + '.html.gz')))
    .toString();
  const p = NCS.extractPost(html);
  parseCache[k] = p;
  cacheDirty = true;
  return p;
}

function judge(row, post) {
  const sp = NCS.detectSponsored({ text: post.spText || post.text, imgSrcs: post.imgSrcs, linkHrefs: post.linkHrefs, blog: post.blog });
  const sl = NCS.scoreSlop({
    text: process.env.NCS_EXP_BODY ? post.bodyText || post.text : post.text,
    bodyText: post.bodyText,
    imageCount: post.imageCount,
    title: post.title,
    query: row.keyword,
    imgSrcs: post.imgSrcs,
    linkHrefs: post.linkHrefs,
    rss: row.rss,
  });
  const m = NCS.V2_MODEL;
  const v2 = m ? { score: NCS.scoreV2(NCS.v2Features(post, row.rss, sp, sl), m), mv: m.version } : null;
  const bi = NCS.blogIdentity(post.blog);
  return { sp, sl, v2, ct: NCS.campaignTargets(post.linkHrefs), bi: bi.entity || bi.phone ? bi : null };
}
const decideOpts = { collapse: COLLAPSE, badge: BADGE, affiliateMode: AFF_MODE, judgeModel: SCORER, campaignBadge: CAMPAIGN };

// aff: 판매 수수료 링크만 있고(제품 제공 아님) 내용은 저품질이 아닌 글 — v9부터 '숨기지 않음'이 정답
//      (affiliateMode=hide로 평가하면 예전처럼 협찬과 같이 취급)
const CLASSES = ['clean', 'aff', 'sp', 'slop', 'sp+slop'];
const OUTS = ['hidden', 'badged', 'shown'];
const cls = (l) =>
  l.sponsored && l.slop
    ? 'sp+slop'
    : l.sponsored && l.sponsored_type === 'affiliate' && AFF_MODE !== 'hide'
    ? 'aff'
    : l.sponsored
    ? 'sp'
    : l.slop
    ? 'slop'
    : 'clean';

const rows = [];
for (const dir of dirs) {
  const labels = loadLabels(dir);
  const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'corpus.json'), 'utf8')).filter(
    (r) => !r.error
  );
  for (const r of corpus) {
    const l = labels.get(r.id);
    if (!l) continue;
    if (highOnly && l.confidence !== 'high') continue;
    const post = parsed(dir, r.id);
    const j = judge(r, post);
    rows.push({ dir, id: r.id, blogId: r.blogId, keyword: r.keyword, title: post.title, label: l, cls: cls(l), ...j });
  }
}
// 페이지 단위 캠페인 표시: 키워드 묶음(코퍼스×검색어) = 검색 결과 한 페이지
const pages = new Map();
for (const r of rows) {
  const k = r.dir + '|' + r.keyword;
  if (!pages.has(k)) pages.set(k, []);
  pages.get(k).push(r);
}
for (const g of pages.values()) {
  const marks = NCS.campaignMarks(g.map((r) => ({ key: r.id, blogId: r.blogId, ct: r.ct })));
  for (const r of g) {
    r.mark = marks[r.id] || null;
    const d = NCS.decideVerdict({ sp: r.sp, sl: r.sl, v2: r.v2, bi: r.bi }, decideOpts, r.mark);
    r.outcome = d.state;
    r.kind = d.kind;
    r.score = d.score;
  }
}
if (cacheDirty) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  // 옛 해시 캐시는 정리
  // 캐시는 parse.js 버전별로 최대 2개만 유지(전후 비교용)
  const olds = fs.readdirSync(CACHE_DIR).filter((f) => f.startsWith('parsed_') && f !== path.basename(CACHE_FILE))
    .map((f) => ({ f, t: fs.statSync(path.join(CACHE_DIR, f)).mtimeMs })).sort((a, b) => b.t - a.t);
  olds.slice(1).forEach((o) => fs.unlinkSync(path.join(CACHE_DIR, o.f)));
  fs.writeFileSync(CACHE_FILE, JSON.stringify(parseCache));
}

function matrix(rs) {
  const m = {};
  for (const c of CLASSES) m[c] = { hidden: 0, badged: 0, shown: 0, n: 0 };
  for (const r of rs) {
    m[r.cls][r.outcome] += 1;
    m[r.cls].n += 1;
  }
  return m;
}
function summary(rs) {
  const m = matrix(rs);
  // '숨기면 안 되는 글' = 클린 + 괜찮은 제휴 글(aff)
  const clean = { hidden: 0, badged: 0, shown: 0, n: 0 };
  for (const c of ['clean', 'aff']) for (const k of ['hidden', 'badged', 'shown', 'n']) clean[k] += m[c][k];
  const prob = { hidden: 0, badged: 0, shown: 0, n: 0 };
  for (const c of ['sp', 'slop', 'sp+slop']) for (const k of ['hidden', 'badged', 'shown', 'n']) prob[k] += m[c][k];
  // 정확도(숨김 기준): 클린은 숨기지 않고, 문제글은 숨길 때 정답
  const hideAcc = (clean.n - clean.hidden + prob.hidden) / (clean.n + prob.n);
  // 정확도(표시 기준): 클린은 아무 표시 없고, 문제글은 숨김 또는 배지
  // aff는 '제휴 링크' 표시가 정답이므로 배지도 정답으로 친다
  const markAcc = (m.clean.shown + m.aff.shown + m.aff.badged + prob.hidden + prob.badged) / (clean.n + prob.n);
  return { m, clean, prob, hideAcc, markAcc };
}
const pct = (a, b) => (b ? ((a / b) * 100).toFixed(1) + '%' : '-');

function printSummary(title, rs) {
  const s = summary(rs);
  console.log(`\n## ${title} — ${rs.length}건`);
  console.log('라벨＼결과      숨김   배지   표시    합');
  for (const c of CLASSES) {
    const x = s.m[c];
    console.log(
      `${c.padEnd(12)} ${String(x.hidden).padStart(5)} ${String(x.badged).padStart(6)} ${String(x.shown).padStart(6)} ${String(x.n).padStart(6)}`
    );
  }
  console.log(
    `괜찮은 제휴 글 숨김 ${s.m.aff.hidden}/${s.m.aff.n}\n` +
    `클린(+괜찮은 제휴) 숨김(오탐) ${s.clean.hidden}/${s.clean.n} (${pct(s.clean.hidden, s.clean.n)}) · 클린 배지 ${s.clean.badged}` +
      ` · 문제글 숨김 ${s.prob.hidden}/${s.prob.n} (${pct(s.prob.hidden, s.prob.n)})` +
      ` · 문제글 무표시(미탐) ${s.prob.shown} (${pct(s.prob.shown, s.prob.n)})`
  );
  console.log(`숨김 정확도 ${pct(s.hideAcc * 1000, 1000)} · 표시 정확도 ${pct(s.markAcc * 1000, 1000)}`);
  return s;
}

const M2 = NCS.V2_MODEL;
console.log(
  `# 제품 동작 평가 (점수기 ${SCORER}${SCORER === 'v2' ? ` 숨김 ${M2.thresholds.hide}/제휴 ${M2.thresholds.aff}/배지 ${M2.thresholds.badge}` : ` 접기 ${COLLAPSE} / 배지 ${BADGE}`}` +
    ` · 캠페인 배지 ${CAMPAIGN ? 'on' : 'off'}${highOnly ? ' / 신뢰도 high만' : ''})`
);
const total = printSummary('전체', rows);
if (!argv.includes('--brief')) {
  for (const d of dirs) {
    const rs = rows.filter((r) => r.dir === d);
    const s = summary(rs);
    console.log(
      `  ${d.padEnd(14)} n=${String(rs.length).padStart(3)}  클린숨김 ${s.clean.hidden}/${s.clean.n}  클린배지 ${s.clean.badged}  문제숨김 ${pct(s.prob.hidden, s.prob.n).padStart(6)}  미탐 ${s.prob.shown}  숨김정확도 ${pct(s.hideAcc * 1000, 1000)}`
    );
  }
}

if (detail) {
  const fmt = (r) =>
    `  - [${r.dir}/${r.id}] ${r.sl.score}점${r.v2 ? '(v2 ' + r.v2.score + ')' : ''}${r.mark ? ' 캠페인(' + r.mark.targets[0] + ')' : ''}${r.sp.sponsored ? ' 협찬(' + (r.sp.matches[0] || '') + ')' : ''} | ${r.cls}(${r.label.confidence}) | ${(r.title || '').slice(0, 50)}\n` +
    `    신호: ${r.sl.signals.filter((s) => s.pts !== 0 || s.id === 'experience_damp').map((s) => s.id + ':' + s.pts + (s.detail ? '(' + s.detail + ')' : '')).join(' ')}\n` +
    (r.label.notes ? `    노트: ${String(r.label.notes).slice(0, 160)}\n` : '');
  const sect = (name, list) => {
    console.log(`\n### ${name} (${list.length})`);
    list.forEach((r) => process.stdout.write(fmt(r)));
  };
  sect('클린인데 숨김', rows.filter((r) => r.cls === 'clean' && r.outcome === 'hidden'));
  sect('괜찮은 제휴 글인데 숨김', rows.filter((r) => r.cls === 'aff' && r.outcome === 'hidden'));
  sect('클린인데 배지', rows.filter((r) => r.cls === 'clean' && r.outcome === 'badged'));
  sect('문제글인데 무표시', rows.filter((r) => r.cls !== 'clean' && r.cls !== 'aff' && r.outcome === 'shown'));
  if (argv.includes('--badged'))
    sect(
      '문제글인데 배지만',
      rows.filter((r) => r.cls !== 'clean' && r.cls !== 'aff' && r.outcome === 'badged').sort((a, b) => b.sl.score - a.sl.score)
    );
}

if (jsonOut) {
  fs.writeFileSync(
    jsonOut,
    JSON.stringify(
      rows.map((r) => ({
        dir: r.dir,
        id: r.id,
        keyword: r.keyword,
        title: r.title,
        cls: r.cls,
        conf: r.label.confidence,
        outcome: r.outcome,
        score: r.sl.score,
        v2: r.v2 ? r.v2.score : null,
        campaign: r.mark,
        kind: r.kind,
        sponsored: r.sp.sponsored,
        spMatches: r.sp.matches,
        spKind: r.sp.kind,
        quality: r.label.quality_review,
        signals: r.sl.signals,
      })),
      null,
      1
    )
  );
}

module.exports = { total };
