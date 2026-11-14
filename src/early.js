/* 네이버 클린 검색 — 첫 화면 전 광고 미리 가리기 스위치 (document_start)
 *
 * 네이버 광고 영역을 content.js(document_idle)가 숨기면 이미 그려진 광고가 사라지면서 결과가 위로
 * 튄다(실측 CLS 0.47). content.css에는 광고 영역을 미리 가리는 규칙이 있지만, 모두
 * html[data-ncs-prehide] 아래에서만 동작한다. 이 스크립트는 아래 세 조건이 모두 참일 때만 그 표지를 단다.
 *   ① 데이터 처리 동의(config.js CONSENT_KEY·CONSENT_VERSION)  ② 사용 켬(enabled)  ③ '네이버 광고' 켬(hideAds)
 * 하나라도 거짓이거나 저장소를 읽지 못하면 아무것도 가리지 않는다(기본값 = 숨기지 않음).
 * 이후 표지의 유지·제거는 content.js가 맡는다(설정·동의 변경 즉시 반영).
 * config.js보다 먼저 실행되므로 동의 키·버전은 여기 따로 적는다 — CONSENT_VERSION을 올리면 같이 올릴 것
 * (test/ui/content_render.js가 두 값이 같은지 확인한다).
 */
(function () {
  'use strict';
  var CONSENT_KEY = 'ncs:consent';
  var CONSENT_VERSION = 1;
  try {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync || !chrome.storage.local) return;
    var root = document.documentElement;
    chrome.storage.sync.get({ enabled: true, hideAds: true }, function (s) {
      if (chrome.runtime.lastError || !s || !s.enabled || !s.hideAds) return;
      chrome.storage.local.get(CONSENT_KEY, function (o) {
        if (chrome.runtime.lastError) return;
        var rec = o && o[CONSENT_KEY];
        if (!(rec && typeof rec === 'object' && rec.v >= CONSENT_VERSION)) return;
        // content.js가 이미 떠서 상태를 정했으면(예: 그 사이 끔) 건드리지 않는다
        if (root.hasAttribute('data-ncs-prehide-owner')) return;
        root.setAttribute('data-ncs-prehide', '');
        root.setAttribute('data-ncs-prehide-has', ''); // :has() 규칙 — content.js가 첫 광고 판별 뒤 걷는다
      });
    });
  } catch (e) {
    /* 확장 컨텍스트 무효화 등 — 가리지 않음 */
  }
})();
