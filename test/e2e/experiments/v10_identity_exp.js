/* v10 블로그 정체성 신호 실험 — 저장된 글 HTML의 블로그 이름(og:site_name)·닉네임(naverblog:nickname)·
 * 소개글(introduction JSON)에서 업체 운영 블로그 표지를 찾는다. 공개 14개 코퍼스만(홀드아웃 금지).
 * 사용: cd test && node e2e/experiments/v10_identity_exp.js [--list]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { load, ROOT, DIRS } = require('./v10_lib');
const LIST = process.argv.includes('--list');
const rows = load();
function identity(dir, id) {
  const h = zlib.gunzipSync(fs.readFileSync(path.join(ROOT, dir, 'html', id + '.html.gz'))).toString();
  const site = (h.match(/property="og:site_name"\s*content="([^"]*)"/) || [])[1] || '';
  const nick = (h.match(/property="naverblog:nickname"\s*content="([^"]*)"/) || [])[1] || '';
  let intro = '';
  const m = h.match(/\\?"introduction\\?"\s*:\s*\\?"((?:[^"\\]|\\.)*?)\\?"/);
  if (m) { try { intro = JSON.parse('"' + m[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"').replace(/"/g, '\\"') + '"'); } catch (e) { intro = m[1]; } }
  return { name: site.replace(/^네이버 블로그\s*\|\s*/, '').trim(), nick: nick.trim(), intro: intro.replace(/\\u([0-9a-f]{4})/gi, (x, c) => String.fromCharCode(parseInt(c, 16))).slice(0, 300) };
}
// 원칙적 사전: 업체 실체 접미사 / 운영 표지
const ENTITY = '한의원|치과|의원|병원|클리닉|약국|어학원|학원|교습소|법률사무소|법무법인|법무사|변호사|세무사|세무회계|회계사|노무사|공인중개사|중개사무소|부동산|대리점|직영점|본점|지점|렌탈|상사|주식회사|㈜|\\(주\\)|에스테틱|피부과|성형외과|안과|정형외과|아카데미|교육원|상담센터|센터';
const MARK = '공식|직영|상담|문의|예약|전화|카톡|운영합니다|오픈|본사|대표';
const RE = {
  name_entity: new RegExp(`(${ENTITY})(?![가-힣])`),             // 이름·닉네임이 업체 접미사로 끝나는 단어 포함
  name_mark: new RegExp(`(${MARK})`),
  intro_entity: new RegExp(`(${ENTITY})(?![가-힣])`),
  intro_mark: new RegExp(`(공식|직영|상담|문의|예약|전화|카톡|운영)`),
  intro_phone: /0\d{1,2}[-. )]\d{3,4}[-. ]\d{4}|010[-. ]?\d{4}/,
};
for (const r of rows) {
  r.idt = identity(r.dir, r.id);
  const nn = r.idt.name + ' ' + r.idt.nick;
  r.f = {
    name_entity: RE.name_entity.test(nn),
    name_mark: RE.name_mark.test(nn),
    intro_entity: RE.intro_entity.test(r.idt.intro),
    intro_mark: RE.intro_mark.test(r.idt.intro),
    intro_phone: RE.intro_phone.test(r.idt.intro),
  };
}
const have = rows.filter((r) => r.idt.name || r.idt.nick).length;
console.log(`정체성 필드 확보: ${have}/${rows.length} (소개글 있음 ${rows.filter((r) => r.idt.intro).length})`);
const RULES = {
  'A 이름/닉네임 업체 접미사': (r) => r.f.name_entity,
  'B 이름/닉네임 운영 표지': (r) => r.f.name_mark,
  'C 소개 업체 접미사 + 운영 표지': (r) => r.f.intro_entity && (r.f.intro_mark || r.f.intro_phone),
  'D 소개 전화번호': (r) => r.f.intro_phone,
  'A ∨ C': (r) => r.f.name_entity || (r.f.intro_entity && (r.f.intro_mark || r.f.intro_phone)),
  'A ∧ (B ∨ 소개 표지)': (r) => r.f.name_entity && (r.f.name_mark || r.f.intro_mark || r.f.intro_phone || r.f.intro_entity),
  'A ∨ D': (r) => r.f.name_entity || r.f.intro_phone,
};
const s = (r) => `${r.dir.replace('corpus_', '')}/${r.id.slice(0, 4)}[${r.cls}/${r.label.sponsored_type},${r.outcome[0]}]`;
for (const [name, fn] of Object.entries(RULES)) {
  const hit = rows.filter(fn);
  const good = hit.filter((r) => r.good), prob = hit.filter((r) => r.prob);
  const newProb = prob.filter((r) => r.outcome !== 'hidden');
  const newGood = good.filter((r) => r.outcome !== 'hidden');
  const nonSlopNone = hit.filter((r) => r.label.sponsored_type === 'none' && !r.label.slop);
  const tgt = newProb.filter((r) => ['self_promo', 'campaign'].includes(r.label.sponsored_type));
  const per = {};
  for (const r of hit) if (r.outcome !== 'hidden') { const p = (per[r.dir] = per[r.dir] || [0, 0]); r.prob ? p[0]++ : p[1]++; }
  console.log(`\n## ${name}: 발화 ${hit.length} (문제 ${prob.length}·좋은 ${good.length}) · 미숨김 중 새로 잡는 문제 ${newProb.length}(self_promo/campaign ${tgt.length}) · 잘못 걸리는 좋은 글 ${newGood.length}(이미 숨김 제외)`);
  console.log('  코퍼스별 +문제/-좋은:', Object.entries(per).map(([d, [a, b]]) => `${d.replace('corpus_', '')} +${a}/-${b}`).join(' '));
  if (LIST) {
    console.log('  좋은 글:', good.map((r) => s(r) + ` ‹${r.idt.name}|${r.idt.nick}› ${r.idt.intro.slice(0, 40)}`).join('\n          '));
    console.log('  새 문제:', newProb.map(s).join(' '));
  }
}
module.exports = { rows, identity };
