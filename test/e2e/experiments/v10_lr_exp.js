/* v10 실험 2 — 학습형 점수기(로지스틱 회귀) vs 손 가중치: 코퍼스 단위 교차검증(LOCO).
 *
 * 협찬 판정(detectSponsored)은 그대로 두고 'AI·저품질 점수'만 바꿔 끼운다.
 *   provided → 숨김 / affiliate → s ≥ t_aff 숨김, 아니면 '제휴 링크' 배지 / 그 외 s ≥ t_hide 숨김, s ≥ t_badge 배지
 * 손 가중치 기준선: s = scoreSlop 점수, t_hide 70 · t_aff 45 · t_badge 45 (현행).
 *
 * 공정 비교를 위해 모든 학습형 변형은
 *   - 바깥 루프: 8개 코퍼스 중 1개를 시험용으로 뺌
 *   - 안쪽 루프: 남은 7개로 다시 LOCO → λ(L2) 선택 + 안쪽 OOF 예측으로 임계값 선택
 *     (임계값 제약: 학습 7개에서 '숨기면 안 되는 글' 숨김 수 ≤ 같은 7개에서 손 가중치 기준선의 숨김 수)
 *   - 시험 코퍼스는 학습·λ·임계값 어디에도 쓰지 않는다.
 * 추가로 '맞춘 오탐' 비교: 시험 코퍼스마다 좋은 글 숨김 수를 기준선과 같게 맞춘 오라클 임계값에서 문제글 숨김 수(순위 품질만 비교).
 *
 * 주의: 손 가중치 자체는 이 8개 코퍼스(대부분)를 보고 조정됐으므로 기준선은 '표본 내' 성능이다 — 기준선에 유리한 비교.
 * 속도 때문에 n-gram 변형(V3)은 λ를 중간값 하나로 고정(안쪽 OOF는 임계값 선택에만 사용).
 * 사용: cd test && node e2e/experiments/v10_lr_exp.js [--variants V1,V2,V3] [--quick]
 */
'use strict';
const { NCS, DIRS, OLD8, NEW2, load, metrics } = require('./v10_lib');
const rows = load();
const argv = process.argv.slice(2);
const QUICK = argv.includes('--quick');
const varArg = argv.indexOf('--variants');
const WANT = varArg >= 0 ? argv[varArg + 1].split(',') : ['V0', 'V1', 'V2', 'V3'];

