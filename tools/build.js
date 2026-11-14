#!/usr/bin/env node
/* 크롬 웹스토어 제출용 패키지 빌드
 *
 * 사용: node tools/build.js            → dist/store/(압축 해제 상태) + dist/clean-search-<버전>.zip
 *       node tools/build.js --draft    → 문의 이메일 없이 시험 빌드(제출용 아님)
 *       node tools/build.js --out <폴더> → dist/ 대신 그 폴더에 store/ + zip (검증용)
 *
 * 하는 일
 *  - 실행에 필요한 파일만 복사(test/·tools/·docs/·store/·.git 제외)
 *  - manifest에서 개발용 nativeMessaging 권한 제거(설치 경고 '네이티브 앱과 통신' 방지)
 *  - store/release.json의 문의 이메일·문의 주소를 개인정보 처리방침·설정 화면에 채움
 *  - 검사: manifest가 가리키는 파일·HTML이 불러오는 파일 존재, 이름·설명 길이, 아이콘 크기,
 *          원격 스크립트·eval 없음, 채우지 않은 자리표시자 없음
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const outIdx = process.argv.indexOf('--out');
const DIST = outIdx !== -1 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'store');
const draft = process.argv.includes('--draft');

const FILES = [
  'manifest.json',
  'popup.html',
  'popup.js',
  'options.html',
  'options.js',
  'privacy.html',
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
  'src/bg.js',
  'src/config.js',
  'src/content.css',
  'src/content.js',
  'src/early.js',
  'src/ui-tokens.css',
  'src/offscreen.html',
  'src/offscreen.js',
  'src/parse.js',
  'src/scoring.js',
];
const DEV_ONLY_PERMISSIONS = ['nativeMessaging'];

const errors = [];
const warn = [];
const fail = (m) => errors.push(m);

// ---- 설정 ----
const relPath = path.join(ROOT, 'store', 'release.json');
const release = fs.existsSync(relPath) ? JSON.parse(fs.readFileSync(relPath, 'utf8')) : {};
const email = String(release.contactEmail || '').trim();
const supportUrl = String(release.supportUrl || '').trim();
if (!email) {
  if (draft) warn.push('문의 이메일 없음(--draft) — 제출 전 store/release.json의 contactEmail을 채우세요');
  else fail('store/release.json의 contactEmail이 비어 있습니다 — 개인정보 처리방침에 들어갈 문의 이메일을 적으세요');
} else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('contactEmail 형식이 이메일이 아닙니다: ' + email);
if (supportUrl && !/^(https:\/\/|mailto:)/.test(supportUrl)) fail('supportUrl은 https:// 또는 mailto: 로 시작해야 합니다');

// ---- 복사 ----
fs.rmSync(OUT, { recursive: true, force: true });
for (const rel of FILES) {
  const src = path.join(ROOT, rel);
  if (!fs.existsSync(src)) {
    fail('파일 없음: ' + rel);
    continue;
  }
  const dst = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

// ---- manifest ----
const mPath = path.join(OUT, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
manifest.permissions = (manifest.permissions || []).filter((p) => !DEV_ONLY_PERMISSIONS.includes(p));
fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2) + '\n');

if (!/^\d+(\.\d+){0,3}$/.test(manifest.version || '')) fail('manifest version 형식 오류: ' + manifest.version);
if ([...(manifest.name || '')].length > 75) fail('이름이 75자를 넘습니다');
if ([...(manifest.description || '')].length > 132) fail('설명이 132자를 넘습니다(웹스토어 제한)');
if (manifest.short_name && [...manifest.short_name].length > 12) warn.push('short_name이 12자를 넘으면 잘려 보일 수 있습니다');

// ---- 자리표시자 채우기 ----
const sub = (rel, from, to) => {
  const p = path.join(OUT, rel);
  if (!fs.existsSync(p)) return;
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').split(from).join(to));
};
if (email) sub('privacy.html', '{{CONTACT_EMAIL}}', email.replace(/[<>&"]/g, ''));
if (supportUrl) sub('src/config.js', "NCS.SUPPORT_URL = '';", `NCS.SUPPORT_URL = ${JSON.stringify(supportUrl)};`);

// ---- 참조 파일 검사 ----
const exists = (rel) => fs.existsSync(path.join(OUT, rel));
const refs = new Set();
if (manifest.background && manifest.background.service_worker) refs.add(manifest.background.service_worker);
for (const cs of manifest.content_scripts || []) [...(cs.js || []), ...(cs.css || [])].forEach((f) => refs.add(f));
if (manifest.options_page) refs.add(manifest.options_page);
if (manifest.action && manifest.action.default_popup) refs.add(manifest.action.default_popup);
Object.values(manifest.icons || {}).forEach((f) => refs.add(f));
// 백그라운드가 만드는 오프스크린 문서, importScripts
const bgSrc = fs.readFileSync(path.join(OUT, manifest.background.service_worker), 'utf8');
for (const m of bgSrc.matchAll(/url:\s*'([^']+\.html)'/g)) refs.add(m[1]);
for (const m of bgSrc.matchAll(/importScripts\(([^)]*)\)/g))
  for (const f of m[1].matchAll(/'([^']+)'/g)) refs.add(path.posix.join(path.posix.dirname(manifest.background.service_worker), f[1]));
// HTML이 불러오는 파일
for (const rel of FILES.filter((f) => f.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(OUT, rel), 'utf8');
  for (const m of html.matchAll(/(?:src|href)="([^"#?]+)"/g)) {
    const u = m[1];
    if (/^(https?:|mailto:|chrome:|data:)/.test(u)) {
      if (/<script[^>]+src="https?:/i.test(html)) fail(`${rel}: 원격 스크립트 금지(MV3)`);
      continue;
    }
    refs.add(path.posix.join(path.posix.dirname(rel), u));
  }
}
for (const r of refs) if (!exists(r)) fail('참조한 파일이 패키지에 없음: ' + r);

// ---- 코드 검사 ----
for (const rel of FILES.filter((f) => /\.(js|html)$/.test(f))) {
  const t = fs.readFileSync(path.join(OUT, rel), 'utf8');
  if (/\beval\s*\(|new Function\s*\(/.test(t)) fail(`${rel}: eval/new Function 사용`);
  if (/\{\{[A-Z_]+\}\}/.test(t) && !(draft && rel === 'privacy.html')) fail(`${rel}: 채우지 않은 자리표시자 ${t.match(/\{\{[A-Z_]+\}\}/)[0]}`);
}

// ---- 아이콘 크기(PNG 헤더) ----
for (const [size, rel] of Object.entries(manifest.icons || {})) {
  const buf = fs.readFileSync(path.join(OUT, rel));
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
  if (w !== Number(size) || h !== Number(size)) fail(`${rel}: ${w}x${h} (기대 ${size}x${size})`);
}

if (errors.length) {
  console.error('빌드 실패:\n  - ' + errors.join('\n  - '));
  process.exit(1);
}

// ---- 압축 ----
const zipName = `clean-search-${manifest.version}${draft ? '-draft' : ''}.zip`;
const zipPath = path.join(DIST, zipName);
fs.rmSync(zipPath, { force: true });
try {
  execFileSync('zip', ['-r', '-X', '-q', zipPath, '.'], { cwd: OUT });
} catch (e) {
  console.error('zip 명령을 찾지 못했습니다 — dist/store 폴더를 직접 압축해 올려도 됩니다(manifest.json이 최상위에 오게)');
  process.exit(1);
}
const kb = (fs.statSync(zipPath).size / 1024).toFixed(0);
console.log(`완료: ${path.relative(ROOT, zipPath) || zipPath} (${kb}KB, 파일 ${FILES.length}개)`);
console.log(`  이름: ${manifest.name}`);
console.log(`  버전: ${manifest.version} · 권한: ${manifest.permissions.join(', ')}`);
console.log(`  호스트: ${(manifest.host_permissions || []).join(', ')}`);
if (warn.length) console.log('주의:\n  - ' + warn.join('\n  - '));
