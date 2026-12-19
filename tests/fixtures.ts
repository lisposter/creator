import { expect } from "bun:test";
import { parse } from "yaml";
import { status, versions, type Article } from "../scripts/article.ts";
import { Notion, type Transport } from "../scripts/notion.ts";
import { Blog } from "../scripts/blog.ts";
import { Images } from "../scripts/images.ts";
import { Workflow } from "../scripts/workflow.ts";

const source = "a".repeat(32);
const id = "b".repeat(32);
const now = "2026-12-01T00:00:00.000Z";
export const cdn = "https://imgs.innomad.io";
export const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lB8AAAAASUVORK5CYII=",
  "base64",
);
export function article(raw = "第一段\n\n第二段"): Article {
  return {
    id,
    raw,
    fields: {
      title: "中文教程",
      slug: "demo",
      summary: "摘要",
      date: "2026-12-15",
      category: "finance",
      tags: ["投资"],
      pinned: false,
      tier: "free",
      price: 0,
      series: null,
      seriesOrder: null,
      cover: null,
      type: "Post",
    },
    records: {
      status: "pending_review",
      reviewed_hash: "",
      reviewed_at: null,
      published_hash: "",
      published_at: null,
    },
  };
}
export function reviewed(a = article()) {
  a.records.status = "reviewed";
  a.records.reviewed_at = now;
  a.records.reviewed_hash = versions(a).review;
  return a;
}

const types: Record<string, string> = {
  title: "title",
  slug: "rich_text",
  summary: "rich_text",
  date: "date",
  category: "select",
  tags: "multi_select",
  pinned: "checkbox",
  tier: "multi_select",
  price: "number",
  series: "select",
  seriesOrder: "number",
  cover: "url",
  type: "select",
  status: "status",
  reviewed_hash: "rich_text",
  reviewed_at: "date",
  published_hash: "rich_text",
  published_at: "date",
};
const choices: Record<string, string[]> = {
  category: ["Finance", "Tech", "Nomad"],
  tags: ["投资", "工具"],
  tier: ["paid", "premium", "free"],
  series: ["ibkr"],
  type: ["Post", "Page"],
  status: status.options,
};
function prop(key: string, value: unknown) {
  const type = types[key];
  let data: unknown = value;
  if (["rich_text", "title"].includes(type)) data = value ? [{ plain_text: value }] : [];
  if (type === "multi_select")
    data = (!value || value === "free" ? [] : Array.isArray(value) ? value : [value]).map((name) => ({
      name,
    }));
  if (type === "select" || type === "status")
    data = value ? { name: key === "category" && value === "finance" ? "Finance" : value } : null;
  if (type === "date")
    data = value ? { start: key === "date" ? value : String(value).replace(/Z$/, "+00:00") } : null;
  return { type, [type]: data };
}

