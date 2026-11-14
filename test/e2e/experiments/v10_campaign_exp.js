/* v10 실험 3 — 검색 결과 페이지 단위 '캠페인 원고' 신호 타당성.
 * 코퍼스의 키워드 묶음(12건) = 검색 결과 한 페이지로 근사한다.
 * 같은 묶음 안에서
 *   A) 같은 상품/스토어 링크 타깃을 공유하는 글
 *   B) 거의 같은 문장(긴 문자 n-gram)을 공유하는 글
 *   C) 묶음 안에서만 흔한 고유 토큰(상품명 등)을 공유하는 글
 * 을 표시했을 때, 현재 숨겨지지 않은 문제글이 새로 잡히는 수 vs 숨기면 안 되는 글이 잘못 표시되는 수.
 * 사용: cd test && node e2e/experiments/v10_campaign_exp.js [--list]
 */
'use strict';
const { load, metrics } = require('./v10_lib');
const rows = load();
const LIST = process.argv.includes('--list');

// ---- A: 링크 타깃 정규화 ----
const IGNORE_HOST = /(^|\.)(blog\.naver\.com|m\.blog\.naver\.com|map\.naver\.com|m\.place\.naver\.com|place\.naver\.com|naver\.com|youtube\.com|youtu\.be|instagram\.com|facebook\.com|google\.[a-z.]+|goo\.gl|kakao\.com|daum\.net|tistory\.com|namu\.wiki|wikipedia\.org|go\.kr|or\.kr)$/i;
function targets(hrefs, mode) {
  const out = new Set();
  for (const h of hrefs || []) {
    let u;
    try { u = new URL(h, 'https://blog.naver.com'); } catch (e) { continue; }
    const host = u.hostname.replace(/^www\.|^m\./, '');
    // 네이버 쇼핑 상품 ID(스마트스토어/브랜드스토어/브랜드커넥트 — 같은 상품이면 같은 ID)
    let m = u.pathname.match(/\/products\/(\d{6,})/);
    if (/naver\.com$/.test(host) && m) { out.add('nprod:' + m[1]); if (mode === 'store') { const s = u.pathname.split('/')[1]; if (s && s !== 'main') out.add('nstore:' + host + '/' + s); } continue; }
    const cp = u.searchParams.get('channelProductNo');
    if (cp) { out.add('nprod:' + cp); continue; }
    if (/^(smartstore|brand)\.naver\.com$/.test(host)) { const s = u.pathname.split('/')[1]; if (s && s !== 'main' && mode === 'store') out.add('nstore:' + host + '/' + s); continue; }
    if (IGNORE_HOST.test(host)) continue;
    if (/^(naver\.me|m\.site\.naver\.com|link\.coupang\.com|coupa\.ng|bit\.ly|vo\.la|3ha\.in|han\.gl|url\.kr|onelink\.me|abr\.ge|myrealt\.rip|oy\.run|pxf\.io|[a-z0-9-]+\.pxf\.io)$/.test(host)) { out.add('short:' + host + u.pathname); continue; }
    if (/coupang\.com$/.test(host)) { const pm = u.pathname.match(/products\/(\d+)/); if (pm) out.add('coupang:' + pm[1]); continue; }
    // 외부 자사몰·랜딩: 호스트 단위(store 모드만) — OTA/대형몰은 공유가 흔해 제외
    if (mode === 'store' && !/(agoda|booking|trip\.com|hotels\.com|expedia|klook|kkday|11st|gmarket|auction|ssg|lotteon|musinsa|oliveyoung|29cm|ohou|yeogi|goodchoice|myrealtrip|interpark|yanolja|danawa|enuri)/i.test(host))
      out.add('host:' + host);
  }
  return out;
}

// ---- B: 긴 문자 n-gram 공유 ----
const norm = (s) => (s || '').replace(/\s+/g, '');
function shingles(s, n) { const o = new Set(); for (let i = 0; i + n <= s.length; i += 1) o.add(s.slice(i, i + n)); return o; }

// ---- C: 묶음 고유 토큰 ----
const tokRe = /[가-힣A-Za-z0-9]{2,}/g;
const toks = (s) => new Set((s.match(tokRe) || []).map((t) => t.toLowerCase()));

const groups = {};
for (const r of rows) (groups[r.dir + '|' + r.keyword] = groups[r.dir + '|' + r.keyword] || []).push(r);

// 전역 DF(묶음 단위) — C용
const groupDF = {};
for (const g of Object.values(groups)) {
  const u = new Set();
  for (const r of g) for (const t of toks(r.post.bodyText || r.post.text)) u.add(t);
  for (const t of u) groupDF[t] = (groupDF[t] || 0) + 1;
}
// n-gram 전역 DF(묶음 단위) — B에서 상투구(‘도움이 되셨기를’)가 공유로 잡히지 않게
const N = 12;
const shCache = new Map();
const sh = (r) => { const k = r.dir + r.id; if (!shCache.has(k)) shCache.set(k, shingles(norm(r.post.bodyText || r.post.text), N)); return shCache.get(k); };
const shDF = {};
for (const g of Object.values(groups)) {
  const u = new Set();
  for (const r of g) for (const s of sh(r)) u.add(s);
  for (const s of u) shDF[s] = (shDF[s] || 0) + 1;
}

