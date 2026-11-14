/* 블라인드 라벨러 입력 생성
 * 사용: node e2e/make_label_input.js <corpus_dir> [out_dir]
 *   <corpus_dir>/corpus.json + html/*.html.gz → <out_dir|corpus_dir>/label_input_N.json (16건씩, 코퍼스 순서)
 * 확장 판정(verdict/점수/신호)은 절대 넣지 않는다 — 원문 정보만(화이트리스트 필드).
 *   links   = 본문 링크 주소(extractPost.linkHrefs) 중복 제거, 등장 순서 유지
 *   extImgs = 본문 이미지 중 블로그 업로드/스티커/썸네일 프록시(아래 호스트)를 제외한 것, 중복 제거
 *   text    = corpus.json의 추출 본문 그대로(자르지 않음)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const NCS = require('../lib/env');

const CHUNK = 16;
// 블로거가 직접 올린 사진(mblogthumb/postfiles/blogfiles), 스티커(storep), 링크 카드 썸네일 프록시(dthumb)
const BLOG_OWN_IMG_RE = /^https?:\/\/(mblogthumb-phinf|dthumb-phinf|storep-phinf|postfiles|blogfiles)\.pstatic\.net\//i;

const dir = process.argv[2];
if (!dir) {
  console.error('사용: node e2e/make_label_input.js <corpus_dir> [out_dir]');
  process.exit(1);
}
const corpusDir = path.resolve(dir);
const outDir = path.resolve(process.argv[3] || corpusDir);
fs.mkdirSync(outDir, { recursive: true });

const rows = JSON.parse(fs.readFileSync(path.join(corpusDir, 'corpus.json'), 'utf8'));
const items = [];
for (const r of rows) {
  if (r.error) {
    console.error(`[건너뜀] ${r.id}: 수집 오류(${r.error})`);
    continue;
  }
  const html = zlib.gunzipSync(fs.readFileSync(path.join(corpusDir, 'html', r.id + '.html.gz'))).toString();
  const e = NCS.extractPost(html);
  items.push({
    id: r.id,
    keyword: r.keyword,
    title: r.title,
    imageCount: r.imageCount,
    textLen: r.textLen,
    rss: r.rss,
    links: [...new Set(e.linkHrefs)],
    extImgs: [...new Set(e.imgSrcs.filter((s) => !BLOG_OWN_IMG_RE.test(s)))],
    text: r.text,
  });
}

let n = 0;
for (let i = 0; i < items.length; i += CHUNK, n++) {
  fs.writeFileSync(path.join(outDir, `label_input_${n}.json`), JSON.stringify(items.slice(i, i + CHUNK), null, 1));
}
console.log(`${items.length}건 → label_input_0..${n - 1}.json (${outDir})`);
