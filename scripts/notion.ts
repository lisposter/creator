import { z } from "zod";
import {
  check,
  fields,
  idOf,
  status,
  type Article,
  type Edit,
  type Entry,
  type Fields,
  type Records,
} from "./article.ts";

export type Transport = (url: string, init: RequestInit) => Promise<Response>;
export const request: Transport = (url, init) => fetch(url, init);
const kinds = {
  title: "title",
  slug: "rich_text",
  date: "date",
  summary: "rich_text",
  cover: "url",
  type: "select",
  status: "status",
  category: "select",
  tags: "multi_select",
  pinned: "checkbox",
  tier: "multi_select",
  price: "number",
  series: "select",
  seriesOrder: "number",
  reviewed_hash: "rich_text",
  reviewed_at: "date",
  published_hash: "rich_text",
  published_at: "date",
} as const;
const named = z.object({ name: z.string() });
const rich = z.array(z.object({ plain_text: z.string() }));
const pageSchema = z.object({
  id: z.string(),
  last_edited_time: z.string(),
  archived: z.boolean().optional(),
  in_trash: z.boolean().optional(),
  parent: z.object({ data_source_id: z.string() }),
  properties: z.record(z.string(), z.record(z.string(), z.unknown())),
});
type Page = z.infer<typeof pageSchema>;
type Key = keyof typeof kinds;
function read(page: Page, key: Key) {
  const kind = kinds[key],
    prop = page.properties[key];
  check(prop?.type === kind && !prop.has_more, "属性不完整或类型不匹配：" + key);
  const value = prop[kind];
  switch (kind) {
    case "title":
    case "rich_text":
      return rich
        .parse(value)
        .map((r) => r.plain_text)
        .join("");
    case "date": {
      if (value === null) return null;
      const { start } = z.object({ start: z.string() }).parse(value);
      return key === "date" ? start : new Date(start).toISOString();
    }
    case "select":
    case "status":
      return named.nullable().parse(value)?.name ?? null;
    case "multi_select":
      return z
        .array(named)
        .parse(value)
        .map((x) => x.name);
    case "number":
      return z.number().nullable().parse(value);
    case "checkbox":
      return z.boolean().parse(value);
    case "url":
      return z.string().nullable().parse(value);
  }
}
function decode(page: Page, raw: string): Article {
  const data = Object.fromEntries(Object.keys(kinds).map((k) => [k, read(page, k as Key)]));
  const { status: s, reviewed_hash, reviewed_at, published_hash, published_at, ...f } = data;
  const tiers = f.tier as string[];
  check(tiers.length <= 1, "tier 只能选一项");
  const normalized = fields.parse({
    ...f,
    tier: tiers[0] ?? "free",
    price: f.price ?? 0,
    category: (f.category as string | null)?.toLowerCase() ?? null,
  });
  return {
    id: page.id,
    fields: normalized,
    raw,
    records: { status: status.parse(s), reviewed_hash, reviewed_at, published_hash, published_at } as Records,
  };
}
const envelope = z.object({
  markdown: z.string(),
  truncated: z.boolean(),
  unknown_block_ids: z.array(z.string()).default([]),
  warnings: z.array(z.unknown()).optional(),
});
const schema = z.object({ properties: z.record(z.string(), z.record(z.string(), z.unknown())) });
export class Notion {
  private constructor(
    private token: string,
    readonly source: string,
    private send: Transport,
  ) {}
  private choices = new Map<string, string[]>();

  static async connect(config: { token: string; database?: string; source?: string }, send = request) {
    check(
      config.token && (config.source || config.database),
      "请配置 NOTION_ACCESS_TOKEN 和 NOTION_DATA_SOURCE_ID 或 NOTION_DATABASE_ID",
    );
    let source = config.source;
    if (!source) {
      const result = await new Notion(config.token, "", send).call(
        "databases/" + encodeURIComponent(config.database!),
      );
      const sources = z.array(z.object({ id: z.string() })).parse(result.data_sources);
      check(sources.length === 1, "请用 NOTION_DATA_SOURCE_ID 指定唯一文章库");
      source = sources[0].id;
    }
    check(/^[a-f0-9]{32}$/.test(idOf(source)), "无效的 Notion data source ID");
    const client = new Notion(config.token, source, send);
    const { properties } = schema.parse(await client.call("data_sources/" + source));
    for (const [key, kind] of Object.entries(kinds)) {
      check(properties[key]?.type === kind, "现有 Notion 字段不匹配：" + key);
      if (["status", "select", "multi_select"].includes(kind)) {
        const { options } = z.object({ options: z.array(named) }).parse(properties[key][kind]);
        client.choices.set(
          key,
          options.map((o) => o.name),
        );
      }
    }
    check(
      status.options.every((s) => client.choices.get("status")!.includes(s)),
      "Notion 状态选项不匹配",
    );
    return client;
  }

