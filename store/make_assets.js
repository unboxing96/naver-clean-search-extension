/* 크롬 웹스토어 이미지 생성 — 스크린샷 5장(1280×800), 작은 타일(440×280), 마키(1400×560), 아이콘(128)
 *
 * 사용: node store/make_assets.js   (playwright·sharp 필요: npm i -D playwright sharp)
 * 산출: store/assets/*.png — 24비트 PNG(알파 없음)
 *
 * 원칙
 *  - 검색 결과·블로그 이름·제목은 모두 지어낸 예시(실존 블로거를 '협찬/AI'로 표시하지 않기 위해)
 *  - 네이버 로고·상표 디자인을 쓰지 않는다(무관한 개인 개발 도구)
 *  - 확장 UI는 실제 것을 쓴다: 검색 화면 표시는 src/content.css + content.js와 같은 마크업,
 *    팝업·설정은 실제 popup.html/options.html을 가짜 chrome API로 띄워 캡처
 */
'use strict';
const fs = require('fs');
const path = require('path');
let chromium, sharp;
try {
  ({ chromium } = require('playwright'));
  sharp = require('sharp');
} catch (e) {
  console.error('playwright·sharp가 필요합니다 — 프로젝트 폴더에서 npm i -D playwright sharp 후 다시 실행하세요');
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'assets');
fs.mkdirSync(OUT, { recursive: true });
const FONT = 'file://' + path.join(__dirname, 'src', 'PretendardVariable.woff2');
const CONTENT_CSS = fs.readFileSync(path.join(ROOT, 'src', 'content.css'), 'utf8');
const ICON = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(__dirname, 'src', 'icon.svg')).toString('base64');
const G = '#2f6b4f';

// 아이콘·종류별 아이콘은 content.js의 실제 정의(ICON_PATHS·KIND_ICON)를 그대로 읽어 쓴다
const CONTENT_JS = fs.readFileSync(path.join(ROOT, 'src', 'content.js'), 'utf8');
const ICON_PATHS = Function('return ' + CONTENT_JS.match(/const ICON_PATHS = (\{[\s\S]*?\n  \});/)[1])();
const KIND_ICON = Function('return ' + CONTENT_JS.match(/const KIND_ICON = (\{[^}]*\});/)[1])();
// content.js icon(name)과 같은 마크업
const ico = (name, extra = '') =>
  `<span class="ncs-ico${extra}" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name]}</svg></span>`;

const BASE_CSS = `
@font-face { font-family: 'Pretendard'; src: url('${FONT}') format('woff2'); font-weight: 45 920; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { font-family: 'Pretendard', 'Noto Sans CJK KR', sans-serif; color: #1f2a37; letter-spacing: -0.02em;
       -webkit-font-smoothing: antialiased; word-break: keep-all; }
${CONTENT_CSS}
/* 예시 화면 안에서는 알약을 창 안쪽에 고정, 호버 상태는 정지 화면으로 */
.ncs-pill { position: absolute; left: 16px; bottom: 16px; animation: none; }
.ncs-fb.is-shown { opacity: 1; transform: none; pointer-events: auto; }
.ncs-fb-btn.is-hover { background: var(--ncs-surface-2); color: var(--ncs-ink); }
.is-hovered > .ncs-note-badge { padding-right: 0; }
.is-hovered > :not(.ncs-note):not(.ncs-fb) { opacity: 1; }
`;

