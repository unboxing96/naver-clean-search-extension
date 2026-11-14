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

  // 플랫폼 자동 생성 컴포넌트(작성자 문장이 아님): 링크 카드, 지도, 쇼핑 카드, 자료, 임베드, 동영상
  const NON_AUTHOR_COMPONENTS =
    '.se-oglink, .se-placesMap, .se-map, .se-shopping, .se-material, .se-oembed, .se-video, ' +
    '.se-module-oglink, .se-module-map-text, .checkin_button_wrap';

  const OGLINK_COMPONENTS = '.se-oglink, .se-module-oglink';

  /**
   * 블로그 글 HTML → { text, bodyText, imageCount, title, imgSrcs, linkHrefs }
   * - bodyText: text에서 플랫폼 자동 생성 컴포넌트 텍스트를 뺀 작성자 본문(문체 판정용)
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
    const norm = (s) => (s || '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
    let text = norm(clone.textContent);

    // \uc791\uc131\uc790 \ubcf8\ubb38\ub9cc(\ubb38\uccb4 \ubd84\uc11d\uc6a9): \ub9c1\ud06c \uce74\ub4dc\u00b7\uc9c0\ub3c4\u00b7\uc0c1\ud488 \uce74\ub4dc\u00b7\uc784\ubca0\ub4dc\ucc98\ub7fc \ud50c\ub7ab\ud3fc\uc774 \uc790\ub3d9\uc73c\ub85c
    // \ucc44\uc6b0\ub294 \ucef4\ud3ec\ub10c\ud2b8 \ud14d\uc2a4\ud2b8\ub294 \uc791\uc131\uc790\uc758 \uae00\uc774 \uc544\ub2c8\ubbc0\ub85c \ube80\ub2e4("\ub364..." \uc694\uc57d \ub9d0\uc904\uc784, \uc8fc\uc18c,
    // "\uc774 \ube14\ub85c\uadf8\uc758 \uccb4\ud06c\uc778" \uac19\uc740 \ubc84\ud2bc \ubb38\uad6c\uac00 \ubb38\uccb4 \uc2e0\ud638\ub97c \uc624\uc5fc\uc2dc\ud0a4\ub294 \uac83\uc744 \ubc29\uc9c0).
    // 협찬 문구 판정용(spText): 블로그 글 링크 카드(다른 글 미리보기)의 요약 텍스트만 뺀다 —
    // 내 다른 글 카드 요약에 "쿠팡 파트너스 … 수수료" 고지가 들어 있어 이 글까지 협찬으로
    // 잡히는 오탐(v9 홀드아웃). 링크 주소(linkHrefs)는 그대로 판정에 쓴다.
    clone.querySelectorAll(OGLINK_COMPONENTS).forEach((e) => {
      // 블로그 글 미리보기 카드만(상품·외부 사이트 카드의 고지·유도 문구는 판정 근거라 유지)
      const a = e.querySelector('a[href]');
      // (클립·동영상 카드는 같은 캠페인의 본인 고지가 담겨 있어 유지 — logNo 주소만 대상)
      if (a && /blog\.naver\.com\/(PostView|[A-Za-z0-9_.-]+\/\d{6,})/i.test(a.getAttribute('href') || '')) e.remove();
    });
    let spText = norm(clone.textContent);
    clone.querySelectorAll(NON_AUTHOR_COMPONENTS).forEach((e) => e.remove());
    const bodyText = norm(clone.textContent);

    let banner = '';
    doc.querySelectorAll('.se-line-banner, .se-shopping-connect-line-banner').forEach((b) => {
      const t = (b.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && !banner.includes(t)) banner += (banner ? ' ' : '') + t;
    });
    if (banner) {
      text = text ? text + ' ' + banner : banner;
      spText = spText ? spText + ' ' + banner : banner;
    }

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

    return { text, bodyText, spText, imageCount, title: title.trim(), imgSrcs, linkHrefs, blog: blogMeta(doc, html) };
  };

  /**
   * v10: 블로그 정체성(본문 밖) — 블로그 이름·닉네임·소개글. 같은 글 HTML에 이미 들어 있다
   * (og:site_name "네이버 블로그 | 이름", naverblog:nickname, 페이지 JSON의 introduction).
   * 업체가 운영하는 블로그는 여기서 스스로 밝히는 경우가 많다(판정은 scoring.js NCS.blogIdentity).
   */
  function blogMeta(doc, html) {
    const meta = (p) => {
      const m = doc.querySelector(`meta[property="${p}"]`);
      return ((m && m.getAttribute('content')) || '').replace(/\s+/g, ' ').trim();
    };
    const name = meta('og:site_name').replace(/^네이버\s?블로그\s*\|\s*/, '').slice(0, 80);
    const nick = meta('naverblog:nickname').slice(0, 40);
    let intro = '';
    const m = /\\?"introduction\\?"\s*:\s*\\?"((?:[^"\\]|\\.){0,600}?)\\?"/.exec(html || '');
    if (m)
      intro = m[1]
        .replace(/\\+u([0-9a-fA-F]{4})/g, (x, c) => String.fromCharCode(parseInt(c, 16)))
        .replace(/\\+[nrt]/g, ' ')
        .replace(/\\+(.)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
    return { name, nick, intro };
  }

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
