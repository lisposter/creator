---
name: inm-post-to-blog
description: Publish or update innomad.io from Notion or explicitly provided Markdown via Viblog, validate readiness and verify a live post.
---

# Innomad Post To Blog

## Notion source (default)

For a workflow dry run use `bun run creator dry-run "<ref>"`. This checks the live public body and validates the proposed version without granting approval, saving X files or writing remotely. Report `currentRendering` separately from the proposed update. Missing page IDs in legacy backups block backup replacement only.

Run `bun run creator inspect "<ref>"` in Creator, then `bun run creator publish "<page ID>"` for read-only validation. Check slug, tier, price and series. Only publish on explicit request for this version. Reuse the preview flags with `--apply --baseline "<baseline>"`.

- Use `--skip-review` only for explicit review bypass. This records publication without granting approval.
- `--update` acknowledges a verified existing article without a prior publication record. Never claim another page's slug. If both Notion series fields are empty, preserve the live series and order in the blog payload only. `--clear-series` requires an explicit request to remove an existing series. A known Viblog server hash goes in `--base-hash`, never use a Notion hash for it.
- Report URL, revision, verification and Notion writeback separately. On ambiguous results inspect both sides before proceeding. Never force or blindly retry.
- Do not create a local draft, rewrite frontmatter or run D1 for this path. See [Creator README](../../../README.md).

## Local Markdown only


Publish or update a local Markdown article through the current Viblog Publish API pipeline.

## Core Rule

Never publish when frontmatter changes are unconfirmed. If `prepare_frontmatter.ts` proposes any change, or even if the file is already valid, show the proposal and wait for explicit user confirmation before writing or publishing.

## Workflow

1. Resolve the Markdown file path.
2. Run prepare:

```bash
bun .agents/skills/inm-post-to-blog/scripts/prepare_frontmatter.ts /absolute/path/article.md
```

3. If the output has `blockingProblems`, stop and ask the user for the missing decision.
4. If frontmatter is missing, changed, ambiguous, or the user asks about the schema, read `references/frontmatter-contract.md`.
5. Show a concise confirmation block:

````markdown
将补全以下 frontmatter：

```yaml
title: ...
slug: ...
date: ...
summary: ...
tier: free
price: 0
category: finance
tags: [...]
cover: null
draft: false
pinned: false
series: null
seriesOrder: null
```

发布 URL 预计为：
https://innomad.io/<slug>/

确认后我会：
1. 写回源 Markdown frontmatter
2. 调用 Publish API validate/post
3. 验证 D1、详情页和文章列表
````

6. After confirmation, create a JSON payload with `confirmed: true`, `file`, and the exact confirmed `frontmatter`, then run:

```bash
bun .agents/skills/inm-post-to-blog/scripts/publish_article.ts --payload /tmp/inm-post-to-blog-payload.json
```

7. Verify:

```bash
bun .agents/skills/inm-post-to-blog/scripts/verify_publish.ts <slug> --source /absolute/path/article.md
```

8. Report URL, publish status, revisionId, title, category, author, verification summary, and whether source frontmatter changed.

## Environment

- Publish API: `PUBLISH_API_URL` and `PUBLISH_API_TOKEN`.
- Default `PUBLISH_API_URL`: `https://innomad.io`.
- Env loading order: shell env, `~/.env`, project `.env`, `.innomad-skills/inm-post-to-blog/.env`.
- Viblog root default: `/Users/innomad/lab/innomad-io/viblog`.
- Override Viblog root with `VIBLOG_ROOT` if the repo moves.

## File Rules

- Preserve the Markdown body exactly when writing frontmatter.
- Preserve unknown frontmatter fields where possible.
- Prefer `summary` for local authoring; publish-core maps it to `description`.
- Preserve `cover_image` if it is the only cover field.
- Reading external files is fine. Writing external files requires the normal Codex filesystem escalation.

## Failure Handling

- `tier: paid` with missing or non-positive `price`: stop before publishing.
- `series` without `seriesOrder`, or the reverse: stop before publishing.
- `draft: true`: do not publish unless the user explicitly confirms changing it to `false`.
- Publish API validation or conflict errors: stop and show the exact error. Use `force` only after user confirmation.
