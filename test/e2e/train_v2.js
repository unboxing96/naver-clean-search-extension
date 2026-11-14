/* V2 학습형 점수기 학습 — 공개 라벨 코퍼스 전체로 로지스틱 회귀를 맞추고
 * src/scoring.js의 <v2-model> 블록에 가중치를 써 넣는다(의존성·네트워크 없음).
 *
 * 특징은 런타임과 같은 함수(NCS.v2Features)로 뽑는다 — 학습/서빙 불일치 방지.
 * 절차
 *  1. λ(L2) 선택: 코퍼스 단위 LOCO 로그손실 최소
 *  2. 임계값 선택(보수적): 같은 LOCO의 '바깥 예측(OOF)' 점수로
 *       - 모든 코퍼스에서 클린 숨김 ≤ 손 점수기, 전체 좋은 글(클린+괜찮은 제휴) 숨김 ≤ 손 점수기
 *       - 그 안에서 문제글 숨김 최대(숨김·제휴 컷), 이어서 클린 배지 ≤ 손 점수기에서 미탐 최소(배지)
 *  3. 전체 데이터로 최종 학습 → 학습셋 표본 내에서도 코퍼스별 클린 숨김 ≤ 손 점수기인지 확인,
 *     넘으면 숨김 임계값을 올려 맞춘다.
 * 사용: cd test && node e2e/train_v2.js [--dirs a,b] [--dry]   (기본 코퍼스: test/lib/corpora.js OPEN)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const CORPORA = require('../lib/corpora');
const { NCS, load } = require('./experiments/v10_lib');

const argv = process.argv.slice(2);
const ai = argv.indexOf('--dirs');
const DIRS = CORPORA.assertNotSealed(ai >= 0 ? argv[ai + 1].split(',') : CORPORA.OPEN, { training: true });
const DRY = argv.includes('--dry');
const LAMS = [0.3, 1, 3, 10, 30];
const ITERS = 800;

// v10_lib.load는 손 판정(decide)만 붙이므로 여기서 v10 decideVerdict 기준 손 결과를 다시 계산
NCS.V2_MODEL = null; // 학습 중에는 기존 모델 영향 없음
const rows = load(DIRS);
const S = NCS.DEFAULT_SETTINGS;
const handOpts = { collapse: S.slopCollapseThreshold, badge: S.slopBadgeThreshold, affiliateMode: S.affiliateMode, judgeModel: 'hand', campaignBadge: false };
for (const r of rows) {
  r.f = NCS.v2Features(r.post, r.rss, r.sp, r.sl);
  r.y = r.label.slop ? 1 : 0;
  r.hand = NCS.decideVerdict({ sp: r.sp, sl: r.sl }, handOpts).state; // 배지 신호(캠페인·업체)는 숨김과 무관 — 제외
}
// 분산 0인 특징 제외
const ALL = Object.keys(rows[0].f);
const FEATS = ALL.filter((k) => { const v = rows.map((r) => r.f[k]); return Math.max(...v) - Math.min(...v) > 1e-9; });

function fit(train, lam) {
  const d = FEATS.length, n = train.length;
  const mu = FEATS.map((k) => train.reduce((s, r) => s + r.f[k], 0) / n);
  const sd = FEATS.map((k, j) => Math.sqrt(Math.max(train.reduce((s, r) => s + (r.f[k] - mu[j]) ** 2, 0) / n, 1e-9)));
  const X = train.map((r) => FEATS.map((k, j) => (r.f[k] - mu[j]) / sd[j]));
  const w = new Float64Array(d), m = new Float64Array(d), v = new Float64Array(d);
  let b = 0, mb = 0, vb = 0;
  const pos = train.filter((r) => r.y).length, wp = n / (2 * pos), wn = n / (2 * (n - pos));
  const lr = 0.05, b1 = 0.9, b2 = 0.999;
  for (let it = 1; it <= ITERS; it++) {
    const g = new Float64Array(d); let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b; for (let j = 0; j < d; j++) z += w[j] * X[i][j];
      const e = (1 / (1 + Math.exp(-z)) - train[i].y) * (train[i].y ? wp : wn) / n;
      for (let j = 0; j < d; j++) g[j] += e * X[i][j];
      gb += e;
    }
    for (let j = 0; j < d; j++) {
      const gj = g[j] + (lam / 100) * w[j];
      m[j] = b1 * m[j] + (1 - b1) * gj; v[j] = b2 * v[j] + (1 - b2) * gj * gj;
      w[j] -= lr * (m[j] / (1 - b1 ** it)) / (Math.sqrt(v[j] / (1 - b2 ** it)) + 1e-8);
    }
    mb = b1 * mb + (1 - b1) * gb; vb = b2 * vb + (1 - b2) * gb * gb;
    b -= lr * (mb / (1 - b1 ** it)) / (Math.sqrt(vb / (1 - b2 ** it)) + 1e-8);
  }
  return { features: FEATS, mean: mu, std: sd, weights: [...w], bias: b };
}
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const score = (model, r) => NCS.scoreV2(r.f, model);

// 1. λ 선택 + OOF 점수
let best = null;
for (const lam of LAMS) {
  const oof = new Map();
  for (const d of DIRS) {
    const model = fit(rows.filter((r) => r.dir !== d), lam);
    for (const r of rows.filter((r) => r.dir === d)) oof.set(r, score(model, r));
  }
  const ll = rows.reduce((s, r) => { const p = Math.min(Math.max(oof.get(r) / 100, 1e-4), 1 - 1e-4); return s - (r.y ? Math.log(p) : Math.log(1 - p)); }, 0) / rows.length;
  console.log(`λ=${lam} LOCO 로그손실 ${ll.toFixed(4)}`);
  if (!best || ll < best.ll) best = { lam, ll, oof };
}

// 2. 임계값 선택(OOF)
function state(r, s, T) {
  if (r.sp.sponsored && r.sp.kind !== 'affiliate') return 'hidden';
  if (r.sp.kind === 'affiliate') return s >= T.aff ? 'hidden' : 'badged';
  return s >= T.hide ? 'hidden' : s >= T.badge ? 'badged' : 'shown';
}
function tally(sc, T, stOf, rs) {
  const per = {}; let gh = 0, ph = 0, miss = 0, cb = 0, ch = 0, g = 0, p = 0;
  for (const r of rs || rows) {
    if (r.prob) p++; else g++;
    const st = stOf ? stOf(r) : state(r, sc.get(r), T);
    if (r.cls === 'clean' && st === 'hidden') { per[r.dir] = (per[r.dir] || 0) + 1; ch++; }
    if (!r.prob && st === 'hidden') gh++;
    if (r.prob && st === 'hidden') ph++;
    if (r.prob && st === 'shown') miss++;
    if (r.cls === 'clean' && st === 'badged') cb++;
  }
  return { per, gh, ph, miss, cb, ch, g, p, acc: (g - gh + ph) / (g + p) };
}
const H = tally(null, null, (r) => r.hand);
const okCleanVs = (t, h, dirs) => dirs.every((d) => (t.per[d] || 0) <= (h.per[d] || 0));
const okClean = (t) => okCleanVs(t, H, DIRS);
function choose(sc, rs) {
  rs = rs || rows;
  const dirs = [...new Set(rs.map((r) => r.dir))];
  const h = tally(null, null, (r) => r.hand, rs);
  let bestT = null;
  for (let hide = 40; hide <= 99; hide++) for (let aff = 20; aff <= 99; aff += 1) {
    const t = tally(sc, { hide, aff, badge: 101 }, null, rs);
    if (!okCleanVs(t, h, dirs) || t.gh > h.gh) continue;
    if (!bestT || t.ph > bestT.t.ph || (t.ph === bestT.t.ph && hide + aff > bestT.hide + bestT.aff)) bestT = { hide, aff, t };
  }
  if (!bestT) bestT = { hide: 100, aff: 100 };
  let badge = bestT.hide;
  for (let b = bestT.hide; b >= 20; b--) {
    const t = tally(sc, { hide: bestT.hide, aff: bestT.aff, badge: b }, null, rs);
    if (t.cb > h.cb) break;
    badge = b;
  }
  return { hide: bestT.hide, aff: bestT.aff, badge };
}

// --loco: 바깥 LOCO 보고(각 코퍼스를 빼고 학습 → 안쪽 LOCO OOF로 임계값 → 뺀 코퍼스에 적용). 모델은 쓰지 않는다.
if (argv.includes('--loco')) {
  const lam = best.lam;
  const pf = (t) => `좋은숨김 ${String(t.gh).padStart(2)}/${t.g}(클린 ${t.ch}) 문제숨김 ${String(t.ph).padStart(3)}/${t.p} 미탐 ${String(t.miss).padStart(2)} 정확도 ${(t.acc * 100).toFixed(1)}%`;
  const sum = { h: [0, 0, 0, 0, 0, 0], v: [0, 0, 0, 0, 0, 0] };
  console.log(`\n# 바깥 LOCO (λ=${lam} 고정, 임계값은 안쪽 LOCO OOF로 선택)`);
  for (const test of DIRS) {
    const tr = rows.filter((r) => r.dir !== test), te = rows.filter((r) => r.dir === test);
    const inner = new Map();
    for (const d of [...new Set(tr.map((r) => r.dir))]) {
      const mdl = fit(tr.filter((r) => r.dir !== d), lam);
      for (const r of tr.filter((r) => r.dir === d)) inner.set(r, score(mdl, r));
    }
    const Tt = choose(inner, tr);
    const mdl = fit(tr, lam);
    const sc = new Map(te.map((r) => [r, score(mdl, r)]));
    const a = tally(null, null, (r) => r.hand, te), b = tally(sc, Tt, null, te);
    console.log(`${test.padEnd(15)} 손 ${pf(a)}\n${''.padEnd(15)} V2 ${pf(b)}  T=${Tt.hide}/${Tt.aff}/${Tt.badge}`);
    for (const [k, t] of [['h', a], ['v', b]]) { const x = sum[k]; x[0] += t.gh; x[1] += t.ch; x[2] += t.ph; x[3] += t.miss; x[4] += t.g; x[5] += t.p; }
  }
  for (const [k, x] of Object.entries(sum)) console.log(`합계 ${k === 'h' ? '손' : 'V2'}: 좋은숨김 ${x[0]}/${x[4]}(클린 ${x[1]}) 문제숨김 ${x[2]}/${x[5]} 미탐 ${x[3]} 정확도 ${(((x[4] - x[0] + x[2]) / (x[4] + x[5])) * 100).toFixed(1)}%`);
  process.exit(0);
}
const T = choose(best.oof);
const tO = tally(best.oof, T);
console.log(`\n손 점수기(학습셋): 좋은 글 숨김 ${H.gh} · 클린 숨김 ${JSON.stringify(H.per)} · 문제 숨김 ${H.ph} · 미탐 ${H.miss} · 클린 배지 ${H.cb}`);
console.log(`V2 OOF(λ=${best.lam}, 임계 숨김 ${T.hide}/제휴 ${T.aff}/배지 ${T.badge}): 좋은 글 숨김 ${tO.gh} · 클린 숨김 ${JSON.stringify(tO.per)} · 문제 숨김 ${tO.ph} · 미탐 ${tO.miss} · 클린 배지 ${tO.cb}`);

// 3. 최종 학습 + 표본 내 클린 숨김 확인
const model = fit(rows, best.lam);
const full = new Map(rows.map((r) => [r, score(model, r)]));
let Tf = { ...T };
for (;;) {
  const t = tally(full, Tf);
  if (okClean(t) && t.gh <= H.gh) break;
  if (Tf.hide >= 100) break;
  Tf = { ...Tf, hide: Tf.hide + 1, aff: Math.min(100, Math.max(Tf.aff, Tf.aff + (t.gh > H.gh ? 1 : 0))) };
}
const tF = tally(full, Tf);
console.log(`V2 표본 내(최종 모델, 임계 ${Tf.hide}/${Tf.aff}/${Tf.badge}): 좋은 글 숨김 ${tF.gh} · 클린 숨김 ${JSON.stringify(tF.per)} · 문제 숨김 ${tF.ph} · 미탐 ${tF.miss}`);

const hash = crypto.createHash('sha1').update(JSON.stringify(model.weights) + DIRS.join()).digest('hex').slice(0, 8);
const out = {
  version: 'v2-' + hash,
  trainedOn: DIRS,
  n: rows.length,
  lambda: best.lam,
  features: model.features,
  mean: model.mean.map(r4),
  std: model.std.map(r4),
  weights: model.weights.map(r4),
  bias: r4(model.bias),
  thresholds: Tf,
};
const block = `  // <v2-model> test/e2e/train_v2.js가 생성 — 손으로 고치지 말 것\n  NCS.V2_MODEL = ${JSON.stringify(out)};\n  // </v2-model>`;
const top = [...model.features.map((k, i) => [k, model.weights[i]])].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 12);
console.log('\n가중치 상위:', top.map(([k, w]) => `${k} ${w.toFixed(2)}`).join(' · '));
if (DRY) { console.log('\n--dry: 쓰지 않음'); process.exit(0); }
const SRC = path.join(__dirname, '..', '..', 'src', 'scoring.js');
const src = fs.readFileSync(SRC, 'utf8');
const re = /  \/\/ <v2-model>[\s\S]*?\/\/ <\/v2-model>/;
if (!re.test(src)) throw new Error('scoring.js에 <v2-model> 블록 없음');
fs.writeFileSync(SRC, src.replace(re, () => block));
console.log(`\n${out.version} → src/scoring.js (${out.features.length}개 특징, ${DIRS.length}개 코퍼스 ${rows.length}건)`);
