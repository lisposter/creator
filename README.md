# Innomad Creator

Innomad 一挪迈内容创作工作台。这里保存一挪迈自用的 Codex / Claude Skills，用来完成中文文章写作、审稿、封面、图片上传和多平台分发。

## 目录结构

```text
creator/
├── AGENTS.md                 # Agent 总指南：品牌身份、内容风格、行为规范
├── CLAUDE.md                 # Claude Code 入口指令
├── README.md
├── .agents/
│   ├── SKILLS.md             # 已安装 skill 清单
│   └── skills/               # 所有项目级 skills
├── .baoyu-skills/            # 保留的 baoyu 辅助 skill 项目配置
├── .innomad-skills/          # Innomad 自研 skill 项目配置
├── scripts/                  # Notion、审稿、图片、博客和 X 的共享入口
├── tests/                    # 本地模拟服务的工作流测试
├── data/
│   └── obsidian -> iCloud    # Obsidian Vault 符号链接，git ignored
└── posts/                    # 文章产出目录，git ignored
    └── {slug}/
        ├── article.md
        ├── imgs/
        └── *_cover.png
```

## 核心 Skills

| Skill | 用途 |
|---|---|
| `inm-writing` | 一挪迈中文写作：风格、结构、事实核查、ETF 开箱、表格转图规则 |
| `inm-review` | AI 审稿：语言校对、事实核查、frontmatter、后续图片/封面建议 |
| `inm-cover-image` | 一挪迈封面图生成：5:2 横图、ETF 开箱、金融教程等视觉 preset |
| `inm-watermark-image` | 原图叠加 3×3 防盗水印，保持内容与尺寸，输出 PNG |
| `innomad-image-upload` | Notion 图片和封面转存，或替换本地 Markdown 图片路径 |
| `inm-distribute` | 多平台分发：Blog、X、小红书、公众号 |
| `inm-post-to-x` | Markdown 转 X Article 富文本并复制到剪贴板 |
| `inm-post-to-blog` | Notion 或本地 Markdown 发布 / 更新 innomad.io |
| `inm-x-optimizer` | 基于 X 推荐机制优化推文 |

## 保留的辅助 Skills

| Skill | 用途 |
|---|---|
| `baoyu-compress-image` | 图片压缩、WebP / PNG 转换 |
| `baoyu-infographic` | 信息图生成 |
| `baoyu-markdown-to-html` | Markdown 转公众号 / 网页友好的 HTML |
| `baoyu-post-to-wechat` | 发布到微信公众号 |
| `baoyu-xhs-images` | 小红书图文图片生成 |
| `baoyu-comic` | 知识漫画生成 |
| `defuddle` | 网页正文提取为干净 Markdown |
| `obsidian-*` | Obsidian 笔记、Canvas、Bases、Markdown 支持 |
| `json-canvas` | 创建和编辑 Obsidian Canvas |
| `x-bookmarks` | 读取和整理 X / Twitter bookmarks |

## 推荐工作流

### 从 Notion 开始

Notion 是日常写作和修改的来源。用 Bun 1.3.13 或更新版本运行 `bun install --frozen-lockfile`。`bun run creator --help` 查看命令。`bun run typecheck` 和 `bun run test` 本地验证，不访问真实工作区、博客或 PicList。

沿用 shell、`~/.env` 和项目的本机配置，Bun 还会自动加载本地环境文件。密钥不要放在命令参数、计划、Git 或日志中。

