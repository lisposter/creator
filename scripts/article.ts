import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { stableText } from "./markdown.ts";

export const status = z.enum(["draft", "pending_review", "needs_review", "reviewed", "published"]);
export const fields = z.strictObject({
  title: z.string().max(2000),
  slug: z.string().max(2000),
  date: z.iso.date().nullable(),
  summary: z.string().max(2000),
  cover: z.string().nullable(),
  category: z.enum(["finance", "tech", "nomad"]).nullable(),
  tags: z.array(z.string().min(1)).transform((xs) => [...new Set(xs)].sort()),
  tier: z.enum(["free", "premium", "paid"]),
  price: z.number().nonnegative(),
  pinned: z.boolean(),
  series: z.string().min(1).nullable(),
  seriesOrder: z.number().int().positive().nullable(),
  type: z.enum(["Post", "Page"]),
});
export type Fields = z.infer<typeof fields>;
export type Records = {
  status: z.infer<typeof status>;
  reviewed_at: string | null;
  reviewed_hash: string;
  published_at: string | null;
  published_hash: string;
};
export interface Article {
  id: string;
  fields: Fields;
  records: Records;
  raw: string;
}
export type Entry = Pick<Fields, "title" | "slug"> & {
  id: string;
  status: Records["status"];
  edited: string;
};
export type Edit = { old_str: string; new_str: string };
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
export function idOf(s: string) {
  return s.replaceAll("-", "").toLowerCase();
}
export function digest(data: unknown) {
  return "sha256:v1:" + createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

// Compare each recorded hash to its own projection. A new pin invalidates the
// publication, but does not invalidate an editorial decision.
export function versions(a: Article) {
  const f = fields.parse(a.fields);
  const { title, slug, summary, cover, type } = f;
  const body = stableText(a.raw);
  const review = digest({ title, slug, summary, cover: stableText(cover ?? ""), type, body });
  const publish = digest({ ...f, cover: stableText(cover ?? ""), body });
  const baseline = digest({ page: idOf(a.id), publish, records: a.records });
  return { review, publish, baseline };
}
export function state(a: Article) {
  const v = versions(a),
    r = a.records;
  const reviewed = !!r.reviewed_at && v.review === r.reviewed_hash;
  const published = !!r.published_at && v.publish === r.published_hash;
  let effective = r.status;
  if (r.status === "reviewed" || r.status === "published") {
    effective = published ? "published" : reviewed ? "reviewed" : "needs_review";
  }
  return {
    ...v,
    reviewed,
    published,
    effective,
    eligible: reviewed && ["published", "reviewed"].includes(effective),
  };
}

export function validate(a: Article) {
  const f = fields.parse(a.fields);
  check(f.title.trim() && a.raw.trim(), "标题或正文为空");
  check(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(f.slug), "slug 应为小写英文、数字和连字符");
  check(f.date, "缺少 date");
  check(f.type === "Page" || f.category, "文章缺少 category");
  check(f.tier === "paid" ? f.price > 0 : f.price === 0, "tier 和 price 不匹配");
  check(Boolean(f.series) === (f.seriesOrder != null), "series 和 seriesOrder 必须同时设置或留空");
}
export function locate(entries: Entry[], query: string) {
  const uuid = query
    .split(/[?#]/)[0]
    .match(/([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/i)?.[1];
  const matches =
    uuid && (/^https?:\/\//.test(query) || uuid === query)
      ? entries.filter((e) => idOf(e.id) === idOf(uuid))
      : entries.filter((e) => e.slug === query || e.title === query);
  check(matches.length === 1, matches.length ? "匹配多篇，请按页面链接指定" : "当前文章库找不到页面");
  return matches[0];
}

export async function checkIdentity(
  entries: Entry[],
  a: Article,
  backupDir?: string,
  purpose: "workflow" | "backup" = "workflow",
) {
  const { slug } = a.fields;
  check(
    !entries.some((e) => e.slug.trim().toLowerCase() === slug && idOf(e.id) !== idOf(a.id)),
    "Notion slug 冲突，禁止覆盖",
  );
  const legacyBackups: string[] = [];
  if (!backupDir) {
    check(purpose !== "backup", "备份前必须检查目标目录");
    return legacyBackups;
  }
  // Read-only: old backups can have a title as filename. Never infer ownership by title.
  for (const file of await readdir(backupDir)) {
    if (!file.endsWith(".md")) continue;
    const source = await readFile(join(backupDir, file), "utf8");
    const fm = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
    let meta;
    try {
      meta = fm && parse(fm);
    } catch {
      throw new Error("无法校验备份文件的 slug 和来源：" + file);
    }
    const owner = idOf(String(meta?.notion_page_id ?? "").trim());
    const previous = meta?.slug ?? file.slice(0, -3);
    if (previous === slug || file === slug + ".md" || owner === idOf(a.id)) {
      check(previous === slug && (!owner || owner === idOf(a.id)), "备份来源或 slug 冲突：" + file);
      if (!owner) {
        check(purpose !== "backup", "旧备份缺少来源，禁止覆盖：" + file);
        legacyBackups.push(file);
      }
    }
  }
  return legacyBackups;
}

export function editedBody(raw: string, edits: Edit[]) {
  const ranges = edits
    .map(({ old_str, new_str }) => {
      const start = raw.indexOf(old_str);
      check(old_str && start >= 0 && raw.lastIndexOf(old_str) === start, "正文原文未匹配或匹配不唯一");
      return { start, end: start + old_str.length, new_str };
    })
    .sort((a, b) => b.start - a.start);
  let limit = raw.length;
  for (const { start, end, new_str } of ranges) {
    check(end <= limit, "正文修改重叠");
    raw = raw.slice(0, start) + new_str + raw.slice(end);
    limit = start;
  }
  return raw;
}
