/* v10 실험 4 — 접기(collapse)·배지(badge)·제휴 컷(affiliate cut) 임계값 점검.
 * (1) 전체 표본 내 표면, (2) 코퍼스 단위 교차검증: 7개에서 고른 값을 남은 1개에 적용.
 * 선택 규칙(정밀도 우선): 학습셋에서 클린 숨김 ≤ 기준선 · 좋은 글(클린+괜찮은 제휴) 숨김 ≤ 기준선을 지키며 문제글 숨김 최대,
 * 동률이면 현행값에 가까운 쪽. 배지는 클린 배지 ≤ 기준선에서 미탐 최소.
 * 사용: cd test && node e2e/experiments/v10_threshold_exp.js
 */
'use strict';
const { DIRS, OLD8, NEW2, load, metrics } = require('./v10_lib');
const rows = load();
function st(r, T) {
  const s = r.sl.score;
  if (r.sp.sponsored && r.sp.kind !== 'affiliate') return 'hidden';
  if (r.sp.kind === 'affiliate') return s >= T.aff ? 'hidden' : 'badged';
  return s >= T.col ? 'hidden' : s >= T.badge ? 'badged' : 'shown';
}
const M = (rs, T) => {
  const m = metrics(rs, (r) => st(r, T) === 'hidden', (r) => st(r, T) === 'badged');
  m.cb = rs.filter((r) => r.cls === 'clean' && st(r, T) === 'badged').length;
  return m;
};
const CUR = { col: 70, badge: 45, aff: 45 };
const pf = (m) => `좋은숨김 ${m.gh}/${m.g}(클린 ${m.ch}·제휴 ${m.ah}) 클린배지 ${m.cb} 문제숨김 ${m.ph}/${m.p} 미탐 ${m.miss} 정확도 ${(m.hideAcc * 100).toFixed(1)}%`;

console.log('# (1) 표본 내 — 접기 임계값(배지·제휴 컷 45 고정)');
for (const col of [55, 60, 65, 70, 75, 80, 85]) console.log(`  접기 ${col}: ${pf(M(rows, { ...CUR, col }))}`);
console.log('\n# (1) 표본 내 — 제휴 컷(접기 70·배지 45 고정). 판정상 제휴형 글만:');
const affRows = rows.filter((r) => r.sp.kind === 'affiliate');
for (const aff of [25, 30, 35, 40, 45, 50, 55, 60, 70, 101]) {
  const m = M(rows, { ...CUR, aff });
  const ah = affRows.filter((r) => r.cls === 'aff' && r.sl.score >= aff).length, an = affRows.filter((r) => r.cls === 'aff').length;
  const ph = affRows.filter((r) => r.prob && r.sl.score >= aff).length, pn = affRows.filter((r) => r.prob).length;
  const ch = affRows.filter((r) => r.cls === 'clean' && r.sl.score >= aff).length, cn = affRows.filter((r) => r.cls === 'clean').length;
  console.log(`  컷 ${String(aff).padStart(3)}: 괜찮은 제휴 숨김 ${ah}/${an} · 문제 제휴 숨김 ${ph}/${pn} · (클린인데 제휴 판정 ${ch}/${cn}) | 전체 ${pf(m)}`);
}
console.log('\n# (1) 표본 내 — 배지 임계값(접기 70·제휴 컷 45 고정)');
for (const badge of [35, 40, 45, 50, 55]) console.log(`  배지 ${badge}: ${pf(M(rows, { ...CUR, badge }))}`);

// 코퍼스별 최적 접기값의 안정성(표본 내, 코퍼스 하나씩): 클린 숨김이 늘지 않는 가장 낮은 접기값
console.log('\n# 코퍼스별: 접기값별 (좋은 글 숨김/문제글 숨김)');
const COLS = [55, 60, 65, 70, 75, 80];
console.log('  ' + 'corpus'.padEnd(14) + COLS.map((c) => String(c).padStart(9)).join(''));
for (const d of DIRS) {
  const rs = rows.filter((r) => r.dir === d);
  console.log('  ' + d.padEnd(14) + COLS.map((col) => { const m = M(rs, { ...CUR, col }); return `${m.gh}/${m.ph}`.padStart(9); }).join(''));
}