function flagA(mode, k) {
  const f = new Map();
  for (const g of Object.values(groups)) {
    const cnt = {}; const owners = {};
    for (const r of g) for (const t of targets(r.post.linkHrefs, mode)) {
      (owners[t] = owners[t] || new Set()).add(r.blogId);
    }
    for (const r of g) {
      const hit = [...targets(r.post.linkHrefs, mode)].filter((t) => owners[t].size >= k);
      if (hit.length) f.set(r, hit.join(','));
    }
  }
  return f;
}
function flagB(minShared) {
  const f = new Map();
  for (const g of Object.values(groups)) {
    for (const r of g) {
      const a = sh(r);
      let best = 0, who = '';
      for (const o of g) {
        if (o === r || o.blogId === r.blogId) continue;
        const b = sh(o);
        let c = 0;
        for (const s of a) if (b.has(s) && shDF[s] <= 1) c++;
        if (c > best) { best = c; who = o.id.slice(0, 4); }
      }
      if (best >= minShared) f.set(r, `${best}@${who}`);
    }
  }
  return f;
}
function flagC(minPosts, maxOtherGroups, minToks) {
  const f = new Map();
  for (const g of Object.values(groups)) {
    const kwT = toks(g[0].keyword);
    const df = {};
    const T = new Map(g.map((r) => [r, toks(r.post.bodyText || r.post.text)]));
    for (const r of g) for (const t of T.get(r)) df[t] = (df[t] || 0) + 1;
    const distinct = Object.keys(df).filter((t) => df[t] >= minPosts && groupDF[t] - 1 <= maxOtherGroups && !kwT.has(t) && !/^\d+$/.test(t));
    for (const r of g) {
      const hit = distinct.filter((t) => T.get(r).has(t));
      if (hit.length >= minToks) f.set(r, hit.slice(0, 5).join('/'));
    }
  }
  return f;
}

function evalFlags(name, f) {
  let newProb = 0, newGood = 0, newGoodClean = 0, flaggedHiddenAlready = 0, probFlag = 0, goodFlag = 0;
  const ex = { prob: [], good: [] };
  for (const [r, why] of f) {
    if (r.prob) probFlag++; else goodFlag++;
    if (r.outcome === 'hidden') { flaggedHiddenAlready++; continue; }
    if (r.prob) { newProb++; ex.prob.push(`${r.dir.replace('corpus_', '')}/${r.id.slice(0, 4)}(${r.outcome},${why.slice(0, 40)})`); }
    else { newGood++; if (r.cls === 'clean') newGoodClean++; ex.good.push(`${r.dir.replace('corpus_', '')}/${r.id.slice(0, 4)}[${r.cls},${r.outcome}](${why.slice(0, 40)})`); }
  }
  // 정책 1: 표시된 글 → 숨김 / 정책 2: 표시된 글 → 점수 +20(접기/배지 재판정)
  const base = metrics(rows, (r) => r.outcome === 'hidden', (r) => r.outcome === 'badged');
  const m1 = metrics(rows, (r) => r.outcome === 'hidden' || f.has(r), (r) => r.outcome === 'badged');
  const m2 = metrics(rows, (r) => r.outcome === 'hidden' || (f.has(r) && !r.sp.sponsored && r.sl.score + 25 >= 70) || (f.has(r) && r.sp.kind === 'affiliate' && r.sl.score + 25 >= 45),
    (r) => r.outcome === 'badged' || f.has(r));
  const pf = (m) => `좋은글숨김 ${m.gh}/${m.g}(클린 ${m.ch}) 문제숨김 ${m.ph}/${m.p} 미탐 ${m.miss} 숨김정확도 ${(m.hideAcc * 100).toFixed(1)}%`;
  console.log(`\n## ${name}: 표시 ${f.size}건 (문제 ${probFlag}·좋은글 ${goodFlag}, 이미 숨김 ${flaggedHiddenAlready})`);
  console.log(`  새로 잡는 문제글 ${newProb} · 잘못 표시되는 좋은 글 ${newGood}(클린 ${newGoodClean})`);
  console.log(`  [표시→숨김]   ${pf(m1)}   (기준 ${pf(base)})`);
  console.log(`  [표시→+25점] ${pf(m2)}`);
  if (LIST) { console.log('  +문제:', ex.prob.slice(0, 40).join(' ')); console.log('  -좋은:', ex.good.slice(0, 40).join(' ')); }
  // 코퍼스별(새 캐치/새 오탐)
  const per = {};
  for (const [r] of f) if (r.outcome !== 'hidden') { const p = (per[r.dir] = per[r.dir] || [0, 0]); r.prob ? p[0]++ : p[1]++; }
  console.log('  코퍼스별 +문제/-좋은:', Object.entries(per).map(([d, [a, b]]) => `${d.replace('corpus_', '')} +${a}/-${b}`).join(' '));
  return { name, newProb, newGood, newGoodClean, m1, m2 };
}

const res = [];
for (const k of [2, 3]) for (const mode of ['prod', 'store']) res.push(evalFlags(`A 링크 타깃 공유(${mode}, 블로거 ${k}명+)`, flagA(mode, k)));
for (const m of [3, 10, 30]) res.push(evalFlags(`B 긴 문장 공유(12자 n-gram ${m}개+, 타 묶음에 없는 것만)`, flagB(m)));
for (const [mp, mo, mt] of [[3, 0, 1], [3, 0, 2], [4, 1, 2], [3, 1, 3]]) res.push(evalFlags(`C 묶음 고유 토큰(${mp}글+ 공유, 타 묶음 ${mo}개 이하, ${mt}개+)`, flagC(mp, mo, mt)));
// 결합: A(prod,2) ∧ (점수 ≥ 25 또는 경험 표지 약함) — 정상 후기의 링크 공유를 거르기 위한 게이트
const A2 = flagA('prod', 2);
const gated = new Map([...A2].filter(([r]) => r.sl.score >= 25));
res.push(evalFlags('A(prod,2명+) ∧ 점수≥25', gated));
const AB = new Map([...A2].filter(([r]) => flagB(10).has(r)));
res.push(evalFlags('A(prod,2명+) ∧ B(10+)', AB));
module.exports = { res };
