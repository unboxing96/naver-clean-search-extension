/* 네이버 클린 검색 — 블로그 본문/RSS 파서 (순수 함수, DOMParser 필요)
 * service worker에는 DOMParser가 없으므로 이 파일은 content script/테스트에서만 사용한다.
 */
(function (root) {
  'use strict';
  const NCS = (root.NCS = root.NCS || {});

  function parseHtml(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  // 스마트에디터 세대별 본문 컨테이너 후보(위에서부터 우선)
  const POST_CONTAINERS = [
    '.se-main-container',   // SmartEditor ONE (대부분의 최신 글)
    '#viewTypeSelector',    // 모바일 구형
    '.post_ct',             // 모바일 구형
    '#postViewArea',        // 데스크톱 구형
    '.se_component_wrap',   // SmartEditor 2
    '#post-view',
  ];

  /**
   * 블로그 글 HTML → { text, imageCount, title, imgSrcs, linkHrefs }
   * - text에는 본문 컨테이너 밖의 플랫폼 고지 배너(.se-line-banner — 쇼핑커넥트
   *   수수료 고지 등)를 뒤에 덧붙인다(협찬 판정 문구가 거기에만 있는 경우가 있음).
   * - imgSrcs/linkHrefs는 본문 내 이미지·링크 주소(체험단 배너/제휴 링크 판정용).
   */
  NCS.extractPost = function extractPost(html) {
    const doc = parseHtml(html);
    let node = null;
    for (const sel of POST_CONTAINERS) {
      node = doc.querySelector(sel);
      if (node) break;
    }
    if (!node) node = doc.body || doc.documentElement;

    const clone = node.cloneNode(true);
    clone.querySelectorAll('script,style,noscript').forEach((e) => e.remove());
    let text = (clone.textContent || '')
      .replace(/\u200b/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    let banner = '';
    doc.querySelectorAll('.se-line-banner, .se-shopping-connect-line-banner').forEach((b) => {
      const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && !banner.includes(t)) banner += (banner ? ' ' : '') + t;
    });
    if (banner) text = text ? text + ' ' + banner : banner;

    const imageCount = node.querySelectorAll('img').length;

    const imgSrcs = [];
    node.querySelectorAll('img').forEach((img) => {
      if (imgSrcs.length >= 150) return;
      const src = img.getAttribute('data-lazy-src') || img.getAttribute('src') || '';
      if (src) imgSrcs.push(src);
    });

    const linkHrefs = [];
    node.querySelectorAll('a[href]').forEach((a) => {
      if (linkHrefs.length >= 300) return;
      const href = a.getAttribute('href') || '';
      if (href && href[0] !== '#' && !/^javascript:/i.test(href)) linkHrefs.push(href);
    });

    const og = doc.querySelector('meta[property="og:title"]');
    const title = (og && og.getAttribute('content')) || doc.title || '';

    return { text, imageCount, title: title.trim(), imgSrcs, linkHrefs };
  };

  /**
   * RSS XML → [{ title, category, pubDate: Date }]
   * 파싱 실패 시 null.
   */
  NCS.parseRss = function parseRss(xml) {
    if (!xml) return null;
    let doc;
    try {
      doc = new DOMParser().parseFromString(xml, 'text/xml');
    } catch (e) {
      return null;
    }
    if (!doc || doc.querySelector('parsererror')) return null;
    const items = Array.from(doc.querySelectorAll('item'))
      .map((it) => {
        const q = (sel) => {
          const el = it.querySelector(sel);
          return el && el.textContent ? el.textContent.trim() : '';
        };
        return { title: q('title'), category: q('category'), pubDate: new Date(q('pubDate')) };
      })
      .filter((i) => !isNaN(i.pubDate.getTime()));
    return items.length ? items : null;
  };

  /**
   * RSS 아이템 → 글 공장(콘텐츠 팜) 신호 통계
   * { postsPerDay, categoryCount, sample } 또는 표본 부족 시 null.
   */
  NCS.rssStats = function rssStats(items) {
    if (!items || items.length < 5) return null;
    const times = items.map((i) => i.pubDate.getTime()).sort((a, b) => b - a);
    const spanDays = Math.max((times[0] - times[times.length - 1]) / 86400000, 0.5);
    const postsPerDay = items.length / spanDays;
    const cats = new Set(items.map((i) => i.category).filter(Boolean));
    return {
      postsPerDay: Math.round(postsPerDay * 100) / 100,
      categoryCount: cats.size,
      sample: items.length,
    };
  };
})(typeof self !== 'undefined' ? self : globalThis);
