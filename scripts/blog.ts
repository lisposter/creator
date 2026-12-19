import { DomUtils, parseDocument } from "htmlparser2";
import { stringify } from "yaml";
import { z } from "zod";
import { check, type Article } from "./article.ts";
import { convert } from "./markdown.ts";
import { request, type Transport } from "./notion.ts";
import { inspectRendering, seriesFromDetail } from "./render.ts";

export function payload(a: Article) {
  const { type, ...fields } = a.fields;
  return (
    "---\n" +
    stringify(
      { ...fields, layout: type.toLowerCase(), draft: false },
      { lineWidth: 0, defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" },
    ) +
    "---\n" +
    convert(a.raw).body
  );
}
const responseSchema = z.object({
  slug: z.string(),
  status: z.enum(["inserted", "updated", "unchanged"]),
  contentHash: z.string().min(1),
  revisionId: z.union([z.number(), z.string()]).optional(),
  warnings: z.array(z.unknown()).default([]),
});
type Result = z.infer<typeof responseSchema>;
export type PublishOptions = { baseHash?: string; force?: boolean };
export class Blog {
  private base: string;
  constructor(
    api: string,
    private token: string,
    private send: Transport = request,
  ) {
    const u = new URL(api);
    check(
      u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && u.pathname === "/",
      "发布地址应为 HTTPS 站点根地址",
    );
    this.base = u.origin;
  }
  async call(command: "validate" | "post", markdown: string, opts: PublishOptions = {}) {
    check(this.token, "缺少 PUBLISH_API_TOKEN");
    const res = await this.send(this.base + "/api/admin/publish/" + command, {
      method: "POST",
      headers: { Authorization: "Bearer " + this.token, "Content-Type": "application/json" },
      body: JSON.stringify({
        markdown,
        baseHash: opts.baseHash,
        force: command === "post" ? opts.force : undefined,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
      const code = data?.error?.code;
      throw new Error(
        "Viblog " + command + " HTTP " + res.status + (code && /^[a-z_]{1,60}$/.test(code) ? " " + code : ""),
      );
    }
    const result = responseSchema.parse(await res.json());
    check(!result.warnings.length, "Viblog 返回警告，请检查后继续");
    return { ...result, url: this.base + "/" + result.slug + "/" };
  }

  async html(path: string) {
    const res = await this.send(this.base + path, {
      method: "GET",
      redirect: "error",
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(15000),
    });
    check(res.status === 200, "站点验证失败 " + path + " HTTP " + res.status);
    return parseDocument(await res.text()).children;
  }
  async verifyList(slug: string) {
    const first = await this.html("/articles/");
    const links = (nodes: typeof first) =>
      DomUtils.getElementsByTagName("a", nodes).map((n) => (n.attribs.href ?? "").replace(this.base, ""));
    const match = (items: string[]) => items.includes("/" + slug + "/") || items.includes("/" + slug);
    const items = links(first);
    if (match(items)) return 1;
    const last = Math.max(1, ...items.map((p) => Number(p.match(/^\/articles\/page\/(\d+)\/?$/)?.[1] ?? 1)));
    check(last <= 500, "文章分页超出范围");
    // Older articles are near the end. Alternate between the two ends.
    const pages: number[] = [];
    for (let low = 2, high = last; low <= high; low++, high--) {
      pages.push(high);
      if (low !== high) pages.push(low);
    }
    for (let i = 0; i < pages.length; i += 3) {
      const hits = await Promise.all(
        pages
          .slice(i, i + 3)
          .map(async (p) => (match(links(await this.html("/articles/page/" + p + "/"))) ? p : null)),
      );
      const page = hits.find(Boolean);
      if (page) return page;
    }
    throw new Error("在文章索引中未找到 " + slug);
  }
  async plan(a: Article, options: { baseHash?: string; clearSeries?: boolean }) {
    const f = a.fields;
    check(!options.clearSeries || !f.series, "移除系列前需清空 Notion 的系列和序号");
    let article = a;
    let markdown = payload(a);
    const validate = async () => {
      const result = await this.call("validate", markdown, { baseHash: options.baseHash });
      check(result.slug === f.slug, "Viblog 校验返回了其他 slug");
      return result;
    };
    let expected = await validate();
    const existing = expected.status !== "inserted";
    check(
      existing || (!a.records.published_at && !a.records.published_hash && a.records.status !== "published"),
      "历史文章的 slug 在线上不存在，请先核对原链接，已阻止新建",
    );
    const nodes = existing ? await this.html("/" + f.slug + "/") : null;
    const liveSeries = nodes && seriesFromDetail(nodes);
    const inherited = !f.series && !options.clearSeries && !!liveSeries;
    if (inherited && liveSeries) {
      // Series metadata inherited from the site belongs to the outbound copy only.
      article = { ...a, fields: { ...f, ...liveSeries } };
      markdown = payload(article);
      expected = await validate();
      check(expected.status !== "inserted", "系列校验期间线上文章消失");
    }
    const currentRendering =
      nodes && f.tier === "free" ? inspectRendering(nodes, convert(a.raw), expected.url) : null;
    return {
      article,
      markdown,
      expected,
      liveSeries,
      inherited,
      currentRendering,
      unbound: existing && !a.records.published_hash,
    };
  }
  async verify(a: Article, markdown: string, posted: Result) {
    const f = a.fields;
    const again = await this.call("validate", markdown);
    check(
      again.slug === f.slug && again.status === "unchanged" && again.contentHash === posted.contentHash,
      "线上版本未匹配本次提交",
    );
    const nodes = await this.html("/" + f.slug + "/");
    const title = DomUtils.getElementsByTagName("title", nodes)[0];
    const canonical = DomUtils.getElementsByTagName("link", nodes).find((e) => e.attribs.rel === "canonical");
    const meta = DomUtils.getElementsByTagName("meta", nodes).find((e) => e.attribs.property === "og:title");
    check(
      title &&
        DomUtils.textContent(title).trim() === f.title &&
        meta?.attribs.content === f.title &&
        canonical?.attribs.href === this.base + "/" + f.slug + "/",
      "详情页标题或 canonical 不匹配",
    );
    const live = seriesFromDetail(nodes);
    check(
      (live?.series ?? null) === f.series && (live?.seriesOrder ?? null) === f.seriesOrder,
      "详情页系列或序号不匹配",
    );
    const rendering = f.tier === "free" ? inspectRendering(nodes, convert(a.raw), again.url) : null;
    check(!rendering || rendering.ok, "详情页正文渲染不匹配：" + JSON.stringify(rendering));
    const scripts = DomUtils.getElementsByTagName("script", nodes).filter(
      (n) => n.attribs.type === "application/ld+json",
    );
    if (f.type === "Post") {
      check(
        scripts.some((n) =>
          /"author"\s*:\s*(?:\[\s*)?(?:\{[^}]*"name"\s*:\s*)?"一挪迈"/.test(DomUtils.textContent(n)),
        ),
        "文章作者不匹配",
      );
    }
    return {
      detail: true,
      rendering,
      serverHash: again.contentHash,
      listPage: f.type === "Post" ? await this.verifyList(f.slug) : null,
    };
  }
}
