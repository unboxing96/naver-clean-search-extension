/* 네이버 클린 검색 — 오프스크린 파서
 * 백그라운드가 가져온 블로그 본문 HTML·RSS XML을 DOMParser로 파싱해 작은 결과만 돌려준다.
 * 검색 페이지(메인 스레드)에서 파싱하던 것을 확장 전용 프로세스로 옮겨, 검색 화면의
 * 스크롤·입력 반응성과 메모리에 영향을 주지 않는다.
 */
(function () {
  'use strict';
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // 콘텐츠 스크립트→백그라운드 메시지도 이 문서에 전달되므로 대상이 아닌 것은 무시
    if (!msg || msg.target !== 'ncs-offscreen') return;
    if (msg.type === 'NCS_PARSE') {
      try {
        const post = NCS.extractPost(msg.html || '');
        let rssStats = null;
        if (msg.rssXml) {
          const items = NCS.parseRss(msg.rssXml);
          rssStats = items ? NCS.rssStats(items) : null;
        }
        sendResponse({ ok: true, post, rssStats });
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
    }
  });
})();