// ---------------------------------------------------------------- 예시 검색 결과(지어낸 내용)
const POSTS = {
  ad: { ad: true, title: '△△ 한정식 단체 예약 · 룸 완비', url: 'www.example-hanjeongsik.co.kr', dsc: '가족 모임·상견례 전문. 지금 예약하면 음료 서비스' },
  sponsored: {
    blog: '여행하는 곰돌이',
    title: '바다 보이는 카페 추천! 분위기 최고였던 곳',
    dsc: '통창 너머로 바다가 한가득 보이는 카페에 다녀왔어요. 시그니처 라떼와 디저트까지 맛보고 왔는데요...',
    tone: ['#9fc3d8', '#d6e6ee'],
  },
  affLow: {
    blog: '살림템 리뷰 모음',
    title: '강릉 여행 준비물 총정리 | 캐리어·보조배터리 최저가 추천 TOP7',
    dsc: '여행 준비물을 고를 때는 용량과 무게를 함께 고려하는 것이 좋습니다. 아래 링크에서 최저가를 확인해 보세요...',
    tone: ['#b9c4d6', '#e1e6ee'],
  },
  affGood: {
    blog: '느긋한 주말여행',
    title: '강릉 2박 3일, 묵었던 숙소 셋 솔직 비교 (조식·주차까지)',
    dsc: '첫날 숙소는 바다 뷰가 좋았는데 방음이 아쉬웠어요. 둘째 날 한옥 숙소는 조식이 정말 맛있어서 또 가고 싶...',
    tone: ['#a9c8b8', '#dcebe3'],
  },
  ai1: {
    blog: '생활정보 매거진',
    title: '2026 강릉 맛집 BEST 10 총정리 | 위치·가격·주차 완벽 가이드',
    dsc: '강릉 여행을 계획 중이신가요? 오늘은 꼭 가봐야 할 맛집의 특징과 장점을 자세히 알아보겠습니다...',
    tone: ['#e4c9a6', '#f3e6d4'],
  },
  real1: {
    blog: '주말엔 산책',
    title: '비 오는 날 먹은 장칼국수, 웨이팅 40분 했어요 ㅠㅠ',
    dsc: '친구랑 우산 쓰고 줄 섰는데 앞에 아홉 팀.. 국물 한 입 먹고 기다린 게 하나도 안 아까웠어요!!',
    tone: ['#e7b9a0', '#f4ddd0'],
  },
  ai2: {
    blog: '알뜰정보 창고',
    title: '강릉 여행 필수 코스! 꼭 가봐야 할 맛집의 특징과 장점',
    dsc: '맛집을 고를 때는 위치와 가격을 함께 고려하는 것이 좋습니다. 특히 주말에는 대기 시간이...',
    tone: ['#c9d3a8', '#e7ecd6'],
  },
  real2: {
    blog: '동글이네 식탁',
    title: '부모님 모시고 간 초당순두부 솔직 후기',
    dsc: '아빠가 두부를 좋아하셔서 아침 일찍 갔어요. 순두부 두 그릇이랑 모두부 하나 시켰는데 ㅎㅎ',
    tone: ['#d9cdb8', '#efe8dc'],
  },
  mid: {
    blog: '강릉 한 바퀴',
    title: '중앙시장 먹거리 정리, 닭강정부터 호떡까지',
    dsc: '시장 입구에서부터 먹거리가 가득해요. 이번에는 사람들이 많이 찾는 곳 위주로 정리해 봤습니다...',
    tone: ['#e0b27a', '#f2dcc0'],
  },
};

// 판정 표시 문구 — content.js decide()·sponsorReason()·labelSignals()가 만드는 것과 같은 형식
const V = {
  sponsored: { kind: 'sponsored', msg: '협찬·체험단 글', detail: '체험단 배너' },
  affLow: {
    kind: 'affiliate',
    msg: '제휴 링크 글 + AI·저품질 의심',
    detail: '판매 수수료 고지 / 대량 발행 블로그 · AI 특유 문체(상투적 연결어·권유형 문장) · 경험 표지 없음',
  },
  ai1: { kind: 'slop', msg: 'AI·저품질 의심', detail: '대량 발행 블로그 · AI 특유 문체(상투적 연결어·권유형 문장) · 목록형 SEO 제목(BEST N·총정리 등)' },
  affGood: { kind: 'affiliate', text: '제휴 링크', detail: '숙소·여행 예약 제휴 링크 · 내용은 저품질 신호가 적어 보여 드려요' },
  mid: { kind: 'slop', text: 'AI·저품질 의심', detail: '경험 표지 희박 · 키워드 반복' },
  ai2: { kind: 'slop', text: 'AI·저품질 의심', detail: '생성문 템플릿 구조 · 경험 표지 없음' },
};