console.log('\n# (2) LOCO — 7개 코퍼스에서 (접기, 제휴 컷, 배지) 선택 → 남은 1개에 적용');
const GC = [55, 60, 62, 65, 68, 70, 72, 75, 80, 85], GA = [30, 35, 40, 45, 50, 55, 60, 65, 70], GB = [35, 40, 45, 50, 55];
const dist = (T) => Math.abs(T.col - 70) + Math.abs(T.aff - 45) + Math.abs(T.badge - 45);
const tot = { base: [0, 0, 0, 0, 0], loco: [0, 0, 0, 0, 0] };
for (const test of DIRS) {
  const tr = rows.filter((r) => r.dir !== test), te = rows.filter((r) => r.dir === test);
  const b = M(tr, CUR);
  let best = null;
  for (const col of GC) for (const aff of GA) {
    const T = { col, aff, badge: 45 };
    const m = M(tr, T);
    if (m.ch > b.ch || m.gh > b.gh) continue;
    if (!best || m.ph > best.m.ph || (m.ph === best.m.ph && dist(T) < dist(best.T))) best = { T, m };
  }
  let bb = null;
  for (const badge of GB) {
    if (badge > best.T.col) continue;
    const T = { ...best.T, badge };
    const m = M(tr, T);
    if (m.cb > b.cb) continue;
    if (!bb || m.miss < bb.m.miss || (m.miss === bb.m.miss && dist(T) < dist(bb.T))) bb = { T, m };
  }
  const T = bb.T;
  const mt = M(te, T), mb = M(te, CUR);
  console.log(`  시험=${test.padEnd(14)} 선택 접기 ${T.col}·제휴 ${T.aff}·배지 ${T.badge}\n     현행 ${pf(mb)}\n     선택 ${pf(mt)}`);
  for (const [k, m] of [['base', mb], ['loco', mt]]) { tot[k][0] += m.gh; tot[k][1] += m.ch; tot[k][2] += m.ph; tot[k][3] += m.miss; tot[k][4] += m.cb; }
}
console.log(`\n  합계 현행: 좋은숨김 ${tot.base[0]} 클린숨김 ${tot.base[1]} 문제숨김 ${tot.base[2]} 미탐 ${tot.base[3]} 클린배지 ${tot.base[4]}`);
console.log(`  합계 LOCO: 좋은숨김 ${tot.loco[0]} 클린숨김 ${tot.loco[1]} 문제숨김 ${tot.loco[2]} 미탐 ${tot.loco[3]} 클린배지 ${tot.loco[4]}`);

// (3) 벌점 목적함수 LOCO: obj = 문제숨김 − λ·클린숨김 − μ·제휴숨김 − ν·클린배지 + κ·(미탐 감소)
console.log('\n# (3) LOCO — 벌점 목적함수로 선택(제약 대신 교환비를 명시)');
for (const [lam, mu, nu, ka] of [[8, 3, 0.5, 0.3], [5, 2, 0.5, 0.3], [12, 4, 0.5, 0.3], [8, 3, 0.25, 0.5]]) {
  const t = [0, 0, 0, 0, 0, 0];
  const picks = [];
  for (const test of DIRS) {
    const tr = rows.filter((r) => r.dir !== test), te = rows.filter((r) => r.dir === test);
    let best = null;
    for (const col of GC) for (const aff of GA) for (const badge of GB) {
      if (badge > col) continue;
      const T = { col, aff, badge };
      const m = M(tr, T);
      const o = m.ph - lam * m.ch - mu * m.ah - nu * m.cb - ka * m.miss;
      if (!best || o > best.o + 1e-9 || (Math.abs(o - best.o) < 1e-9 && dist(T) < dist(best.T))) best = { T, o };
    }
    const mt = M(te, best.T);
    picks.push(`${best.T.col}/${best.T.aff}/${best.T.badge}`);
    t[0] += mt.gh; t[1] += mt.ch; t[2] += mt.ah; t[3] += mt.ph; t[4] += mt.miss; t[5] += mt.cb;
  }
  console.log(`  λ=${lam} μ=${mu} ν=${nu} κ=${ka}: 선택(접기/제휴/배지) ${picks.join(' ')}\n     → 시험 합계 좋은숨김 ${t[0]}(클린 ${t[1]}·제휴 ${t[2]}) 문제숨김 ${t[3]} 미탐 ${t[4]} 클린배지 ${t[5]}`);
}
console.log('\n# 배지 40 vs 45, 코퍼스별(미탐/클린배지)');
for (const d of DIRS) {
  const rs = rows.filter((r) => r.dir === d);
  const a = M(rs, CUR), b = M(rs, { ...CUR, badge: 40 });
  console.log(`  ${d.padEnd(14)} 45: 미탐 ${a.miss} 클린배지 ${a.cb}  |  40: 미탐 ${b.miss} 클린배지 ${b.cb}`);
}

// (4) OLD8에서 선택 → fresh6+7에 적용(제약 방식과 벌점 방식)
console.log('\n# (4) OLD8로 선택 → fresh6+7 적용');
{
  const tr = rows.filter((r) => OLD8.includes(r.dir)), te = rows.filter((r) => NEW2.includes(r.dir));
  console.log(`  현행 70/45/45: ${pf(M(te, CUR))}`);
  for (const [lam, mu, nu, ka] of [[8, 3, 0.5, 0.3], [12, 4, 0.5, 0.3], [5, 2, 0.5, 0.3]]) {
    let best = null;
    for (const col of GC) for (const aff of GA) for (const badge of GB) {
      if (badge > col) continue;
      const T = { col, aff, badge }; const m = M(tr, T);
      const o = m.ph - lam * m.ch - mu * m.ah - nu * m.cb - ka * m.miss;
      if (!best || o > best.o + 1e-9 || (Math.abs(o - best.o) < 1e-9 && dist(T) < dist(best.T))) best = { T, o };
    }
    console.log(`  λ=${lam} μ=${mu}: 선택 ${best.T.col}/${best.T.aff}/${best.T.badge} → ${pf(M(te, best.T))}`);
  }
  for (const T of [{ col: 65, aff: 45, badge: 45 }, { col: 75, aff: 45, badge: 45 }, { col: 70, aff: 35, badge: 45 }, { col: 70, aff: 55, badge: 45 }, { col: 70, aff: 45, badge: 40 }, { col: 70, aff: 45, badge: 35 }])
    console.log(`  ${T.col}/${T.aff}/${T.badge}: ${pf(M(te, T))}`);
}