// ---------------- 특징 ----------------
const SIG_IDS = Object.keys(NCS.SIGNAL_LABELS).filter((s) => !['too_short', 'experience_damp', 'farm_topics'].includes(s));
const cnt = (s, re) => (s.match(re) || []).length;
function dense(r) {
  const t = r.post.text || '', b = r.post.bodyText || t, title = r.post.title || '';
  const k = Math.max(t.length, 200) / 1000;
  const sig = {};
  for (const s of r.sl.signals) sig[s.id] = (sig[s.id] || 0) + s.pts;
  const f = {};
  for (const id of SIG_IDS) f['sig_' + id] = (sig[id] || 0) / 30;
  f.damp = r.sl.signals.some((s) => s.id === 'experience_damp') ? 1 : 0;
  f.too_short = t.length < 200 ? 1 : 0;
  f.loglen = Math.log(Math.max(t.length, 50));
  f.img_per_k = Math.log1p((r.post.imageCount || 0) / k);
  f.has_rss = r.rss ? 1 : 0;
  f.ppd = r.rss ? Math.log1p(r.rss.postsPerDay) : 0;
  f.exp_strong = (NCS.EXPERIENCE_STRONG.filter((m) => t.includes(m)).length);
  f.exp_weak = NCS.EXPERIENCE_WEAK.filter((m) => t.includes(m)).length;
  const formal = cnt(t, /니다(?=[\s.,!?)])/g), casual = cnt(t, /[요죠](?=[\s.,!?~)])/g);
  f.formal_k = Math.log1p(formal / k);
  f.casual_k = Math.log1p(casual / k);
  f.formal_ratio = formal / (formal + casual + 1);
  f.plain_k = Math.log1p(Math.max(0, cnt(t, /[가-힣]다(?=[\s.,!?)])/g) - formal) / k);
  f.emoji_k = Math.log1p(cnt(t, /\p{Extended_Pictographic}/gu) / k);
  f.hashtag = Math.log1p(cnt(t, /#[^\s#]+/g));
  f.numbered = Math.log1p(cnt(t, /\d{1,2}\.\s?[가-힣]/g));
  f.price = Math.log1p(cnt(t, /\d{1,3}(,\d{3})+원|\d+(만|천)\s?원/g));
  f.question_k = Math.log1p(cnt(t, /\?/g) / k);
  f.title_len = Math.log1p(title.length);
  f.title_listicle = NCS.SLOP_LISTICLE_TITLE_RE.test(title) ? 1 : 0;
  f.title_kw_seps = Math.log1p(cnt(title, /[|,/]/g));
  for (const [i, s] of (NCS.STYLE_AI || []).entries()) f['ai' + i] = Math.log1p(cnt(b, new RegExp(s.re.source, 'g')) / (Math.max(b.length, 1) / 1000 + 0.5));
  for (const [i, s] of (NCS.STYLE_HUMAN || []).entries()) f['hu' + i] = cnt(b, new RegExp(s.re.source, 'g')) >= (s.min || 1) ? 1 : 0;
  const links = r.post.linkHrefs || [];
  f.links = Math.log1p(links.length);
  f.ext_links = Math.log1p(links.filter((h) => !/naver\.com/.test(h)).length);
  f.short_links = Math.log1p(links.filter((h) => NCS.SHORTLINK_RE.some((re) => re.test(h))).length);
  f.sp_aff = r.sp.kind === 'affiliate' ? 1 : 0;
  f.sp_weak = !r.sp.sponsored && r.sp.strength === 1 ? 1 : 0;
  f.sentences_k = Math.log1p(cnt(t, /[.!?](\s|$)/g) / k);
  f.avg_sent = Math.log1p(t.length / (cnt(t, /[.!?](\s|$)/g) + 1));
  f.hand = r.sl.score / 100;
  return f;
}
// 해시 문자 n-gram(2·3-gram, 본문 공백 제거) — 2^12 버킷, log tf, L2 정규화. 희소 표현.
const NB = 1 << 12;
function fnv(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function ngrams(r) {
  const s = (r.post.bodyText || r.post.text || '').replace(/\s+/g, ' ');
  const m = new Map();
  for (const n of [2, 3]) for (let i = 0; i + n <= s.length; i++) { const g = s.slice(i, i + n); if (/^ +$/.test(g)) continue; const h = fnv(n + g) % NB; m.set(h, (m.get(h) || 0) + 1); }
  let norm = 0; const out = [];
  for (const [h, c] of m) { const v = Math.log1p(c); out.push([h, v]); norm += v * v; }
  norm = Math.sqrt(norm) || 1;
  return out.map(([h, v]) => [h, v / norm]);
}

for (const r of rows) { r.fd = dense(r); r.ng = ngrams(r); r.y = r.label.slop ? 1 : 0; }
const DKEYS = Object.keys(rows[0].fd);
const VAR = {
  V1: { name: 'LR(현행 신호 점수만)', keys: DKEYS.filter((k) => k.startsWith('sig_') || k === 'damp' || k === 'too_short'), ng: false, lams: [0.003, 0.03, 0.3] },
  V2: { name: 'LR(신호+값싼 텍스트 통계)', keys: DKEYS.filter((k) => k !== 'hand'), ng: false, lams: [0.01, 0.1, 1] },
  V3: { name: 'LR(신호+통계+해시 문자 n-gram)', keys: DKEYS.filter((k) => k !== 'hand'), ng: true, lams: [0.03, 0.3, 3] },
  V4: { name: 'LR(손 점수+통계, 하이브리드)', keys: DKEYS, ng: false, lams: [0.01, 0.1, 1] },
};

// ---------------- 로지스틱 회귀(전체 배치, Adam, L2) ----------------
function fit(train, keys, useNg, lam) {
  const d = keys.length;
  const mu = new Float64Array(d), sd = new Float64Array(d);
  for (let j = 0; j < d; j++) { let s = 0, s2 = 0; for (const r of train) { const v = r.fd[keys[j]]; s += v; s2 += v * v; } mu[j] = s / train.length; sd[j] = Math.sqrt(Math.max(s2 / train.length - mu[j] * mu[j], 1e-9)); }
  const X = train.map((r) => Float64Array.from(keys, (k, j) => (r.fd[k] - mu[j]) / sd[j]));
  const D = d + (useNg ? NB : 0);
  const w = new Float64Array(D); let b = 0;
  const m = new Float64Array(D), v = new Float64Array(D); let mb = 0, vb = 0;
  const n = train.length, lr = 0.05, b1 = 0.9, b2 = 0.999, iters = QUICK ? 300 : 800;
  // 양성/음성 균형 가중(문제글 비율이 70%라 결정 경계가 쏠리는 것 방지)
  const pos = train.filter((r) => r.y).length, wp = n / (2 * pos), wn = n / (2 * (n - pos));
  const g = new Float64Array(D);
  for (let it = 1; it <= iters; it++) {
    g.fill(0); let gb = 0;
    for (let i = 0; i < n; i++) {
      const r = train[i], x = X[i];
      let z = b; for (let j = 0; j < d; j++) z += w[j] * x[j];
      if (useNg) for (const [h, val] of r.ng) z += w[d + h] * val * 10; // n-gram 스케일 보정
      const p = 1 / (1 + Math.exp(-z));
      const e = (p - r.y) * (r.y ? wp : wn) / n;
      for (let j = 0; j < d; j++) g[j] += e * x[j];
      if (useNg) for (const [h, val] of r.ng) g[d + h] += e * val * 10;
      gb += e;
    }
    for (let j = 0; j < D; j++) {
      const gj = g[j] + lam * w[j] / n * (n / 100); // λ를 표본 100건 기준으로 정규화
      m[j] = b1 * m[j] + (1 - b1) * gj; v[j] = b2 * v[j] + (1 - b2) * gj * gj;
      w[j] -= lr * (m[j] / (1 - b1 ** it)) / (Math.sqrt(v[j] / (1 - b2 ** it)) + 1e-8);
    }
    mb = b1 * mb + (1 - b1) * gb; vb = b2 * vb + (1 - b2) * gb * gb;
    b -= lr * (mb / (1 - b1 ** it)) / (Math.sqrt(vb / (1 - b2 ** it)) + 1e-8);
  }
  return (r) => {
    let z = b; for (let j = 0; j < d; j++) z += w[j] * (r.fd[keys[j]] - mu[j]) / sd[j];
    if (useNg) for (const [h, val] of r.ng) z += w[d + h] * val * 10;
    return 100 / (1 + Math.exp(-z));
  };
}
const logloss = (rs, pred) => rs.reduce((s, r) => { const p = Math.min(Math.max(pred(r) / 100, 1e-6), 1 - 1e-6); return s - (r.y ? Math.log(p) : Math.log(1 - p)); }, 0) / rs.length;

// ---------------- 판정·임계값 ----------------
function decideState(r, s, T) {
  if (r.sp.sponsored && r.sp.kind !== 'affiliate') return 'hidden';
  if (r.sp.kind === 'affiliate') return s >= T.aff ? 'hidden' : 'badged';
  if (s >= T.hide) return 'hidden';
  if (s >= T.badge) return 'badged';
  return 'shown';
}
const M = (rs, sc, T) => metrics(rs, (r) => decideState(r, sc.get(r), T) === 'hidden', (r) => decideState(r, sc.get(r), T) === 'badged');
const HAND_T = { hide: 70, aff: 45, badge: 45 };
const handSc = new Map(rows.map((r) => [r, r.sl.score]));
// 학습셋 OOF 점수에서 임계값 선택: 좋은 글 숨김 ≤ 기준선 → 문제글 숨김 최대. 배지는 클린 배지 ≤ 기준선에서 미탐 최소.
function chooseT(rs, sc) {
  const base = M(rs, handSc, HAND_T);
  const baseCleanBadge = rs.filter((r) => r.cls === 'clean' && decideState(r, r.sl.score, HAND_T) === 'badged').length;
  const vals = [...new Set(rs.map((r) => Math.round(sc.get(r) * 2) / 2))].sort((a, b) => a - b);
  const cand = vals.filter((_, i) => i % Math.max(1, Math.floor(vals.length / 120)) === 0).concat([101]);
  let best = null;
  for (const hide of cand) for (const aff of cand) {
    const m = M(rs, sc, { hide, aff, badge: 101 });
    if (m.gh > base.gh) continue;
    if (!best || m.ph > best.m.ph || (m.ph === best.m.ph && m.gh < best.m.gh)) best = { hide, aff, m };
  }
  let bestB = 101, bestMiss = Infinity;
  for (const badge of cand) {
    if (badge > best.hide) continue;
    const T = { hide: best.hide, aff: best.aff, badge };
    const cb = rs.filter((r) => r.cls === 'clean' && decideState(r, sc.get(r), T) === 'badged').length;
    if (cb > baseCleanBadge) continue;
    const m = M(rs, sc, T);
    if (m.miss < bestMiss) { bestMiss = m.miss; bestB = badge; }
  }
  return { hide: best.hide, aff: best.aff, badge: bestB };
}
// 오라클 맞춤: 시험셋에서 좋은 글 숨김 수를 기준선과 같게(이하로) 맞췄을 때 문제글 숨김 최대
function matched(rs, sc) {
  const base = M(rs, handSc, HAND_T);
  const vals = [...new Set(rs.map((r) => Math.round(sc.get(r))))].sort((a, b) => a - b).concat([101]);
  let best = null;
  for (const hide of vals) for (const aff of vals) {
    const m = M(rs, sc, { hide, aff, badge: 101 });
    if (m.gh > base.gh || m.ch > base.ch) continue;
    if (!best || m.ph > best.ph) best = m;
  }
  return best;
}

// AUC(순위 품질): 협찬 미판정 글(점수가 숨김을 좌우하는 영역)에서 slop 라벨 기준
function auc(rs, sc) {
  const P = rs.filter((r) => r.y), N = rs.filter((r) => !r.y);
  if (!P.length || !N.length) return NaN;
  let s = 0;
  for (const p of P) for (const n of N) s += sc.get(p) > sc.get(n) ? 1 : sc.get(p) === sc.get(n) ? 0.5 : 0;
  return s / (P.length * N.length);
}
const aucRows = (rs) => rs.filter((r) => !r.sp.sponsored);
// ---------------- LOCO ----------------
function oofScores(trainRows, V, lam) {
  // 안쪽 LOCO: 학습셋 각 코퍼스를 빼고 학습해 그 코퍼스 점수 → OOF
  const sc = new Map();
  for (const d of [...new Set(trainRows.map((r) => r.dir))]) {
    const tr = trainRows.filter((r) => r.dir !== d), te = trainRows.filter((r) => r.dir === d);
    const pred = fit(tr, V.keys, V.ng, lam);
    for (const r of te) sc.set(r, pred(r));
  }
  return sc;
}
const out = { folds: {}, variants: {} };
const pf = (m) => `좋은숨김 ${String(m.gh).padStart(2)}/${m.g}(클린 ${m.ch}) 문제숨김 ${String(m.ph).padStart(3)}/${m.p} 미탐 ${String(m.miss).padStart(2)} 정확도 ${(m.hideAcc * 100).toFixed(1)}%`;
console.log('# v10 LOCO — 학습형 점수기 vs 손 가중치');
// V0: 손 점수 + 학습셋에서 임계값 재선택(가중치 효과와 임계값 효과 분리용)
const agg = {};
const add = (k, m) => { const a = (agg[k] = agg[k] || { g: 0, gh: 0, c: 0, ch: 0, p: 0, ph: 0, miss: 0 }); for (const f of Object.keys(a)) a[f] += m[f]; };
const FOLDS = DIRS.map((d) => ({ test: d, te: [d] })).concat([{ test: 'OLD8→fresh6+7', te: NEW2 }]);
for (const { test, te: teDirs } of FOLDS) {
  const te = rows.filter((r) => teDirs.includes(r.dir)), tr = rows.filter((r) => !teDirs.includes(r.dir));
  const isSplit = teDirs.length > 1;
  const base = M(te, handSc, HAND_T);
  console.log(`\n## 시험=${test} (n=${te.length})`);
  console.log(`  기준선(손 70/45/45)          ${pf(base)}`);
  if (!isSplit) add('base', base);
  if (WANT.includes('V0')) {
    const T = chooseT(tr, handSc);
    const m = M(te, handSc, T);
    console.log(`  V0 손 점수+임계값 재선택       ${pf(m)}  T=${T.hide}/${T.aff}/${T.badge}`);
    if (!isSplit) add('V0', m);
  }
  for (const vk of WANT.filter((v) => v !== 'V0')) {
    const V = VAR[vk];
    // λ 선택: 안쪽 OOF 로그손실 최소
    let bestLam = V.lams[0], bestLL = Infinity, bestOOF = null;
    for (const lam of QUICK || V.ng ? [V.lams[1]] : V.lams) {
      const sc = oofScores(tr, V, lam);
      const ll = logloss(tr, (r) => sc.get(r));
      if (ll < bestLL) { bestLL = ll; bestLam = lam; bestOOF = sc; }
    }
    const T = chooseT(tr, bestOOF);
    const pred = fit(tr, V.keys, V.ng, bestLam);
    const sc = new Map(te.map((r) => [r, pred(r)]));
    const m = M(te, sc, T);
    const mm = matched(te, sc);
    const mb = matched(te, handSc);
    console.log(`  ${vk} ${V.name.padEnd(24)} ${pf(m)}  λ=${bestLam} T=${T.hide.toFixed(0)}/${T.aff.toFixed(0)}/${T.badge.toFixed(0)}`);
    const a1 = auc(aucRows(te), sc), a0 = auc(aucRows(te), handSc);
    console.log(`     └ 맞춘 오탐(좋은숨김 ≤ ${base.gh}, 클린숨김 ≤ ${base.ch}): ${vk} 문제숨김 ${mm.ph} vs 손 점수 ${mb.ph} · AUC(비협찬 ${aucRows(te).length}건) ${a1.toFixed(3)} vs 손 ${a0.toFixed(3)}`);
    (out.folds[vk] = out.folds[vk] || []).push({ test, ph: m.ph, gh: m.gh, ch: m.ch, miss: m.miss, base_ph: base.ph, base_gh: base.gh, base_ch: base.ch, mph: mm.ph, mbph: mb.ph, auc: a1, auc0: a0 });
    if (!isSplit) { add(vk, m); add(vk + '_matched', mm); add('hand_matched', mb); }
    if (!isSplit) for (const r of te) (out.variants[vk] = out.variants[vk] || {})[r.dir + '/' + r.id] = sc.get(r);
  }
}
console.log('\n## 합계(10개 LOCO 시험 코퍼스 합, OLD8→fresh6+7 분할은 제외)');
for (const [k, a] of Object.entries(agg)) {
  if (k === 'hand_matched') continue;
  console.log(`  ${k.padEnd(12)} 좋은숨김 ${a.gh}/${a.g}(클린 ${a.ch}) 문제숨김 ${a.ph}/${a.p} 미탐 ${a.miss} 정확도 ${(((a.g - a.gh + a.ph) / (a.g + a.p)) * 100).toFixed(1)}%`);
}
const nv = WANT.filter((v) => v !== 'V0').length;
if (nv && agg.hand_matched) console.log(`  (맞춘 오탐 비교용 손 점수 문제숨김 합: ${agg.hand_matched.ph / nv})`);
require('fs').writeFileSync(require('path').join(__dirname, '..', '..', '.cache', 'v10_lr_scores.json'), JSON.stringify(out));