// content.js makeFbChips()와 같은 마크업(호버된 정지 화면)
// content.js makeFbChips() — 카드 오른쪽 위 '⋯' 버튼과 열린 메뉴(실제로는 화면 고정 좌표, 여기서는 버튼 아래에 붙여 그림)
const fbChips = (hover) =>
  `<span class="ncs-fb ncs-open" data-ncs-ui="1">` +
  `<button type="button" class="ncs-more" aria-haspopup="menu" aria-expanded="true">${ico('dots')}</button>` +
  `<div class="ncs-menu" role="menu" style="position:absolute;top:28px;right:0">` +
  `<button type="button" class="ncs-fb-btn ncs-fb-hide${hover === 'hide' ? ' is-hover' : ''}" role="menuitemcheckbox">${ico('eyeOff')}숨기기</button>` +
  `<button type="button" class="ncs-fb-btn ncs-fb-good${hover === 'good' ? ' is-hover' : ''}" role="menuitemcheckbox">${ico('check')}괜찮은 글</button>` +
  `<div class="ncs-menu-sep" role="separator"></div>` +
  `<button type="button" class="ncs-fb-btn ncs-fb-block${hover === 'block' ? ' is-hover' : ''}" role="menuitem">${ico('ban')}블로그 차단</button>` +
  (hover ? `<svg class="cursor" width="22" height="26" viewBox="0 0 26 30"><path d="M3 2 L3 24 L9 18 L13 27 L17 25 L13 16 L21 16 Z" fill="#1f2a37" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>` : '') +
  `</div></span>`;

function card(p, opts = {}) {
  if (p.ad) {
    return `<div class="ad"><div class="ad-h"><b>파워링크</b><span>광고</span></div>
      <div class="ad-t">${p.title}</div><div class="ad-u">${p.url}</div><div class="ad-d">${p.dsc}</div></div>`;
  }
  const cls = ['card', 'ncs-fb-host'];
  if (opts.revealed) cls.push('ncs-revealed');
  if (opts.hover) cls.push('is-hovered');
  const note = opts.note || '';
  const tag = opts.tag ? `<span class="tag tag-${opts.tag[0]}">${opts.tag[1]}</span>` : '';
  return `<div class="${cls.join(' ')}">${note}
    <div class="row"><div class="txt"><div class="who"><span class="av" style="background:${p.tone[0]}"></span>${p.blog}<span class="dot">·</span><span class="ago">2일 전</span>${tag}</div>
      <div class="t">${p.title}</div><div class="d">${p.dsc}</div></div>
      <div class="th" style="background:linear-gradient(135deg,${p.tone[0]},${p.tone[1]})"></div></div>${opts.hover ? fbChips(opts.hover) : ''}</div>`;
}
// content.js syncNote() — 숨김 사유 막대('숨긴 글 보기' 중)
const KIND_LABEL = { sponsored: '협찬·체험단', affiliate: '제휴 링크', slop: 'AI·저품질', mine: '내가 숨김', blocked: '차단한 블로그' };
const noteHidden = ({ kind, msg, detail }) =>
  `<div class="ncs-note ncs-note-hidden ncs-k-${kind}" data-ncs-ui="1"><div class="ncs-note-row"><span class="ncs-note-label">${ico(KIND_ICON[kind] || 'eyeOff')}${KIND_LABEL[kind] || '숨긴 글'}</span>` +
  `<span class="ncs-note-msg">${msg}</span><span class="ncs-note-reason">${detail}</span>` +
  `<button type="button" class="ncs-why-btn" aria-expanded="false">자세히</button>` +
  `<span class="ncs-note-acts"><button type="button" class="ncs-note-btn">${ico('check')}괜찮은 글이에요</button></span></div></div>`;
// content.js syncNote() — 배지(표시만)
const noteBadge = ({ kind, text, detail }) =>
  `<div class="ncs-note ncs-note-badge ncs-k-${kind}" data-ncs-ui="1"><div class="ncs-note-row"><span class="ncs-note-label">${ico(KIND_ICON[kind] || 'alert')}${text}</span>` +
  (detail ? `<span class="ncs-note-reason">${detail}</span>` : '') +
  `<button type="button" class="ncs-why-btn" aria-expanded="false">자세히</button></div></div>`;
// content.js ensurePill()/updatePill()
const pill = (n, reveal) =>
  `<div class="ncs-pill" data-ncs-ui="1" role="status">${ico('shield', ' ncs-pill-logo')}<span class="ncs-pill-text">글 ${n}건 숨김</span>` +
  `<button type="button" class="ncs-pill-btn" aria-pressed="${reveal ? 'true' : 'false'}">${reveal ? '다시 숨기기' : '보기'}</button>` +
  `<button type="button" class="ncs-pill-x" aria-label="이 페이지에서 닫기">${ico('close')}</button></div>`;

