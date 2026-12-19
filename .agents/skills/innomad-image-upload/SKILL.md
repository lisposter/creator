---
name: innomad-image-upload
description: Transfer Notion body images and cover to PicList or upload local Markdown images and replace the references.
---

# Image Upload

## Notion images

Inspect `bun run creator inspect "<ref>"` in Creator. Show the non-hosted body images and cover. After authorization use the [review plan](../../../README.md) with `transferImages: true` and `approve: false` unless review is also complete. Preview first, then run `bun run creator review "<page ID>" --plan - --apply` with the same plan. Do not send signed URLs to PicList or log them. The following local Markdown path is separate.


Uploads local images referenced in markdown files to image hosting services and replaces local paths with remote URLs.

## Script Directory

Scripts in `scripts/` subdirectory. Replace `${SKILL_DIR}` with this SKILL.md's directory path.

| Script | Purpose |
|--------|---------|
| `scripts/main.ts` | Image upload CLI |

## Preferences (EXTEND.md)

Use Bash to check EXTEND.md existence (priority order):

```bash
# Check project-level first
test -f .innomad-skills/innomad-image-upload/EXTEND.md && echo "project"

# Then user-level (cross-platform: $HOME works on macOS/Linux/WSL)
test -f "$HOME/.innomad-skills/innomad-image-upload/EXTEND.md" && echo "user"
```

| Path | Location |
|------|----------|
| `.innomad-skills/innomad-image-upload/EXTEND.md` | Project directory |
| `$HOME/.innomad-skills/innomad-image-upload/EXTEND.md` | User home |

| Result | Action |
|--------|--------|
| Found | Read, parse, apply settings |
| Not found | Use defaults (PicList on `http://127.0.0.1:36677/upload`) |

**EXTEND.md Supports**: Uploader backend | API endpoint | Custom headers | Response field mapping

### Supported Backends

| Backend | Description |
|---------|-------------|
| PicList | PicGo enhanced version, same API, supports URL param for target bed (default `http://127.0.0.1:36677/upload`) |
| PicGo | Local PicGo App HTTP API |
| Custom API | Custom HTTP API (POST multipart/form-data) |

## Usage

```bash
npx -y bun ${SKILL_DIR}/scripts/main.ts <input> [options]
```

## Options

| Option | Short | Description | Default |
|--------|-------|-------------|---------|
| `<input>` | | Markdown file or image file | Required |
| `--uploader` | `-u` | Backend: piclist, picgo, custom | piclist |
| `--api` | `-a` | API endpoint URL | `http://127.0.0.1:36677/upload` |
| `--dry-run` | `-d` | Preview mode (list images, no upload) | false |
| `--json` | | JSON output | false |

## Examples

```bash
# Upload all local images in a markdown file
npx -y bun ${SKILL_DIR}/scripts/main.ts article.md

# Specify backend
npx -y bun ${SKILL_DIR}/scripts/main.ts article.md --uploader piclist

# Preview mode (list images without uploading)
npx -y bun ${SKILL_DIR}/scripts/main.ts article.md --dry-run

# Upload a single image file (returns URL)
npx -y bun ${SKILL_DIR}/scripts/main.ts image.png

# JSON output
npx -y bun ${SKILL_DIR}/scripts/main.ts article.md --json
```

## Workflow

1. Parse markdown, extract all local image references (`![](path)` and `![[path]]`)
2. Check image files exist, filter out remote URLs (http/https)
3. Upload each image to configured backend
4. Replace local paths with remote URLs in markdown
5. Output upload result report

## Extension Support

Custom configurations via EXTEND.md. See **Preferences** section for paths and supported options.
