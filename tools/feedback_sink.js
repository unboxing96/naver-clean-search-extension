#!/usr/bin/env node
/* 크롬 네이티브 메시징 호스트 — 확장이 보내는 피드백 덤프를 저장소에 기록한다.
 * 프로토콜: stdin으로 4바이트 LE 길이 + JSON 1건, 응답도 동일 형식.
 * 기록 위치: <repo>/test/feedback/feedback-latest.json (원자적 교체)
 * 테스트에서는 NCS_SINK_OUT 환경변수로 출력 디렉터리를 바꿀 수 있다.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const OUT_DIR = process.env.NCS_SINK_OUT || path.join(__dirname, '..', 'test', 'feedback');

function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

function handle(msg) {
  try {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const file = path.join(OUT_DIR, 'feedback-latest.json');
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(msg, null, 1));
    fs.renameSync(tmp, file);
    send({ ok: true, path: file, count: (msg && msg.count) || 0 });
  } catch (e) {
    send({ ok: false, error: String((e && e.message) || e) });
  }
  // sendNativeMessage는 단발 요청 — 응답 후 종료
  process.exit(0);
}

let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  if (buf.length < 4) return;
  const len = buf.readUInt32LE(0);
  if (buf.length < 4 + len) return;
  let msg;
  try {
    msg = JSON.parse(buf.slice(4, 4 + len).toString('utf8'));
  } catch (e) {
    send({ ok: false, error: 'JSON 파싱 실패' });
    process.exit(1);
  }
  handle(msg);
});
process.stdin.on('end', () => process.exit(0));