// There is no network fallback. Unexpected paths, credentials and methods fail the test.
export async function fixture(temp: string, a = article()) {
  const log: { path: string; method: string; body: any }[] = [];
  const config = {
    warn: false,
    duplicate: false,
    missing: false,
    conflict: false,
    failedDetail: false,
    online: false,
    series: false,
    order: 1 as number | null,
    html: null as string | null,
    posted: false,
    editDuringPost: false,
    failedImages: false,
    stale: false,
    uploads: 0,
  };
  const page = () => ({
    id,
    parent: { data_source_id: source },
    last_edited_time: now,
    properties: Object.fromEntries(
      Object.entries({ ...a.fields, ...a.records }).map(([k, v]) => [k, prop(k, v)]),
    ),
  });
  let reads = 0;
  const send: Transport = async (address, init) => {
    const url = new URL(address);
    const path = url.pathname,
      method = init.method!,
      body = init.body ? JSON.parse(String(init.body)) : null;
    const auth = new Headers(init.headers).get("authorization");
    log.push({ path, method, body });
    const json = Response.json;
    if (url.hostname === "api.notion.com") {
      expect(auth).toBe("Bearer test-notion");
      if (path === "/v1/databases/mock") return json({ data_sources: [{ id: source }] });
      if (path === "/v1/data_sources/" + source)
        return json({
          properties: Object.fromEntries(
            Object.entries(types).map(([key, type]) => [
              key,
              { type, [type]: { options: choices[key]?.map((name) => ({ name })) } },
            ]),
          ),
        });
      if (path === "/v1/data_sources/" + source + "/query" && method === "POST") {
        if (config.duplicate && !body.start_cursor)
          return json({ results: [page()], has_more: true, next_cursor: "again" });
        return json({
          results: [{ ...page(), id: config.duplicate ? "c".repeat(32) : id }],
          has_more: false,
        });
      }
      if (path === "/v1/pages/" + id + "/markdown") {
        if (method === "GET") {
          expect(url.searchParams.get("markdown_version")).toBe("v2");
          a.raw = a.raw.replace(/X-Amz-Signature=\d+/g, "X-Amz-Signature=" + ++reads);
          return json({ markdown: a.raw, truncated: config.missing, unknown_block_ids: [] });
        }
        expect(body.type).toBe("update_content");
        expect(body.markdown_version).toBe("v2");
        for (const e of body.update_content.content_updates) {
          expect(a.raw).toContain(e.old_str);
          a.raw = a.raw.replace(e.old_str, () => e.new_str);
          if (config.warn) return json({ warnings: [{ code: "no_match" }] });
        }
        return json({ markdown: a.raw });
      }
      if (path === "/v1/pages/" + id) {
        if (method === "PATCH") {
          expect(Object.keys(body)).toEqual(["properties"]);
          for (const [key, val] of Object.entries<any>(body.properties)) {
            const kind = types[key],
              p = val[kind];
            let value: unknown = p;
            if (["rich_text", "title"].includes(kind)) value = p[0]?.text.content ?? "";
            if (["status", "select"].includes(kind)) value = p?.name ?? null;
            if (kind === "date") value = p.start;
            if (kind === "multi_select")
              value = key === "tier" ? p[0].name : p.map((o: { name: string }) => o.name);
            Object.assign(key in a.fields ? a.fields : a.records, { [key]: value });
          }
        }
        return json(page());
      }
    } else if (url.hostname === "127.0.0.1" && path === "/upload") {
      expect(auth).toBeNull();
      expect(await Bun.file(body.list[0]).exists()).toBeTrue();
      return json({ success: true, result: [cdn + "/picture-" + ++config.uploads + ".png"] });
    } else if (url.hostname === "blog.example") {
      if (path.startsWith("/api/admin/publish/")) {
        expect(auth).toBe("Bearer test-blog");
        if (config.conflict) return json({ error: { code: "content_conflict" } }, { status: 409 });
        const status = config.posted && !config.stale ? "unchanged" : config.online ? "updated" : "inserted";
        if (path.endsWith("/post")) {
          const fields = parse(body.markdown.split("---\n")[1]);
          config.series = !!fields.series;
          config.order = fields.seriesOrder;
          config.posted = true;
          if (config.editDuringPost) a.raw += "\n\n发布中新增";
        }
        return json({ slug: a.fields.slug, status, contentHash: "remote", revisionId: 42, warnings: [] });
      }
      expect(auth).toBeNull();
      if (path === "/demo/")
        return new Response(
          '<title>中文教程</title><meta property="og:title" content="中文教程">' +
            '<link rel="canonical" href="https://blog.example/demo/"><script type="application/ld+json">{"author":{"name":"一挪迈"}}</script>' +
            "<article><header>" +
            (config.series
              ? '<p>属于系列<!-- --> <a href="/series/ibkr/">手册</a>' +
                (config.order ? " · 第 <!-- -->" + config.order + "<!-- --> 篇" : "") +
                "</p>"
              : "") +
            '</header><div class="markdown article-content" data-markdown-copy-root="example">' +
            (config.html ?? Bun.markdown.html(a.raw)) +
            "</div></article>",
          { status: config.failedDetail ? 503 : 200 },
        );
      if (path === "/articles/") return new Response('<a href="/articles/page/60/">60</a>');
      if (path.startsWith("/articles/page/"))
        return new Response(path.endsWith("/58/") ? '<a href="/demo/">中文教程</a>' : "");
    }
    throw new Error("Unexpected request " + method + " " + path);
  };
  const images = new Images(
    "imgs.innomad.io",
    temp,
    undefined,
    async () => {
      if (config.failedImages) throw Error("unreachable");
      return { bytes: png, ext: "png" };
    },
    send,
  );
  const db = await Notion.connect({ token: "test-notion", database: "mock" }, send);
  const flow = new Workflow(db, images);
  const blog = new Blog("https://blog.example", "test-blog", send);
  return {
    config,
    flow,
    db,
    images,
    blog,
    log,
    source: a,
    writes: () => log.filter((e) => e.method === "PATCH" || e.path.endsWith("/post") || e.path === "/upload"),
  };
}