| 环境变量 | 用途 |
|---|---|
| `NOTION_ACCESS_TOKEN` | 仅给目标库所需的读取和修改权限 |
| `NOTION_DATA_SOURCE_ID` 或 `NOTION_DATABASE_ID` | 前者优先。使用后者时数据库必须只有一个数据源 |
| `CREATOR_IMAGE_HOSTS` | 正式图床，默认 `imgs.innomad.io`。多个主机名以英文逗号分隔，按完整主机名匹配。仅这些主机名在解析到代理地址 `198.18.0.0/15` 时使用系统 HTTPS 连接，仍逐跳校验图床、证书、大小和图片格式。第三方下载只连接已检查的公网 IP |
| `PICLIST_API_URL` | 仅本机，默认 `http://127.0.0.1:36677/upload` |
| `PUBLISH_API_URL`、`PUBLISH_API_TOKEN` | 仅博客发布使用，站点默认 `https://innomad.io` |
| `CREATOR_BACKUP_DIR` | 可选的只读来源检查目录，默认使用本机已有的 `data/obsidian/30-Outputs/innomad.io`。本机无该目录时只检查 Notion，`inspect` 会标出检查范围 |

`bun run creator list --status pending_review` 按最近编辑排序。`bun run creator inspect "<标题、slug、链接或 ID>"` 只读输出 v2 正文、字段、版本、候选 slug 和图片。重名用页面链接，空 slug 先用链接或 ID。脚本分页检查全部非空 slug。无 `notion_page_id` 的旧文件列在 `legacyBackups`，允许审稿、博客发布和 X 转换，禁止自动覆盖备份。有明确页面归属冲突或重复 slug 时仍阻止处理。

### 只读预演

`bun run creator dry-run "ibkr-open-account"` 使用当前 Notion 原文检查图床、预检博客并在内存里核对 X 占位。它会发送正文到配置的 Viblog `validate` 接口，不调用发布、写回、上传、文件导出或剪贴板操作。待审稿也能预演，`eligible` 表示当前审核资格，不会因此变为已审核。

`expected.status` 是拟执行的发布动作。`currentRendering` 对比现有公开正文与拟发版本，若当前线上仍为旧版本，有差异属于正常情况。`rawImages` 或 `rawCallouts` 非零表示页面残留了未经解析的图片语法或提示框标签。新文章或非公开正文无法对比时返回 `null`。已知问题须在正式发布后重新验证。

### 审稿和图片

1. 在 Notion 写作，文风、事实和表格规则见 `inm-writing`。`inm-review` 负责校对和查证，在对话展示来源、修改理由、字段提议、图片和局部 diff。脚本只执行具体修改，不代替事实核查。
2. 从本轮 `inspect` 取 `baseline`。使用 `bun run creator review "<页面 ID>" --plan -` 从标准输入读取 JSON 预演。计划只包含本轮选中的修改，不生成 reviewed 副本。示例为一篇未设置 slug 的新稿。

```json
{
  "baseline": "复制本轮 inspect 返回的 baseline",
  "fields": { "slug": "ibkr-guide", "category": "finance" },
  "edits": [{ "old_str": "唯一的旧句子", "new_str": "确认后的新句子" }],
  "transferImages": true,
  "approve": false
}
```

3. 用户确认后，用相同输入和 `--apply` 执行。`fields` 和 `edits` 均可省略，禁止传状态和系统字段。仅在已确认整版通过时设置 `approve` 为 true。单独处理图片或只采纳部分修订时保持 false。编辑应当唯一、不重叠，使用原始 v2 语法。传输中请用带引号的 heredoc，避免 shell 解释正文。
4. `transferImages` 默认关闭。开启后处理当前正文和 `cover` 中所有非正式图床图片，临时下载到项目 tmp、交给 PicList 并验证外链。若只同意处理部分图片，不启用批量转存。支持 HTTPS PNG、JPEG、GIF、WebP、AVIF，单张上限 25 MB。正式链接也需可读。重复且无法唯一定位的引用须先区分。不要将脱敏的签名链接当作旧串。
5. 首审写入期间保持 `pending_review`，重审保持 `needs_review`。写回前复查版本，Markdown 精确替换后复读，最后记录审核时间和版本。Notion 不提供跨请求事务，遇到部分写入、超时、截断或不支持的块，先复读检查，不整页覆盖、不盲目重放。支持常规 Markdown、简单表格、代码、数学公式、提示框、图片和图注，颜色按正文格式简化。复杂分栏、折叠、附件等需先人工处理。

