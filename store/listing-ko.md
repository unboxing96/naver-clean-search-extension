# 크롬 웹스토어 등록 자료 — 클린 검색 v1.2.0

개발자 대시보드(https://chrome.google.com/webstore/devconsole) 각 탭에 그대로 붙여 넣는 원문.
심사자에게 보이는 칸(단일 목적·권한 사유·테스트 안내)은 영어로 쓰고 한국어 번역을 함께 둔다.

---

## 1. 스토어 등록정보(Store listing) 탭

**이름·요약**: manifest.json에서 자동으로 들어감
- 이름: 클린 검색 - 네이버 블로그 광고·협찬·체험단·저품질 글 필터
- 요약: 네이버 검색에서 광고, 협찬·체험단 글, AI 저품질 블로그 글을 걸러 내돈내산 후기를 찾기 쉽게 합니다. 확실할 때만 숨기고 애매하면 표시만 답니다. 판정은 내 브라우저 안에서만.

**카테고리**: 생산성(Productivity) → 도구(Tools)
**언어**: 한국어

**상세 설명**:

```
네이버에서 맛집·여행지·제품을 검색하면 협찬 글, 체험단 글, AI로 찍어낸 글이 결과를 가득 채우곤 합니다. 클린 검색은 이런 글을 열어 보기 전에 검색 화면에서 걸러 줍니다. 확실한 글은 숨기고, 애매한 글에는 표시만 붙입니다.

처음 보는 주제·블로거의 글 174건으로 검증했을 때 협찬·AI·저품질 글 103건 중 44건을 숨기고 39건에 의심 표시를 붙였으며, 괜찮은 글 71건은 한 건도 숨기지 않았습니다(자세한 내용은 아래 '정확도').

■ 무엇을 걸러내나요 (4가지, 각각 켜고 끌 수 있어요)
• 네이버 광고: 파워링크·파워콘텐츠·비즈사이트 등 '광고' 표시 항목
• 협찬·체험단: 제품·서비스·원고료 등 대가를 받고 쓴 글 (원고료·체험단 고지, 체험단 플랫폼 배너, 병원·업체 셀프 홍보 등)
• 제휴 링크: 쿠팡 파트너스·쇼핑커넥트 등 판매 수수료 링크를 단 글. 기본은 저품질일 때만 숨기고, 내용이 괜찮은 글은 '제휴 링크' 표시만 달아 보여 줍니다('항상 숨기기'로 바꿀 수 있어요).
• AI·저품질: 찍어낸 듯한 문체, 하루에 수십 건씩 올리는 블로그, 경험 없이 정보만 나열한 글
• 애매한 글은 숨기지 않고 'AI·저품질 의심' 표시만 붙입니다.

■ 이렇게 써요
1. 설치하면 열리는 화면에서 ‘동의하고 시작’을 한 번 누르고, 평소처럼 네이버에서 검색하면 됩니다. 따로 설정할 것은 없습니다.
2. 검색 화면 왼쪽 아래 '글 N건 숨김 · 보기'를 누르면 숨긴 글이 이유와 함께 흐리게 다시 보입니다.
3. 잘못 숨긴 글은 '괜찮은 글이에요'로 풀고, 거슬리는 글은 카드 오른쪽 위 '⋯' 메뉴의 '숨기기', 블로그째 싫다면 '블로그 차단'으로 바로 숨깁니다.
4. 필터 강도는 약하게·보통·강하게 중에서 고를 수 있고, 바꾸면 새로고침 없이 바로 적용됩니다.

■ 개인정보
• 판정은 모두 내 브라우저 안에서 이뤄집니다. 검색어나 기록을 어디에도 보내지 않습니다.
• 어떤 정보를 다루는지 처음에 확장 화면에서 알려 드리고, 동의한 뒤에만 동작합니다.
• 개발자 서버, 분석 도구, 광고가 없습니다.
• 네트워크 요청은 판정할 블로그 글을 네이버 블로그에서 받아 오는 것뿐입니다(로그인 정보는 보내지 않음).

■ 정확도
판정 규칙을 만들 때 쓰지 않은 새 주제(제습기·교토 여행·전기면도기·제주 카페 등 16개)에서, 규칙을 만들 때 한 번도 보지 않은 블로거의 글 174건으로 따로 검증했습니다. 협찬·AI·저품질 글 103건 중 44건을 숨기고 39건에는 의심 표시를 붙였으며, 괜찮은 글 71건은 한 건도 숨기지 않았습니다. 좋은 글을 잘못 숨기지 않는 쪽을 우선해, 확실할 때만 숨기고 애매하면 표시만 답니다.
자동 판정이라 틀릴 수 있습니다. 숨긴 글은 언제든 다시 볼 수 있고, '괜찮은 글이에요'를 누르면 다시 숨기지 않습니다.

■ 알아두세요
• PC용 크롬과 크롬 기반 브라우저에서 네이버 통합검색·블로그 검색 결과에 동작합니다.
• 클린 검색은 네이버㈜와 관련이 없는 개인 개발 도구입니다.
```

**그래픽**: `store/assets/`
- 스토어 아이콘 128×128: `icon-128.png`
- 스크린샷 1280×800(최대 5장): `screenshot-1.png` … `screenshot-5.png`
- 작은 프로모션 타일 440×280(필수): `promo-small-440x280.png`
- 마키 프로모션 타일 1400×560(선택): `promo-marquee-1400x560.png`

**추가 필드**
- 지원 URL(선택): 문의용 구글 폼 또는 노션 페이지가 있으면 입력
- 성인용 콘텐츠: 체크하지 않음

---

## 2. 개인정보 보호 관행(Privacy practices) 탭

### 단일 목적(Single purpose)

```
Filters Naver (Korean search engine) search results: detects blog posts that are ads, sponsored/paid reviews, or low-quality AI-generated content and hides them (or marks them with a warning badge) so users can find genuine reviews.
```
> 번역: 네이버 검색 결과에서 광고·협찬(대가성) 후기·AI로 만든 저품질 블로그 글을 찾아 숨기거나 경고 배지를 붙여, 진짜 후기를 찾도록 돕는 검색 결과 필터.

### 권한 사유(Permission justification)

**storage**
```
Stores the user's settings (filters on/off, filter strength, blocked/allowed blog lists), a local cache of per-post verdicts so the same post is not fetched again, and the user's own "hide/good" marks on posts. All data stays in the browser; nothing is transmitted.
```
> 번역: 설정, 글별 판정 결과 캐시(재요청 방지), 사용자가 직접 남긴 숨기기/괜찮은 글 표시를 브라우저에 저장. 외부 전송 없음.

**offscreen**
```
The service worker has no DOMParser. The extension parses the fetched Naver blog post HTML in an offscreen document (reason: DOM_PARSER) instead of on the search results page, so the page stays responsive. The offscreen document is never shown and only receives HTML from the extension's own service worker.
```
> 번역: 서비스 워커에는 DOMParser가 없어, 받아 온 블로그 글 HTML을 보이지 않는 오프스크린 문서에서 파싱(검색 화면 속도 유지).

**activeTab**
```
When the user clicks the toolbar icon, the popup checks whether the current tab is a Naver search results page and shows the list of posts hidden on that tab, with buttons to restore or block them.
```
> 번역: 아이콘을 눌렀을 때 현재 탭이 네이버 검색 결과인지 확인하고, 그 탭에서 숨긴 글 목록을 보여 주기 위해.

**호스트 권한(Host permissions)** — blog.naver.com, m.blog.naver.com, rss.blog.naver.com / 콘텐츠 스크립트 search.naver.com, m.search.naver.com
```
search.naver.com / m.search.naver.com: the content script finds blog result cards on Naver search results pages, hides or badges them according to the verdict, and hides ad sections.
blog.naver.com / m.blog.naver.com / rss.blog.naver.com: to judge a post, the extension fetches the public blog post page and the blog's public RSS feed (publish dates) without cookies (credentials: omit), and analyzes them locally for sponsorship disclosures, AI-generated writing patterns, and mass-posting behavior.
No other sites are accessed.
```
> 번역: 검색 결과 카드를 찾아 숨기고, 판정을 위해 공개 블로그 글과 RSS를 쿠키 없이 받아 로컬에서 분석. 다른 사이트 접근 없음.

### 원격 코드(Remote code)
- **"아니요, 원격 코드를 사용하지 않습니다"** 선택 (모든 코드는 패키지 안에 있음)

### 데이터 사용(Data usage)
브라우저 안에서만 처리하는 데이터도 공개해야 한다(웹스토어 User Data FAQ).

| 항목 | 체크 | 이유 |
|---|---|---|
| 개인 식별 정보 | ☐ | 없음 |
| 건강 정보 | ☐ | 없음 |
| 금융 및 결제 정보 | ☐ | 없음 |
| 인증 정보 | ☐ | 없음 |
| 개인 커뮤니케이션 | ☐ | 없음 |
| 위치 | ☐ | 없음 |
| **웹 기록(Web history)** | ☑ | 검색 결과 페이지의 검색어·블로그 글 주소를 읽음(사용자 표시 기록에 검색어 일부 저장) |
| 사용자 활동 | ☐ | 클릭·스크롤·키 입력을 기록하지 않음 |
| **웹사이트 콘텐츠(Website content)** | ☑ | 블로그 글 본문·이미지·링크 주소를 받아 분석 |

**인증(3개 모두 체크)**
- ☑ 승인된 사용 사례를 제외하고 제3자에게 사용자 데이터를 판매하거나 전송하지 않습니다
- ☑ 항목의 단일 목적과 관련 없는 목적으로 사용자 데이터를 사용하거나 전송하지 않습니다
- ☑ 신용도 판단 또는 대출 목적으로 사용자 데이터를 사용하거나 전송하지 않습니다

**개인정보처리방침 URL**: `privacy.html`을 공개 주소에 올린 뒤 입력(아래 5번)

---

## 3. 배포(Distribution) 탭
- 결제: 무료
- 공개 범위: **공개**(먼저 지인에게만 보이려면 '비공개(링크가 있는 사용자)')
- 지역: 모든 지역

## 4. 테스트 안내(Test instructions) 탭

```
No account or login is needed.
0. Right after installation, the extension's options page opens with a data-use notice. Click "동의하고 시작" (Agree and start). Until you agree, the extension does not read search pages or fetch any posts; the same notice and button also appear in the toolbar popup, and a small "시작하기" (Start) pill appears on Naver search pages.
1. Open https://search.naver.com/search.naver?query=%EC%B2%AD%EC%A3%BC%20%EB%A7%9B%EC%A7%91 (Naver search for "Cheongju restaurants").
2. Wait 1-2 seconds. Ad sections (파워링크) disappear, and blog results judged as sponsored, low-quality affiliate-link posts, or AI-generated/low-quality are hidden; acceptable affiliate-link reviews stay visible with a "제휴 링크" (affiliate link) badge. A small pill at the bottom-left shows "글 N건 숨김 · 보기" (N posts hidden · show).
3. Click "보기" (show): hidden posts reappear dimmed with the reason (e.g. "협찬·체험단 글" = sponsored, "제휴 링크 글" = affiliate links, "AI·저품질 의심" = suspected AI/low-quality). "괜찮은 글이에요" (this post is fine) restores a post.
4. Click the toolbar icon: the popup shows how many items were hidden on this page by category (광고 ads / 협찬 sponsored / 제휴 affiliate / AI·저품질 low-quality), the four category toggles, and filter strength (약하게/보통/강하게 = lenient/normal/strict); changes apply immediately. "숨긴 글 목록" lists hidden posts with reasons.
5. Each result card has a small "⋯" button at the top right; it opens a menu with 숨기기(hide) / 괜찮은 글(this is fine) / 블로그 차단(block blog).
All processing happens locally; the only network requests are to Naver blog pages and RSS feeds.
```

## 5. 개인정보처리방침 공개 주소
**https://clean-search-privacy.vercel.app** (Vercel 프로젝트 clean-search-privacy, 빌드된 privacy.html을 index.html로 배포)

수정 시: `node tools/build.js` → dist/store/privacy.html을 index.html로 복사해 `vercel deploy --prod`. 다른 방법:
- **노션**: 새 페이지에 `store/privacy-policy.md` 내용 붙여넣기 → 공유 → 웹에 게시 → 주소 복사
- **GitHub Gist**: gist.github.com에서 `privacy-policy.md`로 공개 gist 생성 → 주소 복사
- 문의 이메일은 `store/release.json`의 contactEmail과 같은 주소로 맞춘다

## 6. 계정 준비
- 개발자 계정 이메일은 나중에 못 바꾼다 → 출시 전용 구글 계정 권장
- 등록비 5달러(1회), 구글 계정 2단계 인증 필수
- 거래자/비거래자 선언: 무료·개인 운영이면 '비거래자(non-trader)'
  (거래자는 이름·연락처가 EU 이용자에게 공개됨)
