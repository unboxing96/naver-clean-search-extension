/* 네이티브 호스트(feedback_sink.js) 검증 — 길이 프리픽스 프로토콜로 파일 기록 확인 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SINK = path.join(__dirname, '..', '..', 'tools', 'feedback_sink.js');
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'ncs-sink-'));

let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};

const payload = {
  exportedAt: new Date().toISOString(),
  logicVersion: 7,
  count: 2,
  feedback: [
    { blogId: 'a', logNo: '1', label: 'ai', at: 1 },
    { blogId: 'b', logNo: '2', label: 'good', at: 2 },
  ],
};

const child = spawn(process.execPath, [SINK], { env: { ...process.env, NCS_SINK_OUT: OUT } });
const body = Buffer.from(JSON.stringify(payload), 'utf8');
const head = Buffer.alloc(4);
head.writeUInt32LE(body.length, 0);
child.stdin.write(Buffer.concat([head, body]));

let out = Buffer.alloc(0);
child.stdout.on('data', (d) => (out = Buffer.concat([out, d])));
child.on('close', () => {
  try {
    const len = out.readUInt32LE(0);
    const resp = JSON.parse(out.slice(4, 4 + len).toString('utf8'));
    t('응답 ok', resp.ok === true && resp.count === 2);
    const file = path.join(OUT, 'feedback-latest.json');
    t('파일 기록됨', fs.existsSync(file));
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    t('내용 일치', saved.count === 2 && saved.feedback.length === 2 && saved.feedback[1].label === 'good');
  } catch (e) {
    t('프로토콜 처리', false);
    console.error(e);
  }
  fs.rmSync(OUT, { recursive: true, force: true });
  console.log(fail ? `\n${fail}건 실패` : '\n네이티브 호스트 테스트 통과');
  process.exit(fail ? 1 : 0);
});
