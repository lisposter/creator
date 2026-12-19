import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { parse } from "yaml";
import { checkIdentity, editedBody, state, validate, versions } from "../scripts/article.ts";
import { convert } from "../scripts/markdown.ts";
import { imageType, download } from "../scripts/images.ts";
import { payload } from "../scripts/blog.ts";
import { prepareX } from "../scripts/x.ts";
import { redact } from "../scripts/creator.ts";
import { article, cdn, fixture, png, reviewed } from "./fixtures.ts";

let dir: string;
beforeEach(async () => {
  const tmp = resolve(import.meta.dir, "../tmp");
  await mkdir(tmp, { recursive: true });
  dir = await mkdtemp(join(tmp, "creator-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("Notion v2 preserves Chinese, headings, table cells, fenced literals, image captions and math", () => {
  const { body, pictures } = convert(
    '# 一\n\n<callout icon="💡">\n<span color="red">**提示**</span>\n</callout>\n\n' +
      '<table header-row="true"><tr><th>项目</th></tr><tr><td>甲|乙</td></tr></table>\n\n' +
      '```xml\n<toggle>![](not-real)</toggle>\n```\n\n公式 $a+b$ 和 `<unknown>`\n\n<image source="' +
      cdn +
      '/x.png">示例</image>',
  );
  expect(body).toContain("> 💡 **提示**");
  expect(body).toContain("| 甲\\|乙 |");
  expect(body).toContain("`<unknown>`");
  expect(body).toContain("<toggle>![](not-real)</toggle>");
  expect(body).toContain("$a+b$");
  expect(pictures.map((p) => p.caption)).toEqual(["示例"]);
  expect(() => convert("<columns>丢失</columns>")).toThrow();
  expect(() => convert("[错误](javascript:alert)")).toThrow();
});
test("version changes distinguish operations, review, publication and source identity", () => {
  const a = reviewed();
  Object.assign(a.records, {
    status: "published",
    published_hash: versions(a).publish,
    published_at: a.records.reviewed_at,
  });
  expect(state(a).effective).toBe("published");
  a.fields.pinned = true;
  expect(state(a)).toMatchObject({ effective: "reviewed", reviewed: true, published: false });
  a.raw += "\n\n新版本";
  expect(state(a)).toMatchObject({ effective: "needs_review", eligible: false });
  a.fields.tier = "paid";
  expect(() => validate(a)).toThrow("price");
  a.fields.price = 100;
  a.fields.series = "test";
  expect(() => validate(a)).toThrow("series");
});
test("first review preview has no writes; only accepted edits and slug are applied to the same page", async () => {
  const src = article();
  src.fields.slug = "";
  const { flow, writes, source } = await fixture(dir, src);
  const { a } = await flow.open("中文教程");
  const plan = {
    baseline: versions(a).baseline,
    fields: { slug: "first-guide" },
    edits: [{ old_str: "第一段", new_str: "通过的第一段" }],
  };
  await flow.review(a, plan);
  expect(writes()).toEqual([]);
  await flow.review(a, plan, true);
  expect(source.fields.slug).toBe("first-guide");
  expect(source.raw).toBe("通过的第一段\n\n第二段");
  expect(source.records.status).toBe("pending_review");
  expect(source.records.reviewed_hash).toBe("");
  expect(writes().every((w) => w.path.startsWith("/v1/pages/" + a.id))).toBeTrue();
});
test("stale confirmation, duplicate slug on another page of results and unexpected options stop writes", async () => {
  const { flow, source, writes, config } = await fixture(dir);
  const { a } = await flow.open("demo");
  const plan = { baseline: versions(a).baseline, approve: true };
  await expect(flow.review(a, { ...plan, fields: { tags: ["新增标签"] } }, true)).rejects.toThrow("选项");
  await expect(flow.review(a, { ...plan, fields: { slug: "new" } }, true)).rejects.toThrow("slug");
  config.duplicate = true;
  await expect(flow.review(a, plan, true)).rejects.toThrow("冲突");
  config.duplicate = false;
  source.raw = "我刚才修改了";
  await expect(flow.review(a, plan, true)).rejects.toThrow("变化");
  expect(writes()).toEqual([]);
});
test("backup ownership is checked even on legacy file names", async () => {
  const a = article();
  await writeFile(join(dir, "旧标题.md"), "---\nslug: demo\n---\n");
  await expect(checkIdentity([], a, dir)).rejects.toThrow("来源");
  await writeFile(join(dir, "旧标题.md"), "---\nslug: old\nnotion_page_id: " + a.id + "\n---\n");
  await expect(checkIdentity([], a, dir)).rejects.toThrow("冲突");
});
test("partial Markdown success never grants approval and truncation never reaches publish", async () => {
  const { flow, source, config } = await fixture(dir, reviewed());
  const { a } = await flow.open("demo");
  config.warn = true;
  const plan = {
    baseline: versions(a).baseline,
    approve: true,
    edits: [
      { old_str: "第一段", new_str: "改一" },
      { old_str: "第二段", new_str: "改二" },
    ],
  };
  await expect(flow.review(a, plan, true)).rejects.toThrow("warnings");
  expect(source.records.status).toBe("needs_review");
  expect(source.raw).toBe("改一\n\n第二段");
  expect(state(source).eligible).toBeFalse();
  config.missing = true;
  await expect(flow.open("demo")).rejects.toThrow("截断");
  expect(() => editedBody("xxxx", [{ old_str: "xx", new_str: "y" }])).toThrow();
  expect(() =>
    editedBody("abcd", [
      { old_str: "ab", new_str: "y" },
      { old_str: "bc", new_str: "z" },
    ]),
  ).toThrow();
});
test("fresh signed images and third-party cover go via PicList only after confirmation", async () => {
  const src = article(
    "示例\n\n![图片](https://prod-files-secure.s3.us-west-2.amazonaws.com/a.png?X-Amz-Signature=1)",
  );
  src.fields.cover = "https://other.example/cover.png";
  const { flow, source, writes, config } = await fixture(dir, src);
  const { a } = await flow.open("demo");
  const plan = {
    baseline: versions(a).baseline,
    edits: [{ old_str: "示例", new_str: "新示例" }],
    transferImages: true,
    approve: true,
  };
  await flow.review(a, plan);
  expect(writes()).toHaveLength(0);
  const result = await flow.review(a, plan, true);
  expect(result).toMatchObject({ approved: true, reviewed: true });
  expect(config.uploads).toBe(2);
  expect(source.raw).toBe("新示例\n\n![图片](" + cdn + "/picture-2.png)");
  expect(source.fields.cover).toBe(cdn + "/picture-1.png");
  expect(source.records.status).toBe("reviewed");
  expect(writes().filter((w) => w.path.endsWith("/markdown"))).toHaveLength(1);
});
test("failed images and non-hosted images block verification even with review bypass", async () => {
  const { flow, config, blog, writes, images } = await fixture(dir, article("![](" + cdn + "/bad.png)"));
  const { a } = await flow.open("demo");
  config.failedImages = true;
  await expect(flow.review(a, { approve: true, baseline: versions(a).baseline }, true)).rejects.toThrow(
    "图片",
  );
  await expect(flow.publish(a, blog, { skipReview: true })).rejects.toThrow("图片");
  expect(writes()).toHaveLength(0);
  expect(images.owned(cdn + ".bad.example/a")).toBeFalse();
  expect(() => imageType(png, "text/html")).toThrow();
  expect(imageType(png, "image/png")).toBe("png");
  await expect(download("https://127.0.0.1/a.png")).rejects.toThrow("私网");
});
test("publish validates the exact payload, finds page 58 and records the source version", async () => {
  const { flow, blog, source, log, writes } = await fixture(dir, reviewed());
  const { a } = await flow.open("demo");
  await flow.publish(a, blog);
  expect(writes()).toHaveLength(0);
  const result = await flow.publish(a, blog, {
    apply: true,
    baseline: versions(a).baseline,
    baseHash: "existing",
  });
  expect(result).toMatchObject({ published: true, verification: { listPage: 58 } });
  expect(source.records.published_hash).toBe(versions(a).publish);
  const post = log.find((r) => r.path.endsWith("/post"))!;
  expect(post.body.baseHash).toBe("existing");
  expect(post.body.markdown).toBe(payload(a));
  expect(post.body.markdown).not.toContain("reviewed_hash");
  expect(JSON.stringify(log)).not.toContain("test-blog");
});
test("direct post does not forge a review and later changes require review", async () => {
  const { flow, blog, source, writes } = await fixture(dir);
  const { a } = await flow.open("demo");
  const options = { apply: true, baseline: versions(a).baseline };
  await expect(flow.publish(a, blog, options)).rejects.toThrow("审核");
  expect(writes()).toHaveLength(0);
  await flow.publish(a, blog, { ...options, skipReview: true });
  expect(source.records).toMatchObject({ status: "published", reviewed_at: null, reviewed_hash: "" });
  expect(state(source).eligible).toBeFalse();
  source.raw += "\n\n未审";
  await flow.sync((await flow.open("demo")).a, true);
  expect(source.records.status).toBe("needs_review");
});
test("an edit during publish cannot be marked as live", async () => {
  const { flow, source, config, blog } = await fixture(dir, reviewed());
  const { a } = await flow.open("demo");
  config.editDuringPost = true;
  await flow.publish(a, blog, { apply: true, baseline: versions(a).baseline });
  expect(source.records.published_hash).toBe(versions(a).publish);
  expect(source.records.status).toBe("needs_review");
  expect(source.records.published_hash).not.toBe(versions(source).publish);
});
test("remote conflicts, unintended series removal and stale server results never record success", async () => {
  const { flow, config, blog, writes, source } = await fixture(dir, reviewed());
  const { a } = await flow.open("demo");
  const opts = { apply: true, baseline: versions(a).baseline, update: true };
  config.conflict = true;
  await expect(flow.publish(a, blog, opts)).rejects.toThrow("409");
  config.conflict = false;
  config.online = config.series = true;
  await expect(flow.publish(a, blog, opts)).rejects.toThrow("系列");
  expect(writes()).toHaveLength(0);
  config.stale = true;
  await expect(flow.publish(a, blog, { ...opts, clearSeries: true })).rejects.toThrow("版本");
  expect(source.records.published_at).toBeNull();
  expect(writes()).toHaveLength(1);
});
test("Page layout omits article index verification and keeps date string", async () => {
  const src = article();
  src.fields.type = "Page";
  src.fields.category = null;
  const { flow, blog, log } = await fixture(dir, reviewed(src));
  const { a } = await flow.open("demo");
  expect(parse(payload(a).split("---\n")[1])).toMatchObject({ layout: "page", date: "2026-12-15" });
  await flow.publish(a, blog, { apply: true, baseline: versions(a).baseline });
  expect(log.find((r) => r.path === "/articles/")).toBeUndefined();
});
test("X keeps the first illustration, resolves duplicate file names and never writes to Notion", async () => {
  const src = reviewed(article("# 导语\n\n![甲](" + cdn + "/1/x.png)\n\n![乙](" + cdn + "/2/x.png)"));
  const { images, writes } = await fixture(dir, src);
  const result = await prepareX(src, images, dir);
  const html = await Bun.file(result.html).text();
  expect(html).toContain("<h2>导语</h2>");
  expect(html).toContain("【image-01.png】");
  expect(html).toContain("【image-02.png】");
  expect(result.cover).toBeNull();
  expect(await Bun.file(result.contentImages[1].localPath).exists()).toBeTrue();
  expect(writes()).toHaveLength(0);
});
test("diagnostics redact supplied secrets and signed links", () => {
  const log = redact('Bearer secret https://example.com/a?key=private "hidden"', ["hidden"]);
  for (const s of ["secret", "private", "hidden"]) expect(log).not.toContain(s);
});

test("a confirmed pin update retains the existing review without marking it published", async () => {
  const src = reviewed();
  Object.assign(src.records, {
    status: "published",
    published_hash: versions(src).publish,
    published_at: src.records.reviewed_at,
  });
  const previous = { ...src.records };
  const { flow, source } = await fixture(dir, src);
  const { a } = await flow.open("demo");
  await flow.review(a, { baseline: versions(a).baseline, fields: { pinned: true } }, true);
  expect(source.fields.pinned).toBeTrue();
  expect(source.records).toEqual({ ...previous, status: "reviewed" });
  expect(state(source)).toMatchObject({ eligible: true, published: false });
});
test("missing remote slug on an article with publish history blocks insertion", async () => {
  const src = reviewed();
  src.records.published_at = src.records.reviewed_at;
  const { flow, blog, writes } = await fixture(dir, src);
  const { a } = await flow.open("demo");
  await expect(flow.publish(a, blog, { baseline: versions(a).baseline, apply: true })).rejects.toThrow(
    "阻止新建",
  );
  expect(writes()).toHaveLength(0);
});
test("repeated ambiguous URL in text and image blocks the upload before PicList", async () => {
  const { flow, writes } = await fixture(
    dir,
    article("![图](https://third.example/p.png)\n\n[下载](https://third.example/p.png)"),
  );
  const { a } = await flow.open("demo");
  await expect(
    flow.review(a, { baseline: versions(a).baseline, transferImages: true }, true),
  ).rejects.toThrow("不唯一");
  expect(writes()).toHaveLength(0);
});
test("a failed public page check leaves publication state alone", async () => {
  const { flow, source, blog, config, writes } = await fixture(dir, reviewed());
  config.failedDetail = true;
  const { a } = await flow.open("demo");
  await expect(flow.publish(a, blog, { baseline: versions(a).baseline, apply: true })).rejects.toThrow("503");
  expect(source.records.published_hash).toBe("");
  expect(writes().map((w) => w.path)).toEqual(["/api/admin/publish/post"]);
});

test("publishing an already verified version avoids both writes", async () => {
  const src = reviewed();
  Object.assign(src.records, {
    status: "published",
    published_hash: versions(src).publish,
    published_at: src.records.reviewed_at,
  });
  const { flow, blog, config, writes } = await fixture(dir, src);
  config.posted = true;
  const { a } = await flow.open("demo");
  await flow.publish(a, blog, { baseline: versions(a).baseline, apply: true });
  expect(writes()).toHaveLength(0);
});

test("XML entity encoding in rotating Notion signatures does not change the content version", () => {
  const signed = (stamp: string) =>
    article(
      '<image source="https://prod-files-secure.s3.us-west-2.amazonaws.com/photo.png?X-Amz-Date=123&amp;X-Amz-Signature=' +
        stamp +
        '" />\n\n<image source="' +
        cdn +
        '/chart.png">图表</image>',
    );
  expect(versions(signed("old"))).toEqual(versions(signed("new")));
  expect(convert(signed("new").raw).pictures.map((p) => p.caption)).toEqual(["", "图表"]);
});
