/* 피드백 UI 스모크 — jsdom에서 content.js 로드, 칩 부착·클릭 토글·재렌더 복구 검증 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SRC = path.join(__dirname, '..', '..', 'src');
const dom = new JSDOM(
  `<!doctype html><html><body>
    <ul>
      <li><a href="https://blog.naver.com/testblog/223000000001">테스트 블로그 글 제목</a>
          <p>본문 미리보기</p></li>
    </ul>
  </body></html>`,
  { url: 'https://search.naver.com/search.naver?query=%ED%85%8C%EC%8A%A4%ED%8A%B8', runScripts: 'outside-only' }
);
const w = dom.window;

let fail = 0;
const t = (name, cond) => {
  console.log((cond ? '  ok ' : '  FAIL ') + name);
  if (!cond) fail++;
};

(async () => {
  for (const f of ['config.js', 'scoring.js', 'parse.js', 'content.js']) {
    w.eval(fs.readFileSync(path.join(SRC, f), 'utf8'));
  }
  await w.__ncs.ready;
  await new Promise((r) => setTimeout(r, 50));

  const chips = w.document.querySelector('.ncs-fb');
  t('피드백 칩 부착됨', !!chips);
  const btns = chips ? chips.querySelectorAll('.ncs-fb-btn') : [];
  t('버튼 3개 (숨기기/괜찮은 글/블로그 차단)', btns.length === 3);
  t('버튼 문구', [...btns].map((b) => b.textContent).join('|') === '숨기기|괜찮은 글|블로그 차단');
  t('호스트 클래스 부여', !!w.document.querySelector('.ncs-fb-host'));
  t('버튼이 data-ncs-ui 내부(재스캔 제외 대상)', chips && chips.getAttribute('data-ncs-ui') === '1');

  // 클릭 → 선택 표시
  const hideBtn = chips.querySelector('.ncs-fb-hide');
  hideBtn.dispatchEvent(new w.Event('click', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  t('숨기기 클릭 시 선택 상태(.ncs-on, aria-checked — 메뉴 항목)', hideBtn.classList.contains('ncs-on') && hideBtn.getAttribute('aria-checked') === 'true');

  // 다른 라벨로 변경
  const goodBtn = chips.querySelector('.ncs-fb-good');
  goodBtn.dispatchEvent(new w.Event('click', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  t('괜찮은 글로 변경 시 숨기기 해제', !hideBtn.classList.contains('ncs-on') && goodBtn.classList.contains('ncs-on'));

  // 재클릭 = 취소
  goodBtn.dispatchEvent(new w.Event('click', { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 20));
  t('재클릭 시 취소', !goodBtn.classList.contains('ncs-on'));

  // --- 재렌더 복구 시나리오 1: 네이버가 칩만 지운 경우 ---
  chips.remove();
  await new Promise((r) => setTimeout(r, 400)); // MutationObserver 디바운스(250ms) 대기
  const chips2 = w.document.querySelector('.ncs-fb');
  t('칩 삭제 후 자동 재부착', !!chips2);

  // --- 재렌더 복구 시나리오 2: 카드 컨테이너째 교체된 경우 ---
  const oldLi = w.document.querySelector('li');
  const newLi = w.document.createElement('li');
  newLi.innerHTML =
    '<a href="https://blog.naver.com/testblog/223000000001">테스트 블로그 글 제목</a><p>재렌더된 본문</p>';
  oldLi.replaceWith(newLi);
  await new Promise((r) => setTimeout(r, 400));
  t('컨테이너 교체 후 새 카드에 칩 재부착', !!newLi.querySelector(':scope > .ncs-fb'));

  console.log(fail ? `\n${fail}건 실패` : '\n스모크 통과');
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('스모크 오류:', e);
  process.exit(1);
});
