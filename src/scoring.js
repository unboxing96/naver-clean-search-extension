/* 네이버 클린 검색 — 판정 로직 (순수 함수, DOM 불필요)
 * detectSponsored: 협찬/대가성 여부
 * scoreSlop: AI/저품질 점수(0-100) + 발화 신호 목록
 */
(function (root) {
  'use strict';
  const NCS = (root.NCS = root.NCS || {});

  function countOccurrences(text, needle) {
    if (!needle) return 0;
    let count = 0;
    let idx = 0;
    while ((idx = text.indexOf(needle, idx)) !== -1) {
      count += 1;
      idx += needle.length;
    }
    return count;
  }

  /**
   * 협찬/대가성 판정.
   * - 강한 문구: 위치 무관 즉시 판정
   * - 약한 문구: 본문 앞/뒤 20%(공지 위치)에 있을 때만 판정
   * - 부정 문구(내돈내산 등): 약한 문구 판정을 취소
   * - 이미지/링크 신호(체험단 플랫폼 배너, 제휴 링크): 문자열 대신
   *   {text, imgSrcs, linkHrefs} 객체를 넘기면 함께 판정한다(문자열 인자 하위호환).
   * @param {string|{text:string, imgSrcs?:string[], linkHrefs?:string[]}} input
   * @returns {{sponsored:boolean, strength:0|1|2, matches:string[], negation:boolean, positional:boolean}}
   */
  NCS.detectSponsored = function detectSponsored(input, cfg) {
    cfg = cfg || NCS;
    const post = typeof input === 'string' || input == null ? { text: input || '' } : input;
    const t = post.text || '';
    const imgSrcs = post.imgSrcs || [];
    const linkHrefs = post.linkHrefs || [];
    const matches = [];
    let strength = 0;

    for (const kw of cfg.SPONSOR_STRONG) {
      if (t.includes(kw)) {
        matches.push(kw);
        strength = 2;
      }
    }
    for (const re of cfg.SPONSOR_STRONG_RE || []) {
      const m = t.match(re);
      if (m) {
        matches.push(m[0].slice(0, 30));
        strength = 2;
      }
    }
    // 업체 셀프홍보 서술(치과·기업 공식 블로그 등) — 고지 없이도 광고성 확정
    for (const re of cfg.SPONSOR_SELF_RE || []) {
      const m = t.match(re);
      if (m) {
        matches.push(m[0].slice(0, 30));
        strength = 2;
      }
    }
    // 체험단 플랫폼 배너/추적 이미지 — 고지가 이미지로만 있는 협찬
    if (imgSrcs.some((src) => (cfg.SPONSOR_IMG_RE || []).some((re) => re.test(src)))) {
      matches.push('체험단 플랫폼 배너 이미지');
      strength = 2;
    }
    // 확정 제휴 도메인 링크(쿠팡 파트너스 등)
    if (linkHrefs.some((h) => (cfg.AFFILIATE_LINK_RE || []).some((re) => re.test(h)))) {
      matches.push('제휴 링크');
      strength = 2;
    }
    // 브랜드 캠페인 추적 파라미터(nt_source=naver&nt_medium=blog 등) — 배포 원고의 판매 링크
    if (cfg.CAMPAIGN_PARAM_RE && linkHrefs.some((h) => cfg.CAMPAIGN_PARAM_RE.test(h))) {
      matches.push('캠페인 추적 링크');
      strength = 2;
    }
    // 구매 유도 문구 수(아래 두 규칙이 공유)
    const ctaCnt =
      (cfg.AFFILIATE_CTA || []).filter((kw) => t.includes(kw)).length +
      (cfg.AFFILIATE_CTA_RE || []).filter((re) => re.test(t)).length;

    // 범용 단축링크 반복 + 구매 유도 문구 — 쇼핑커넥트형 판매 글.
    // 링크 카드 하나가 이미지+텍스트로 같은 href를 2번 만들므로 고유 URL 기준으로 센다.
    const shortAll = linkHrefs.filter((h) => (cfg.SHORTLINK_RE || []).some((re) => re.test(h)));
    const shortUniq = new Set(shortAll).size;
    if ((shortUniq >= 2 && ctaCnt >= 2) || (shortUniq >= 3 && ctaCnt >= 1)) {
      matches.push(`구매 유도 링크 반복(${shortUniq}종)`);
      strength = 2;
    }
    // 지시형 유도문("링크를 눌러주세요", "예약하기👇")은 링크를 직접 가리키는 문구라
    // 단축링크가 반복 노출되기만 해도(같은 상품 카드 2회 포함) 판매 글로 판정
    const directiveCnt =
      (cfg.SPONSOR_DIRECTIVE_CTA || []).filter((kw) => t.includes(kw)).length +
      (cfg.SPONSOR_DIRECTIVE_CTA_RE || []).filter((re) => re.test(t)).length;
    if (shortAll.length >= 2 && directiveCnt >= 1) {
      matches.push(`지시형 구매 유도(단축링크 ${shortAll.length}회)`);
      strength = 2;
    }
    // 상품 카드 피드 — 유도 문구 없이도 단축링크 카드가 대량이면 판매 글
    // (실사용 비교글의 최대치는 총 6/고유 3 — 그 위로만 판정)
    if (shortAll.length >= 7 || shortUniq >= 5) {
      matches.push(`상품 카드 대량(총 ${shortAll.length}·고유 ${shortUniq})`);
      strength = 2;
    }

    // OTA 예약 퍼널 — 예약 플랫폼 링크 + 유도 문구(최저가/바로가기/클릭 등) 결합
    const otaLinks = linkHrefs.filter((h) => cfg.OTA_LINK_RE && cfg.OTA_LINK_RE.test(h)).length;
    if (otaLinks >= 1) {
      const otaCta = (cfg.OTA_CTA || []).filter((kw) => t.includes(kw)).length;
      if (otaLinks >= 3 || otaCta >= 2) {
        matches.push(`예약 유도 링크(OTA ${otaLinks}회)`);
        strength = 2;
      }
    }

    // 동일 외부 도메인 반복 + 구매 유도 — 자사몰/캠페인 랜딩을 본문에 반복 삽입한 판매 글
    if (ctaCnt >= 1 || directiveCnt >= 1) {
      const extCounts = {};
      for (const h of linkHrefs) {
        let host = '';
        try {
          host = new URL(h, 'https://blog.naver.com').hostname;
        } catch (e) {
          continue;
        }
        if (!host) continue;
        if (cfg.COMMON_LINK_HOSTS_RE && cfg.COMMON_LINK_HOSTS_RE.test(host)) continue;
        if ((cfg.SHORTLINK_RE || []).some((re) => re.test(h))) continue; // 위 규칙에서 취급
        extCounts[host] = (extCounts[host] || 0) + 1;
      }
      for (const host in extCounts) {
        if (extCounts[host] >= 3) {
          matches.push(`외부 판매 링크 반복(${host} ${extCounts[host]}회)`);
          strength = 2;
          break;
        }
      }
    }
    const weakMatches = [];
    for (const kw of cfg.SPONSOR_WEAK) {
      if (t.includes(kw)) {
        weakMatches.push(kw);
        if (strength < 1) strength = 1;
      }
    }

    const negation = cfg.SPONSOR_NEGATION.some((kw) => t.includes(kw));

    // 약한 문구는 공지 위치(앞/뒤 20%)에 있어야 인정
    let positional = false;
    if (weakMatches.length) {
      const margin = Math.max(80, Math.ceil(t.length * 0.2));
      const head = t.slice(0, margin);
      const tail = t.slice(-margin);
      positional = weakMatches.some((kw) => head.includes(kw) || tail.includes(kw));
    }

    let sponsored = false;
    if (strength === 2) {
      sponsored = true; // 강한 문구는 부정 문구가 있어도 유지(근거에 negation 표기)
    } else if (strength === 1) {
      sponsored = positional && !negation;
    }

    const allMatches = [...new Set([...matches, ...weakMatches])];
    return { sponsored, strength, matches: allMatches, negation, positional };
  };

  /**
   * AI/저품질(slop) 점수화.
   * @param {{text:string, imageCount?:number, title?:string, query?:string,
   *          imgSrcs?:string[],
   *          rss?:{postsPerDay:number, categoryCount:number}|null}} input
   * @returns {{score:number, signals:Array<{id:string, pts:number, detail?:string}>}}
   */
  NCS.scoreSlop = function scoreSlop(input, cfg) {
    cfg = cfg || NCS;
    const text = input.text || '';
    const imageCount = input.imageCount || 0;
    const title = input.title || '';
    const query = input.query || '';
    const imgSrcs = input.imgSrcs || [];
    const rss = input.rss || null;

    const signals = [];
    let score = 0;
    const len = text.length;

    if (len < 200) {
      // 본문 확보 실패/초단문 — 판정 보류
      return { score: 0, signals: [{ id: 'too_short', pts: 0 }] };
    }

    // 0) 경험 근거 선계산 — 아래 신호들의 상쇄 게이트로 쓴다.
    //    expStrong: 강한 경험 표지 종수. journal: 반말 일기체(합니다체 거의 없음) —
    //    생성문은 한국어에서 합니다/요체로 수렴하므로 반말 일기는 실사용 기록일 확률이 높다.
    const expStrong =
      (cfg.EXPERIENCE_STRONG || cfg.EXPERIENCE_MARKERS).filter((m) => text.includes(m)).length +
      (cfg.EXPERIENCE_STRONG_RE || []).filter((re) => re.test(text)).length;
    const expWeak = (cfg.EXPERIENCE_WEAK || []).filter((m) => text.includes(m)).length;
    const declAll = (text.match(/[가-힣]다(?=[\s.,!?)])/g) || []).length;
    const declFormal = (text.match(/니다(?=[\s.,!?)])/g) || []).length;
    const declPlain = declAll - declFormal;
    // 상태·단정형("~이다/있다/않다") 위주의 반말은 일기가 아니라 설명체(뉴스·백과 문체의
    // AI 정보글에 흔함) — 행위 서술 위주일 때만 일기체로 인정한다.
    const plainState = (text.match(/(이|것이|있|없|않|좋|많|크|높|낮|같)다(?=[\s.,!?)])/g) || [])
      .length;
    const journal = declPlain >= 12 && declFormal <= 2 && plainState < declPlain * 0.5;
    // 스크린샷 튜토리얼(홈택스 캡처 따라하기 등): 이미지 밀도 높음 + UI 조작 동사 다수
    // — 직접 해본 작업 기록이므로 경험 서술로 간주. 사진만 퍼온 나열글은 UI 동사가 없어 제외됨.
    const uiVerbs = (text.match(/(클릭|누르|버튼|화면에서|메뉴에서|탭에서)/g) || []).length;
    const tutorial = imageCount >= 15 && imageCount / (len / 1000) >= 8 && uiVerbs >= 5;
    // 상쇄: 경험 표지 2종 이상 또는 일기체/튜토리얼이면 SEO성 신호(키워드 반복·템플릿 구조)를 절반만 반영
    const damp = expStrong >= 2 || journal || tutorial;
    if (damp)
      signals.push({
        id: 'experience_damp',
        pts: 0,
        detail: `표지 ${expStrong}종${journal ? '·일기체' : ''}${tutorial ? '·튜토리얼' : ''}`,
      });

    // 1) 상투 문구
    const phraseHits = cfg.SLOP_PHRASES.filter((p) => text.includes(p));
    if (phraseHits.length) {
      const pts = Math.min(phraseHits.length * 8, 30);
      score += pts;
      signals.push({ id: 'boilerplate', pts, detail: phraseHits.slice(0, 4).join(', ') });
    }

    // 2) 키워드 스터핑 (검색어/제목 토큰의 1,000자당 출현율)
    const terms = [...new Set(
      (query + ' ' + title)
        .split(/[\s,·|/\[\]()]+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !/^[0-9.]+$/.test(w))
    )].slice(0, 8);
    let maxRate = 0;
    let worstTerm = '';
    for (const term of terms) {
      const rate = countOccurrences(text, term) / (len / 1000);
      if (rate > maxRate) {
        maxRate = rate;
        worstTerm = term;
      }
    }
    if (maxRate >= 8) {
      const pts = damp ? 12 : 25;
      score += pts;
      signals.push({ id: 'stuffing', pts, detail: `'${worstTerm}' ${maxRate.toFixed(1)}회/1k자` });
    } else if (maxRate >= 5) {
      const pts = damp ? 6 : 12;
      score += pts;
      signals.push({ id: 'stuffing', pts, detail: `'${worstTerm}' ${maxRate.toFixed(1)}회/1k자` });
    }

    // 3) 경험 표지 부재 — 행위/정황 표지(강)와 1인칭 대명사(약)를 구분
    //    강·약 모두 없음: 경험 서술 자체가 없는 정보 나열 → 강한 신호
    //    1인칭만 있음: 페르소나만 흉내 낸 생성문에 흔함 → 중간 신호
    //    일기체(journal)는 경험 서술로 간주해 부재 계열 신호를 건너뛴다.
    if (!journal && !tutorial && expStrong === 0 && expWeak === 0) {
      score += 28;
      signals.push({ id: 'no_experience', pts: 28 });
    } else if (!journal && !tutorial && expStrong === 0) {
      score += 16;
      signals.push({ id: 'persona_only', pts: 16, detail: `1인칭 ${expWeak}종뿐` });
    } else if (expStrong <= 2 && len > 1500) {
      score += 8;
      signals.push({ id: 'low_experience', pts: 8 });
    }

    // 4) 사진 희소 (긴 글인데 사진이 거의 없음 — 실후기는 사진 위주)
    if (len > 1500) {
      const per2k = imageCount / (len / 2000);
      if (per2k < 1) {
        score += 15;
        signals.push({ id: 'few_photos', pts: 15, detail: `사진 ${imageCount}장 / ${len}자` });
      }
    }

    // 5) 문체 단일성 (합니다체만 있고 구어체가 전무) — 약한 티어: 합니다체가 압도(구어체 25% 이하)
    const formal = (text.match(/니다[\s.,!?)"']/g) || []).length;
    const casual = (text.match(/[요죠][\s.,!?~)"']/g) || []).length;
    if (formal >= 10 && casual <= Math.max(1, formal * 0.1)) {
      score += 10;
      signals.push({ id: 'uniform_register', pts: 10, detail: `합니다체 ${formal} vs 구어체 ${casual}` });
    } else if (formal >= 20 && casual <= formal * 0.25) {
      score += 8;
      signals.push({ id: 'formal_dominant', pts: 8, detail: `합니다체 ${formal} vs 구어체 ${casual}` });
    }

    // 6) LLM 복붙 잔재 — 스마트에디터에서 사람이 입력할 일 없는 마크다운 볼드
    const mdCount = (text.match(/\*\*/g) || []).length;
    if (mdCount >= 4) {
      score += 25;
      signals.push({ id: 'md_residue', pts: 25, detail: `'**' ${mdCount}회` });
    } else if (mdCount >= 2) {
      score += 15;
      signals.push({ id: 'md_residue', pts: 15, detail: `'**' ${mdCount}회` });
    }

    // 7) 생성문 템플릿 구조(핵심요약/FAQ/체크리스트/원문자 등) — 2종 이상 동시 출현
    const structKinds = (cfg.SLOP_STRUCTURE_RE || []).filter((re) => re.test(text));
    // 체크 이모지 불릿 남발(✅✔☑📌 5회 이상)도 구조 마커 1종으로 집계
    if (((text.match(/[✅✔☑📌]/gu) || []).length) >= 5) structKinds.push('emoji_bullet');
    // 번호 나열("1. ~ 2. ~")이 5회 이상이면 목차형 템플릿 1종으로 집계
    // (모바일 텍스트는 줄바꿈이 사라져 번호가 앞말에 붙으므로 경계를 요구하지 않는다)
    if (((text.match(/\d{1,2}\.\s?[가-힣]/g) || []).length) >= 5) structKinds.push('numbered_list');
    if (structKinds.length >= 2) {
      let pts = structKinds.length >= 4 ? 30 : structKinds.length >= 3 ? 26 : 20;
      if (damp) pts = Math.round(pts / 2);
      score += pts;
      signals.push({ id: 'llm_structure', pts, detail: `구조 마커 ${structKinds.length}종` });
    }

    // 8) 출처 표기 반복 — 남의 사진/자료 짜깁기(미방문 글)
    const srcCap = (text.match(/(사진|이미지)?\s?출처\s?[:：]/g) || []).length;
    if (srcCap >= 2) {
      score += 15;
      signals.push({ id: 'copied_media', pts: 15, detail: `출처 표기 ${srcCap}회` });
    }

    // 8-0) 외부 호스트 핫링크 사진 — 직접 업로드한 사진은 전부 네이버 CDN에 재호스팅되므로
    //      본문 사진 절반 이상이 외부 도메인이면 남의 사이트 사진으로 만든 글이 확실
    //      (클린 최대 관측치는 밈 짤방 3/23장 — 그 위로만 판정)
    if (cfg.NAVER_IMG_HOST_RE) {
      const extImgs = imgSrcs.filter(
        (s) => /^https?:/.test(s) && !cfg.NAVER_IMG_HOST_RE.test(s)
      ).length;
      if (extImgs >= 3 && extImgs >= imageCount * 0.5) {
        score += 25;
        signals.push({
          id: 'hotlinked_photos',
          pts: 25,
          detail: `외부 사진 ${extImgs}/${imageCount}장`,
        });
      }
    }

    // 8-1) 문체 뒤섞임 — 반말 서술체와 합니다체가 한 글에 다수 공존
    //      (번역된 타인 후기를 짜깁기한 글의 특성. 진성 글은 한 문체로 수렴)
    //      declPlain/declFormal은 0)에서 계산.
    if (declPlain >= 7 && declFormal >= 10) {
      score += 18;
      signals.push({
        id: 'translated_mix',
        pts: 18,
        detail: `반말 서술 ${declPlain}·합니다체 ${declFormal}`,
      });
    }

    // 8-2) 사진/배너 클릭 유도 — 이미지에 링크를 심은 퍼널 글("사진을 클릭하고 확인")
    if (/(사진|이미지|배너)[을를]?\s?(클릭|눌러|터치)/.test(text)) {
      score += 12;
      signals.push({ id: 'photo_click', pts: 12 });
    }

    // 8-3) 광고 카피 청유문 남발("~해 보세요" 4회 이상)
    const adCopy = (text.match(/(해|떠나|즐겨|만나|느껴|담아|누려)\s?보세요/g) || []).length;
    if (adCopy >= 4) {
      score += 15;
      signals.push({ id: 'ad_copy', pts: 15, detail: `청유문 ${adCopy}회` });
    }

    // 8-4) 이미지 자리표시 캡션 잔재 — LLM 초안의 삽화 지시문("썸네일 이미지" 등)이 본문에 남음
    if (cfg.SLOP_PLACEHOLDER_RE && cfg.SLOP_PLACEHOLDER_RE.test(text)) {
      score += 12;
      signals.push({ id: 'placeholder_residue', pts: 12 });
    }

    // 8-4-1) 원고 지시문 잔재("(여기서부터 흰색으로)") — 배포 원고 복붙 확정 증거
    if (cfg.SLOP_MANUSCRIPT_RE && cfg.SLOP_MANUSCRIPT_RE.test(text)) {
      score += 20;
      signals.push({ id: 'manuscript_residue', pts: 20 });
    }

    // 8-4-2) GPT 구분선(⸻) 잔재 — 스마트에디터에서 사람이 입력할 일 없는 문자
    const sepCnt = (text.match(/⸻/g) || []).length;
    if (sepCnt >= 4) {
      score += 30;
      signals.push({ id: 'gpt_separator', pts: 30, detail: `⸻ ${sepCnt}회` });
    } else if (sepCnt >= 2) {
      score += 18;
      signals.push({ id: 'gpt_separator', pts: 18, detail: `⸻ ${sepCnt}회` });
    }

    // 8-4-3) 한자 숫자 단위 잔재("400万") — 기계 생성/번역 흔적
    if (/\d\s?万/.test(text)) {
      score += 10;
      signals.push({ id: 'hanja_residue', pts: 10 });
    }

    // 8-5) 유사 권위 섹션("전문가 시선" 등) — 익명 권위를 빌린 정보 슬롭 템플릿
    if (cfg.SLOP_AUTHORITY_RE && cfg.SLOP_AUTHORITY_RE.test(text)) {
      score += 8;
      signals.push({ id: 'pseudo_authority', pts: 8 });
    }

    // 8-6) 즉시 행동 유도("지금 바로 ~ 검색/구매") — 위장 광고의 전환 문구
    if (cfg.SLOP_SEARCH_CTA_RE && cfg.SLOP_SEARCH_CTA_RE.test(text)) {
      score += 12;
      signals.push({ id: 'search_cta', pts: 12 });
    }

    // 8-6-1) 공감/댓글 구걸 — 자동화 발행 블로그의 참여 유도 상용구
    if (cfg.SLOP_ENGAGE_RE && cfg.SLOP_ENGAGE_RE.test(text)) {
      score += 10;
      signals.push({ id: 'engage_begging', pts: 10 });
    }

    // 8-7) 가격 나열 밀도 — 시세표식 정보 슬롭(경험 근거가 있으면 실구매 내역일 수 있어 제외)
    if (!damp) {
      const priceCnt = (text.match(/\d{1,3}(,\d{3})+원|\d+(만|천)\s?원/g) || []).length;
      if (priceCnt >= 15) {
        score += 14;
        signals.push({ id: 'price_listing', pts: 14, detail: `가격 표기 ${priceCnt}회` });
      } else if (priceCnt >= 6) {
        score += 8;
        signals.push({ id: 'price_listing', pts: 8, detail: `가격 표기 ${priceCnt}회` });
      }
    }

    // 9) RSS 글 공장 신호
    if (rss) {
      if (rss.postsPerDay >= 10) {
        score += 25;
        signals.push({ id: 'farm_volume', pts: 25, detail: `일 ${rss.postsPerDay}건 발행` });
      } else if (rss.postsPerDay >= 3) {
        score += 20;
        signals.push({ id: 'farm_volume', pts: 20, detail: `일 ${rss.postsPerDay}건 발행` });
      } else if (rss.postsPerDay >= 1.5) {
        score += 10;
        signals.push({ id: 'farm_volume', pts: 10, detail: `일 ${rss.postsPerDay}건 발행` });
      }
      if (rss.categoryCount >= 6 && rss.postsPerDay >= 1) {
        score += 10;
        signals.push({ id: 'farm_topics', pts: 10, detail: `카테고리 ${rss.categoryCount}종 혼재` });
      }
    }

    return { score: Math.min(score, 100), signals };
  };

  // 신호 id → 사용자에게 보여줄 한국어 설명
  NCS.SIGNAL_LABELS = {
    too_short: '본문이 짧아 판정 보류',
    experience_damp: '경험 근거 있어 SEO성 신호 반감',
    boilerplate: '상투 문구',
    stuffing: '키워드 반복',
    no_experience: '경험 표지 없음',
    persona_only: '1인칭만 있고 행위 표지 없음',
    low_experience: '경험 표지 희박',
    few_photos: '긴 글인데 사진 희소',
    uniform_register: '문체 단일(생성문 특성)',
    formal_dominant: '합니다체 지배(생성문 특성)',
    md_residue: '마크다운 잔재(생성문 복붙)',
    llm_structure: '생성문 템플릿 구조',
    copied_media: '퍼온 사진/자료 출처 표기 반복',
    hotlinked_photos: '본문 사진 대부분이 외부 사이트 핫링크',
    translated_mix: '문체 뒤섞임(번역 후기 짜깁기)',
    photo_click: '사진 클릭 유도(링크 퍼널)',
    ad_copy: '광고 카피 청유문 남발',
    placeholder_residue: '이미지 자리표시 캡션 잔재(생성문)',
    manuscript_residue: '원고 지시문 잔재(배포 원고)',
    gpt_separator: 'GPT 구분선(⸻) 잔재',
    hanja_residue: '한자 숫자 단위 잔재(기계 생성)',
    pseudo_authority: '유사 권위 섹션(정보 슬롭 템플릿)',
    search_cta: '즉시 검색/구매 유도 문구',
    engage_begging: '공감/댓글 구걸 상용구',
    price_listing: '가격 나열(시세표형 정보글)',
    farm_volume: '대량 발행 블로그',
    farm_topics: '주제 잡탕 블로그',
  };
})(typeof self !== 'undefined' ? self : globalThis);