`reviewed_hash` 覆盖标题、slug、摘要、封面、type、正文和插图。`published_hash` 另含日期、分类、标签、付费设置、置顶及系列。直接在 Notion 改稿后，`bun run creator sync "<文章>"` 检查状态，`--apply` 才修改状态。没有后台监听。只改运营字段仍可沿用有效审核。相同图片 URL 覆盖文件不能通过正文 hash 识别，请更换 URL 或显式重审。

### 封面和配图

```text
1. 使用 inm-cover-image 读取全局视觉规则
2. 按文章类型加载对应 preset
3. 生成 5:2 横向封面，预留安全区，避免文字贴边、重叠、截断
4. 表格图按 inm-writing 的 table image 规则生成，保留无水印原图
5. 需要防盗水印时使用 inm-watermark-image：3×3、22°、#707070、默认 11% 透明度；只叠加水印，密集区域减淡，另存 PNG
6. 使用 innomad-image-upload 上传并替换为 CDN 链接；X 交付本地图片供手动插入
```

### 分发和博客更新

- `bun run creator publish "<文章>"` 只执行预检，向 Viblog 的 validate 发送待发版本，不发布、不回写。用户明确要求上线时对已核对的同一版本加 `--apply --baseline "<预检返回值>"`。仅当用户明确要求跳过审核时，两步都加 `--skip-review`。直接上线不填写审核记录，未审版本不能用于 X 或作为已审核备份。
- 旧稿缺少发布记录时，核对在线身份后用 `--update`。Notion 系列和序号均为空时，默认沿用线上系列和序号，重新校验实际发送的 Markdown。`inherited` 为 true 时仅博客使用继承值，不补写 Notion 选项，`published_hash` 跟踪 Notion 源版本。无法确认已有系列序号时停止。仅明确要求移出时加 `--clear-series`。已知服务端版本可用 `--base-hash` 防止并发覆盖，此值与 Notion 的两个 hash 都不同。现有 API 不返回旧稿的服务端版本，缺少该值时无法排除博客后台同时改稿。
- 发布后核对公开正文区域实际生成的插图、各级标题、链接及顺序，排除封面、导航和脚本。验证失败不写入发布记录。已成功提交的内容不会自动回滚。付费和会员正文不可公开读取，跳过正文比对。
- 博客直接使用 HTTPS 校验、提交、再次校验服务端版本和公开详情。Post 验证作者和分页索引，Page 使用 `layout: page` 并跳过文章列表。二者均要求日期。成功后记录发出的源版本，期间改稿不会把新稿标成已发布。遇到结果不明先检查线上和 Notion。
- `bun run creator x "<文章>" --copy` 将有效审核版本转换为富文本，下载封面和正文插图到 `posts/{slug}/platforms/x/`，输出行号、占位和绝对路径。去掉 `--copy` 仅生成本地文件。用户在 X 手动粘贴和发布，不操作 X 账号，不回写状态。
- 明确指定本地 Markdown 时沿用各 skill 的文件入口和确认流程。历史数据整理和 GitHub 定时备份另行实施。

## 品牌规则

- 品牌名：Innomad 一挪迈
- X：`@innomad_io`
- 防盗水印：`Innomad一挪迈 /  innomad.com`（斜线后两个空格）
- 投资类文章保留 DYOR 免责声明
- 文末常用「一挪迈的思考」或「一挪迈的总结」
- 专业术语保留英文，首次出现时给中文解释

## 内容风格

完整写作风格已经内置到 `inm-writing/references/global-style.md`，不依赖外部临时文件。

一句话原则：保留事实、机制和判断，用朋友聊天式的表达讲清楚；可以有程序员式的拆解思维，不带入程序员视角的技术概念，删掉不能帮助读者理解的聪明话，不强凑金句。

## 图片上传

PicList / 图床默认用于把本地图片替换为 CDN 链接。GitHub 图床通常不会覆盖同名文件；需要替换旧图时，优先使用带版本号的新文件名。