const SERP_CSS = `
.win { position: relative; background: #fff; border-radius: 14px; overflow: hidden;
       box-shadow: 0 1px 0 rgba(0,0,0,.04), 0 18px 50px rgba(18,40,30,.18); border: 1px solid #e3e7ea; }
.bar { height: 40px; background: #f3f5f6; border-bottom: 1px solid #e6e9ec; display: flex; align-items: center; gap: 7px; padding: 0 14px; }
.bar i { width: 11px; height: 11px; border-radius: 50%; background: #d9dde1; display: inline-block; }
.bar .addr { margin-left: 14px; flex: 1; height: 24px; border-radius: 12px; background: #fff; border: 1px solid #e3e7ea;
             font-size: 12px; color: #8a949e; display: flex; align-items: center; padding: 0 12px; }
.page { padding: 18px 22px 70px; }
.q { display: flex; align-items: center; gap: 10px; height: 42px; border: 2px solid #c9d6cf; border-radius: 21px; padding: 0 16px;
     font-size: 16px; font-weight: 600; width: 72%; margin-bottom: 14px; }
.q svg { flex: none; }
.sec { font-size: 15px; font-weight: 800; margin: 4px 0 8px; }
.card { padding: 12px 4px 12px; border-bottom: 1px solid #eef0f2; }
.card.ncs-revealed { margin: 8px 0; }
.row { display: flex; gap: 14px; align-items: flex-start; }
.txt { flex: 1; min-width: 0; }
.who { font-size: 12px; color: #6b7580; display: flex; align-items: center; gap: 5px; height: 18px; }
.av { width: 16px; height: 16px; border-radius: 50%; display: inline-block; }
.dot, .ago { color: #a0a8b0; }
.t { font-size: 16px; font-weight: 700; color: #1a4fb5; margin: 3px 0 3px; line-height: 1.35;
     white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.d { font-size: 13px; color: #4a5561; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.th { flex: none; width: 88px; height: 66px; border-radius: 8px; }
.ad { border: 1px solid #eef0f2; border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; background: #fbfbfc; }
.ad-h { font-size: 12px; display: flex; gap: 6px; align-items: center; color: #6b7580; }
.ad-h b { color: #1f2a37; }
.ad-h span { border: 1px solid #c8ced4; border-radius: 3px; padding: 0 4px; font-size: 10px; }
.ad-t { font-size: 15px; font-weight: 700; color: #1a4fb5; margin-top: 4px; }
.ad-u { font-size: 12px; color: #2f7d4f; }
.ad-d { font-size: 12.5px; color: #4a5561; }
.tag { margin-left: auto; font-size: 11px; font-weight: 800; padding: 1px 8px; border-radius: 10px; }
.tag-bad { background: #fdecea; color: #b3261e; }
.tag-good { background: #e6f4ea; color: #1e6b3a; }
.ncs-fb .cursor { position: absolute; left: 44px; top: 18px; pointer-events: none; }
`;

function serp(inner, { query = '강릉 맛집', pillHtml = '', height = 640 } = {}) {
  return `<div class="win" style="height:${height}px">
    <div class="bar"><i></i><i></i><i></i><div class="addr">🔒 검색 결과 — ${query}</div></div>
    <div class="page">
      <div class="q"><svg width="18" height="18" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7" fill="none" stroke="#6b7580" stroke-width="2.4"/><path d="M15.5 15.5L21 21" stroke="#6b7580" stroke-width="2.4" stroke-linecap="round"/></svg>${query}</div>
      <div class="sec">블로그</div>
      ${inner}
    </div>${pillHtml}</div>`;
}