  private async call(route: string, method = "GET", data?: unknown) {
    for (let attempt = 0; ; attempt++) {
      const response = await this.send("https://api.notion.com/v1/" + route, {
        method,
        headers: {
          Authorization: "Bearer " + this.token,
          "Notion-Version": "2025-09-03",
          "Content-Type": "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        body: data === undefined ? undefined : JSON.stringify(data),
      });
      if ([429, 529].includes(response.status) && method !== "PATCH" && attempt < 3) {
        const wait = Number(response.headers.get("retry-after") || "1");
        if (wait > 0 && wait <= 60) {
          await Bun.sleep(wait * 1000);
          continue;
        }
      }
      check(
        response.ok && response.status !== 202,
        "Notion " +
          method +
          " " +
          response.status +
          (method === "PATCH" ? "，请复读检查实际结果，勿直接重放" : ""),
      );
      const payload = z.record(z.string(), z.unknown()).parse(await response.json());
      check(
        payload.warnings == null || (Array.isArray(payload.warnings) && !payload.warnings.length),
        "Notion 返回 warnings，可能只成功一部分，请复读后重新确认",
      );
      return payload;
    }
  }

  private page(value: unknown) {
    const p = pageSchema.parse(value);
    check(
      !p.archived && !p.in_trash && idOf(p.parent.data_source_id) === idOf(this.source),
      "页面已归档或已移出文章库",
    );
    return p;
  }

  async list(): Promise<Entry[]> {
    const entries: Entry[] = [];
    const cursors = new Set<string>();
    let start_cursor: string | undefined;
    while (true) {
      const result = await this.call("data_sources/" + this.source + "/query", "POST", {
        page_size: 100,
        start_cursor,
      });
      check(
        Array.isArray(result.results) && typeof result.has_more === "boolean" && !result.truncated,
        "文章库分页不完整",
      );
      for (const item of result.results) {
        const p = this.page(item);
        entries.push({
          id: p.id,
          edited: p.last_edited_time,
          slug: String(read(p, "slug")),
          title: String(read(p, "title")),
          status: status.parse(read(p, "status")),
        });
      }
      if (!result.has_more) return entries;
      start_cursor = z.string().min(1).parse(result.next_cursor);
      check(!cursors.has(start_cursor), "Notion 游标重复");
      cursors.add(start_cursor);
    }
  }

  private async markdown(id: string, visited = new Set<string>()): Promise<string> {
    check(!visited.has(id) && visited.size < 50, "正文截断，无法安全补读");
    visited.add(id);
    const data = envelope.parse(await this.call("pages/" + id + "/markdown?markdown_version=v2"));
    let body = data.markdown;
    check(!data.truncated || data.unknown_block_ids.length, "正文截断且缺少定位信息");
    for (const child of data.unknown_block_ids) {
      const matches = [...body.matchAll(/<unknown\b[^>]*(?:\/>|>[^<]*<\/unknown>)/g)].filter((m) =>
        idOf(m[0]).includes(idOf(child)),
      );
      check(matches.length === 1 && /^[a-f0-9]{32}$/.test(idOf(child)), "未知块无法唯一定位");
      const nested = await this.markdown(child, visited);
      check(nested.trim(), "未知块不能安全补读");
      body = body.replace(matches[0][0], () => nested.trimEnd());
    }
    return body;
  }

  async get(id: string): Promise<Article> {
    const path = "pages/" + id;
    const first = this.page(await this.call(path));
    const raw = await this.markdown(id);
    const last = this.page(await this.call(path));
    check(
      idOf(first.id) === idOf(id) &&
        idOf(last.id) === idOf(id) &&
        first.last_edited_time === last.last_edited_time &&
        JSON.stringify(decode(first, "")) === JSON.stringify(decode(last, "")),
      "读取期间页面发生变化，请重新检查",
    );
    return decode(last, raw);
  }

  properties(changes: Partial<Fields & Records>) {
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(changes)) {
      const kind = kinds[key as Key];
      check(kind, "禁止写入未知字段");
      const option = (v: string) => {
        const choices = this.choices.get(key)!;
        const name =
          key === "category" ? choices.find((o) => o.toLowerCase() === v) : choices.find((o) => o === v);
        check(name, key + " 使用了不存在的选项");
        return { name };
      };
      let payload: unknown = value;
      if (kind === "title" || kind === "rich_text")
        payload = value ? [{ type: "text", text: { content: value } }] : [];
      if (kind === "select" || kind === "status") payload = value ? option(String(value)) : null;
      if (kind === "multi_select") payload = (Array.isArray(value) ? value : [String(value)]).map(option);
      if (kind === "date") payload = value ? { start: value } : null;
      props[key] = { [kind]: payload };
    }
    return props;
  }
  async patch(id: string, changes: Partial<Fields & Records>) {
    if (Object.keys(changes).length)
      await this.call("pages/" + id, "PATCH", { properties: this.properties(changes) });
  }
  async edit(id: string, edits: Edit[]) {
    if (edits.length)
      await this.call("pages/" + id + "/markdown", "PATCH", {
        type: "update_content",
        markdown_version: "v2",
        update_content: { content_updates: edits },
      });
  }
}
