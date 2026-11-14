/* v10 실험 공용 로더 — product_eval.js와 같은 방식으로 8개 라벨 코퍼스를 읽고
 * 현행 판정(detectSponsored/scoreSlop/decide)을 붙인 행을 돌려준다.
 * 홀드아웃(corpus_hold*)은 절대 읽지 않는다. fresh6/7은 블라인드 라벨 완료 후 개발용(공개)으로 편입.
 * 파싱은 product_eval.js가 만든 test/.cache/parsed_<parse.js 해시>.json을 재사용한다
 * (먼저 `node e2e/product_eval.js`를 한 번 돌릴 것).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const NCS = require('../../lib/env');
const ROOT = path.join(__dirname, '..', '..');
const { OLD8, OPEN } = require('../../lib/corpora');
const NEW2 = ['corpus_fresh6', 'corpus_fresh7'];
const DIRS = OPEN;

function loadLabels(dir) {
  const labels = new Map();
  for (let b = 0; b < 10; b++) {
    const p = path.join(ROOT, dir, `labels_${b}.json`);
    if (!fs.existsSync(p)) continue;
    for (const l of JSON.parse(fs.readFileSync(p, 'utf8'))) labels.set(l.id, l);
  }
  const ov = path.join(ROOT, dir, 'labels_overrides.json');
  if (fs.existsSync(ov))
    for (const o of JSON.parse(fs.readFileSync(ov, 'utf8'))) {
      const base = labels.get(o.id) || { id: o.id, slop: false, confidence: 'high', evidence: [] };
      labels.set(o.id, { ...base, ...o, notes: [base.notes, o.notes].filter(Boolean).join(' | ') });
    }
  return labels;
}
const cls = (l) =>
  l.sponsored && l.slop ? 'sp+slop' : l.sponsored && l.sponsored_type === 'affiliate' ? 'aff' : l.sponsored ? 'sp' : l.slop ? 'slop' : 'clean';

function load(dirList) {
  const parseSrc = fs.readFileSync(path.join(ROOT, '..', 'src', 'parse.js'), 'utf8');
  const h = crypto.createHash('sha1').update(parseSrc).digest('hex').slice(0, 10);
  const cf = path.join(ROOT, '.cache', `parsed_${h}.json`);
  if (!fs.existsSync(cf)) throw new Error('파싱 캐시 없음 — node e2e/product_eval.js 먼저 실행');
  const cache = JSON.parse(fs.readFileSync(cf, 'utf8'));
  const S = NCS.DEFAULT_SETTINGS;
  const rows = [];
  for (const dir of require('../../lib/corpora').assertNotSealed(dirList || DIRS)) {
    const labels = loadLabels(dir);
    const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, dir, 'corpus.json'), 'utf8')).filter((r) => !r.error);
    for (const r of corpus) {
      const l = labels.get(r.id);
      if (!l) continue;
      const post = cache[dir + '/' + r.id];
      if (!post) throw new Error('캐시 누락 ' + dir + '/' + r.id);
      const sp = NCS.detectSponsored({ text: post.spText || post.text, imgSrcs: post.imgSrcs, linkHrefs: post.linkHrefs, blog: post.blog });
      const sl = NCS.scoreSlop({ text: post.text, bodyText: post.bodyText, imageCount: post.imageCount, title: post.title,
        query: r.keyword, imgSrcs: post.imgSrcs, linkHrefs: post.linkHrefs, rss: r.rss });
      const d = NCS.decide(sp, sl, { collapse: S.slopCollapseThreshold, badge: S.slopBadgeThreshold, affiliateMode: S.affiliateMode });
      const c = cls(l);
      const bi = NCS.blogIdentity ? NCS.blogIdentity(post.blog) : null;
      rows.push({ dir, id: r.id, bi: bi && (bi.entity || bi.phone) ? bi : null, keyword: r.keyword, rank: r.rank, blogId: r.blogId, rss: r.rss, post, label: l, cls: c,
        prob: c === 'sp' || c === 'slop' || c === 'sp+slop', good: c === 'clean' || c === 'aff', sp, sl, outcome: d.state });
    }
  }
  return rows;
}

/* 제품 지표: hide(r) -> bool, mark(r) -> bool(배지 포함 표시 여부) */
function metrics(rs, hideFn, markFn) {
  let gh = 0, g = 0, ph = 0, p = 0, miss = 0, ch = 0, c = 0, ah = 0, a = 0;
  for (const r of rs) {
    const h = hideFn(r), m = h || (markFn ? markFn(r) : false);
    if (r.prob) { p++; ph += h; miss += !m; } else { g++; gh += h; if (r.cls === 'clean') { c++; ch += h; } else { a++; ah += h; } }
  }
  return { n: rs.length, g, gh, c, ch, a, ah, p, ph, miss, hideAcc: (g - gh + ph) / (g + p) };
}
module.exports = { NCS, ROOT, DIRS, OLD8, NEW2, load, metrics, loadLabels };