// ---------------------------------------------------------------- 장면 틀
function scene({ title, sub, bullets = [], visual, visualW = 700, bg = '#eef4f1', step }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}${SERP_CSS}
  body { width: 1280px; height: 800px; overflow: hidden; background: ${bg}; }
  .wrap { position: relative; width: 1280px; height: 800px; display: flex; align-items: center; gap: 44px; padding: 0 56px 0 72px; }
  .copy { flex: 1; min-width: 0; }
  .brand { display: flex; align-items: center; gap: 10px; font-size: 18px; font-weight: 700; color: ${G}; margin-bottom: 26px; }
  .brand img { width: 34px; height: 34px; }
  .step { font-size: 15px; font-weight: 800; color: ${G}; background: #fff; border: 1.5px solid #cfe0d6; border-radius: 20px; padding: 3px 12px; display: inline-block; margin-bottom: 16px; }
  h1 { font-size: 46px; line-height: 1.22; margin: 0 0 18px; font-weight: 800; letter-spacing: -0.035em; }
  h1 em { font-style: normal; color: ${G}; }
  .sub { font-size: 20px; line-height: 1.55; color: #4a5561; margin: 0 0 26px; }
  ul { list-style: none; padding: 0; margin: 0; }
  li.b { display: flex; gap: 10px; align-items: flex-start; font-size: 18px; line-height: 1.5; margin: 0 0 12px; color: #2a3440; }
  li.b::before { content: ""; flex: none; width: 22px; height: 22px; margin-top: 2px; border-radius: 50%;
                 background: ${G} url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M6 12.5l4 4 8-9' fill='none' stroke='white' stroke-width='2.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center/16px no-repeat; }
  .vis { flex: none; width: ${visualW}px; position: relative; }
  .nw { white-space: nowrap; }
  </style></head><body><div class="wrap">
    <div class="copy">
      <div class="brand"><img src="${ICON}">클린 검색</div>
      ${step ? `<div class="step">${step}</div>` : ''}
      <h1>${title}</h1>
      ${sub ? `<p class="sub">${sub}</p>` : ''}
      <ul>${bullets.map((b) => `<li class="b">${b}</li>`).join('')}</ul>
    </div>
    <div class="vis">${visual}</div>
  </div></body></html>`;
}

// ---------------------------------------------------------------- 확장 페이지 캡처(가짜 chrome API)
const STUB = (data) => `
window.__stubData = ${JSON.stringify(data)};
window.chrome = {
  runtime: { id: 'stub', lastError: undefined, getManifest: () => ({ version: '1.0.0' }), openOptionsPage() {}, sendMessage(m, cb) { cb && cb({ ok: true }); } },
  storage: {
    sync: { get: (d, cb) => cb(Object.assign({}, d, window.__stubData.sync || {})), set: (o, cb) => cb && cb() },
    local: {
      get: (k, cb) => {
        if (k === null) return cb(window.__stubData.localAll || {});
        const src = window.__stubData.local || {};
        const out = {};
        for (const key of Array.isArray(k) ? k : [k]) if (key in src) out[key] = src[key];
        cb(out);
      },
      set: (o, cb) => cb && cb(), remove: (k, cb) => cb && cb(),
      getBytesInUse: (k, cb) => cb(1.3 * 1048576),
    },
    onChanged: { addListener() {} },
  },
  tabs: {
    query: (q, cb) => cb([{ id: 7, url: 'https://search.naver.com/search.naver?query=x' }]),
    get: (id, cb) => cb({ id, url: 'https://search.naver.com/search.naver?query=x' }),
    sendMessage: (id, msg, cb) => cb && cb(msg.type === 'NCS_GET_TAB_STATS' ? window.__stubData.tab : { ok: true }),
    create() {},
  },
};`;

const FONT_OVERRIDE = `@font-face { font-family: 'Pretendard'; src: url('${FONT}') format('woff2'); font-weight: 45 920; }
body, button, input, select, textarea { font-family: 'Pretendard', sans-serif !important; }`;

async function captureExtPage(browser, file, stubData, { width, height, clipSel = false, scale = 2 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  await page.addInitScript(STUB(stubData));
  await page.goto('file://' + path.join(ROOT, file));
  await page.addStyleTag({ content: FONT_OVERRIDE });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  let clip;
  if (clipSel) {
    // 설정 화면: 본문 칼럼의 위쪽(머리말·통계·걸러낼 항목)만 — 600:760 비율
    clip = await page.evaluate(() => {
      const main = document.querySelector('main') || document.body.firstElementChild;
      const r = main.getBoundingClientRect();
      const x = Math.max(0, r.left - 20);
      const w = Math.min(document.documentElement.clientWidth - x, r.width + 40);
      const y = Math.max(0, r.top - 4);
      const maxBottom = y + (w * 740) / 600;
      // 카드가 중간에 잘리지 않게: 한도 안에서 마지막으로 끝나는 넓은 카드의 아래까지
      let bottom = y + 200;
      for (const el of main.querySelectorAll('*')) {
        const b = el.getBoundingClientRect();
        if (b.width < r.width * 0.8 || b.height < 40 || !parseFloat(getComputedStyle(el).borderTopLeftRadius)) continue;
        if (b.bottom <= maxBottom && b.bottom > bottom) bottom = b.bottom;
      }
      return { x, y, width: w, height: Math.ceil(bottom + 8 - y) };
    });
    await page.setViewportSize({ width, height: Math.ceil(clip.y + clip.height) });
  } else {
    // 잘림·빈 여백 없이 실제 내용 높이만큼
    const h = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().height));
    await page.setViewportSize({ width, height: h });
    clip = { x: 0, y: 0, width, height: h };
  }
  const buf = await page.screenshot({ clip });
  await ctx.close();
  return { src: 'data:image/png;base64,' + buf.toString('base64'), w: clip.width, h: clip.height };
}

async function renderHtml(browser, html, width, height, file) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(200);
  const buf = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
  await ctx.close();
  // 2배로 그려 선명하게 → 정확한 크기로 줄이고 알파 제거(웹스토어: 24비트 PNG)
  await sharp(buf).resize(width, height, { kernel: 'lanczos3' }).flatten({ background: '#ffffff' }).png().toFile(path.join(OUT, file));
  console.log('  ' + file);
}

(async () => {
  const browser = await chromium.launch(process.env.NCS_CHROME ? { executablePath: process.env.NCS_CHROME } : {});

  // 팝업·설정 실제 화면 캡처용 데이터(지어낸 글)
  const tabItems = [
    { id: 1, key: 'a/1', kind: 'sponsored', title: POSTS.sponsored.title, blogId: 'bear_trip', logNo: '1', msg: V.sponsored.msg, detail: V.sponsored.detail, fb: null },
    { id: 2, key: 'b/2', kind: 'affiliate', title: POSTS.affLow.title, blogId: 'living_picks', logNo: '2', msg: V.affLow.msg, detail: V.affLow.detail, fb: null },
    { id: 3, key: 'c/3', kind: 'slop', title: POSTS.ai1.title, blogId: 'info_mag', logNo: '3', msg: V.ai1.msg, detail: V.ai1.detail, fb: null },
  ];
  const stub = {
    sync: {},
    local: {
      'ncs:stats': { ads: 1830, sponsored: 412, affiliate: 268, slop: 736, mine: 21, blocked: 9, badged: 388, checked: 2957 },
      'ncs:consent': { v: 1e9, at: 1 }, // 동의한 뒤의 화면을 찍는다
    },
    localAll: { 'ncsfb:x/1': { label: 'good' }, 'ncsfb:x/2': { label: 'hide' } },
    tab: {
      ok: true, enabled: true, reveal: false, pending: 0,
      stats: { ads: 1, sponsored: 1, affiliate: 1, slop: 1, mine: 0, blocked: 0, badged: 2, checked: 9 },
      items: tabItems,
    },
  };
  const popup = await captureExtPage(browser, 'popup.html', stub, { width: 360, height: 900 });
  const options = await captureExtPage(browser, 'options.html', stub, { width: 760, height: 1000, clipSel: true });

  // 1) 전·후
  const before = serp(
    [
      card(POSTS.ad),
      card(POSTS.sponsored, { tag: ['bad', '협찬·체험단'] }),
      card(POSTS.affLow, { tag: ['bad', '제휴 링크'] }),
      card(POSTS.ai1, { tag: ['bad', 'AI·저품질'] }),
      card(POSTS.real1, { tag: ['good', '진짜 후기'] }),
    ].join(''),
    { height: 690 }
  );
  const after = serp(
    [
      card(POSTS.real1),
      card(POSTS.affGood, { note: noteBadge(V.affGood) }),
      card(POSTS.real2),
      card(POSTS.mid, { note: noteBadge(V.mid) }),
    ].join(''),
    { height: 690, pillHtml: pill(3) }
  );
  await renderHtml(
    browser,
    `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}${SERP_CSS}
      body { width: 1280px; height: 800px; overflow: hidden; background: #eef4f1; }
      .top { padding: 30px 64px 0; }
      .r1 { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
      .brand { display: flex; align-items: center; gap: 10px; font-size: 18px; font-weight: 700; color: ${G}; }
      .brand img { width: 32px; height: 32px; }
      h1 { font-size: 42px; line-height: 1.2; margin: 0; font-weight: 800; letter-spacing: -0.035em; }
      h1 em { font-style: normal; color: ${G}; }
      .pts { display: flex; gap: 8px; }
      .pts span { font-size: 15px; font-weight: 700; color: ${G}; background: #fff; border: 1.5px solid #cfe0d6; border-radius: 20px; padding: 5px 14px; }
      .panels { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; padding: 18px 64px 0; }
      .lab { font-weight: 800; font-size: 17px; margin: 0 0 8px 4px; }
      .z { zoom: .88; }
    </style></head><body>
      <div class="top"><div class="r1"><div class="brand"><img src="${ICON}">클린 검색</div>
        <div class="pts"><span>네이버 광고</span><span>협찬·체험단</span><span>제휴 링크</span><span>AI·저품질</span></div></div>
        <h1>광고·협찬·저품질 글은 숨기고, <em>진짜 후기</em>만</h1></div>
      <div class="panels">
        <div><div class="lab" style="color:#8a3b34">설치 전</div><div class="z">${before}</div></div>
        <div><div class="lab" style="color:${G}">설치 후</div><div class="z">${after}</div></div>
      </div></body></html>`,
    1280, 800, 'screenshot-1.png'
  );

  // 2) 숨긴 글 이유와 함께 보기
  const revealed = serp(
    [
      card(POSTS.real1),
      card(POSTS.sponsored, { revealed: true, note: noteHidden(V.sponsored) }),
      card(POSTS.affLow, { revealed: true, note: noteHidden(V.affLow) }),
      card(POSTS.ai1, { revealed: true, note: noteHidden(V.ai1) }),
    ].join(''),
    { height: 750, pillHtml: pill(3, true) }
  );
  await renderHtml(
    browser,
    scene({
      step: '숨긴 글 확인',
      title: '왜 숨겼는지<br><em>이유까지</em> 보여 줘요',
      sub: '왼쪽 아래 ‘보기’를 누르면 숨긴 글이 흐리게 다시 나타나요.',
      bullets: ['체험단 배너·판매 수수료 고지 등 근거 표시', '대량 발행·AI 특유 문체 등 판정 근거 표시', '잘못 숨겼다면 ‘괜찮은 글이에요’ 한 번'],
      visualW: 700,
      visual: revealed,
    }),
    1280, 800, 'screenshot-2.png'
  );

  // 3) 팝업
  const popupW = 360;
  const popupH = Math.round((popup.h * popupW) / popup.w);
  const popupScale = Math.min(1, 720 / popupH);
  await renderHtml(
    browser,
    scene({
      step: '확장 아이콘',
      title: '숨긴 글과 설정을<br><em>한눈에</em>',
      sub: '이 페이지에서 무엇을 왜 숨겼는지, 아이콘 하나로 확인해요.',
      bullets: ['광고·협찬·제휴 링크·AI·저품질 따로 켜고 끄기', '필터 강도 약하게·보통·강하게', '바꾸면 새로고침 없이 바로 적용'],
      visualW: 440,
      visual: `<img src="${popup.src}" style="width:${Math.round(popupW * popupScale)}px;display:block;margin:0 auto;border-radius:14px;box-shadow:0 18px 50px rgba(18,40,30,.22);border:1px solid #e3e7ea">`,
    }),
    1280, 800, 'screenshot-3.png'
  );

  // 4) 표시 배지 + 버튼 하나로 조절
  const control = serp(
    [
      card(POSTS.real2),
      card(POSTS.ai2, { hover: 'hide', note: noteBadge(V.ai2) }),
      card(POSTS.affGood, { note: noteBadge(V.affGood) }),
      card(POSTS.real1),
    ].join(''),
    { height: 640 }
  );
  await renderHtml(
    browser,
    scene({
      step: '내 마음대로',
      title: '거슬리는 글은<br><em>⋯ 메뉴</em>에서 바로',
      sub: '괜찮은 제휴 후기엔 <span class="nw">‘제휴 링크’</span>, 애매한 글엔 <span class="nw">‘AI·저품질 의심’</span> 표시만 달아요.',
      bullets: ['숨기기: 이 글 바로 숨기기', '괜찮은 글: 앞으로 계속 보이기', '블로그 차단: 이 블로그 글 모두 숨기기'],
      visualW: 700,
      visual: control,
    }),
    1280, 800, 'screenshot-4.png'
  );

  // 5) 개인정보·설정
  await renderHtml(
    browser,
    scene({
      step: '안심하고 쓰세요',
      title: '판정은 전부<br><em>내 브라우저 안</em>에서',
      sub: '검색어와 기록을 어디에도 보내지 않아요.',
      bullets: ['개발자 서버·분석 도구·광고 없음', '로그인 정보 없이 공개 글만 확인', '걸러낼 항목은 설정에서 하나씩'],
      visualW: 640,
      visual: `<img src="${options.src}" style="width:600px;display:block;margin-left:auto;border-radius:14px;box-shadow:0 18px 50px rgba(18,40,30,.2);border:1px solid #e3e7ea">`,
    }),
    1280, 800, 'screenshot-5.png'
  );

  // 작은 프로모션 타일 440×280
  await renderHtml(
    browser,
    `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
      body { width: 440px; height: 280px; overflow: hidden; background: linear-gradient(140deg, #2f6b4f 0%, #1f4d38 100%); color: #fff; }
      .w { padding: 32px 30px 30px; display: flex; flex-direction: column; height: 100%; }
      .top { display: flex; align-items: center; gap: 14px; }
      .top img { width: 60px; height: 60px; border-radius: 50%; box-shadow: 0 0 0 3px rgba(255,255,255,.9); }
      .n { font-size: 36px; font-weight: 850; letter-spacing: -0.04em; }
      .tl { font-size: 19px; font-weight: 600; margin-top: 16px; line-height: 1.45; opacity: .96; }
      .chips { margin-top: auto; display: flex; gap: 6px; }
      .chips span { font-size: 12.5px; font-weight: 700; background: rgba(255,255,255,.14); border: 1px solid rgba(255,255,255,.35); padding: 4px 10px; border-radius: 20px; white-space: nowrap; }
    </style></head><body><div class="w">
      <div class="top"><img src="${ICON}"><div class="n">클린 검색</div></div>
      <div class="tl">네이버 블로그 검색에서<br>광고·협찬·AI·저품질 글을 걸러 드려요</div>
      <div class="chips"><span>네이버 광고</span><span>협찬·체험단</span><span>제휴 링크</span><span>AI·저품질</span></div>
    </div></body></html>`,
    440, 280, 'promo-small-440x280.png'
  );

  // 마키 1400×560
  const mini = serp([card(POSTS.affGood, { note: noteBadge(V.affGood) }), card(POSTS.mid, { note: noteBadge(V.mid) })].join(''), {
    height: 470,
    pillHtml: pill(3),
  });
  await renderHtml(
    browser,
    `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}${SERP_CSS}
      body { width: 1400px; height: 560px; overflow: hidden; background: linear-gradient(120deg, #eef4f1 0%, #dfece5 100%); }
      .w { display: flex; align-items: center; height: 560px; padding: 0 70px 0 80px; gap: 50px; }
      .c { flex: 1; min-width: 0; }
      .top { display: flex; align-items: center; gap: 14px; font-size: 24px; font-weight: 800; color: ${G}; }
      .top img { width: 56px; height: 56px; }
      h1 { font-size: 52px; line-height: 1.2; margin: 22px 0 18px; font-weight: 850; letter-spacing: -0.04em; }
      h1 em { font-style: normal; color: ${G}; }
      p { font-size: 21px; color: #4a5561; margin: 0; line-height: 1.5; }
      .v { flex: none; width: 620px; }
    </style></head><body><div class="w">
      <div class="c"><div class="top"><img src="${ICON}">클린 검색</div>
        <h1>광고·협찬·저품질 글 없이<br><em>진짜 후기</em>만 보는 검색</h1>
        <p>네이버 블로그 검색 결과를 자동으로 정리하는<br>크롬 확장 프로그램</p></div>
      <div class="v">${mini}</div>
    </div></body></html>`,
    1400, 560, 'promo-marquee-1400x560.png'
  );

  await browser.close();

  // 스토어 아이콘(128, 96 아트워크 + 16px 여백) — 확장 아이콘과 같은 파일
  fs.copyFileSync(path.join(ROOT, 'icons', 'icon128.png'), path.join(OUT, 'icon-128.png'));
  console.log('  icon-128.png');
  console.log('완료 → store/assets/');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
