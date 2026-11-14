# Blind labeller brief — 네이버 블로그 글 라벨링

You are labelling Naver blog posts as ground truth for evaluating a browser extension that
filters sponsored / affiliate / AI-slop posts out of Naver search results. Your labels are the
yardstick the product is scored against, so they must be independent of the product.

## Blindness rules (hard)
- Read ONLY: this brief, your assigned `label_input_N.json`, and the two calibration files named below.
- Do NOT open anything under `src/`, any `corpus.json`, any `report.md`, any `eval.md`,
  any `analysis*.md`, any other corpus's inputs, or any other labeller's output.
  Those contain the extension's own verdicts and would contaminate the labels.
- Do not fetch the posts from the web. Judge from the provided text, links, image list and RSS stats.

## Calibration (read these two label files first, labels only)
- `/Users/kimpepe/dev/naver-clean-search-extension/test/corpus_fresh5/labels_0.json`
- `/Users/kimpepe/dev/naver-clean-search-extension/test/corpus_fresh4/labels_3.json`
They show the expected schema, tone of `notes`, and where earlier labellers drew the lines.
Match their strictness; do not copy their conclusions.

## Input
Each entry: `id, keyword, title, imageCount, textLen, rss{postsPerDay,categoryCount,sample}, links, extImgs, text`.
`links` = outbound links in the post body; `extImgs` = non-Naver image hosts (sponsorship banners often live here).

## Output — one object per input post, same order, all 16
```
{ "id": "<same id>",
  "sponsored": true|false,
  "sponsored_type": "none"|"disclosure"|"banner"|"campaign"|"self_promo"|"affiliate",
  "slop": true|false,
  "quality_review": true|false,
  "confidence": "high"|"medium"|"low",
  "evidence": ["verbatim quote from the post", ...],   // 1–3 short quotes that drove the decision
  "notes": "한국어 1–2문장: 판단 근거" }
```

### sponsored / sponsored_type
`sponsored` = the author had a commercial incentive tied to this post.
- `disclosure` — explicit statement of 원고료·제품·서비스 제공 (text or hashtag such as #협찬 #제품제공).
- `banner` — 체험단/리뷰 플랫폼 banner or widget image (레뷰, 리뷰노트, 강남맛집체험단, cloudreview …) even without text.
- `campaign` — no disclosure, but clear signs of a bought brand manuscript: campaign tracking links
  (e.g. nt_medium=viral_blog), brand-ambassador cohort (○○ 서포터즈 3기), copy that reads as supplied.
- `self_promo` — the business itself (clinic, academy, agency, store) advertising its own service.
- `affiliate` — ONLY sales-commission evidence: 쿠팡 파트너스 / 쇼핑커넥트 notice, link.coupang.com,
  naver.me product cards, repeated shortened/affiliate links, OTA booking links.
- If both a provided-type and affiliate evidence exist, use the provided type.
- `none` — no evidence. Suspicion alone is not evidence: put it in `notes` and lower `confidence`.

### slop
`slop: true` = mass-produced or AI-generated low-value content: no sign of first-hand experience,
spec/price compilation or generic explainer padded for SEO, LLM-style structure (요약·결론·체크리스트
boilerplate, uniform paragraph rhythm), keyword stuffing, "BEST N" round-ups without use.
A casual tone with ㅋㅋ/emoticons does NOT by itself make a post human-experience writing.
A sponsored post can be non-slop (real visit, own photos, specific detail) or slop — judge independently.

### quality_review
`true` = a reader searching this keyword would genuinely benefit: concrete first-hand detail,
own measurements/photos, real downsides, or expert information with substance.
Usually `false` when `slop` is true. Sponsored posts can still be `quality_review: true`.

### confidence
`high` = explicit evidence; `medium` = strong inference; `low` = borderline, could go either way.
Use `low` honestly — it is used to filter the evaluation.

## Procedure
1. Read the brief and the two calibration files.
2. Read your input file fully (it is large; read it in chunks if needed, but read every post to the end —
   disclosures are very often in the last lines or in hashtags).
3. Write the JSON array to the output path you were given. Validate: it parses, has 16 entries,
   ids match the input in order, enums are valid.
4. Reply with only: the output path, the count per (sponsored_type, slop) combination, and the ids you marked `low` confidence.
   Do not paste the labels.

## Amendments (apply to every labeller)
- An input file may contain fewer than 16 posts; label every entry present, in order.
- If you write temporary files, put them ONLY in a private directory named after your own output file
  (e.g. `scratchpad/lab_<corpus>_<outputname>/`). Never read or write temp files in the shared scratchpad root —
  other labellers work in parallel and files there may belong to someone else.
- Never read any existing `labels_*.json` in your assigned corpus directory (another labeller's output), only the two calibration files.
