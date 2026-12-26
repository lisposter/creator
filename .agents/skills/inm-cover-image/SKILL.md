---
name: inm-cover-image
description: Use when creating or updating Innomad 一挪迈 blog or X Article cover images from Chinese Markdown articles, especially ETF 开箱, finance tutorials, broker tools, trading rules, AI tools, and digital nomad posts.
---

# Innomad Cover Image

For Notion, use `bun run creator inspect "<ref>"` in Creator. For approved cover URL changes, use inm-review's Notion field patch for `cover`, without granting review approval or changing the native Notion cover.


Generate 5:2 raster cover images for Innomad 一挪迈 articles. This skill handles cover concept, visual preset selection, text accuracy, and final visual verification. It does not write article prose.

## Workflow

1. Read the Markdown article or user-provided title.
2. Load `references/global-cover-style.md`.
3. Select the needed preset:
   - ETF 开箱 / ETF article: `references/presets/etf-unboxing.md`
   - Broker / bank / thinkorswim / TOS / trading indicator tutorial: `references/presets/finance-tutorial-handdrawn.md`
4. Produce a compact cover proposal unless the user explicitly asks to generate directly.
5. Generate one complete 5:2 raster cover directly with the title text rendered in-image (do not split into a no-text background + local text overlay).
6. Visually verify text accuracy (Chinese characters, English terms, tickers, punctuation), layout, theme, and cropping. If any text or layout issue appears, regenerate directly with clearer prompt constraints.
7. If a watermark is requested, keep an unwatermarked original and use `inm-watermark-image` to overlay it locally. Recheck title readability and keep the watermarked output as PNG.
8. If requested, upload with `innomad-image-upload` and update `cover` / `cover_image` in frontmatter.

## Proposal Format

When a proposal is useful, output exactly:

```markdown
**封面内容方案**
- brand: Innomad 一挪迈
- topic: ...
- anchor: ...
- subtitle: ...（高亮：...）
- 右侧图例: ...
```

Do not include long analysis or extra variants unless the user asks.

## Output Rules

- Default cover ratio: 5:2.
- Default blog cover size: 1600x640.
- For finance tutorial handdrawn covers: 2500x1000 is acceptable.
- Main title / anchor must be the first visual center.
- Render the complete cover directly (including Chinese/English title text, ticker symbols, and numbers) without local text overlay; specify exact text, line breaks, and placement in the generation prompt and verify every character visually.
- Final output must be a raster image, usually PNG or WebP.
- Do not invent official logos or imply sponsorship.
- Do not use fake UI screenshots.
- Do not leave unverified generated text in the image.
