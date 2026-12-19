import { z } from "zod";
import { generateSlug, isGenericSlug } from "../.agents/skills/inm-post-to-blog/scripts/shared.ts";
import {
  check,
  checkIdentity,
  editedBody,
  fields,
  locate,
  state,
  validate,
  versions,
  type Article,
  type Entry,
  type Records,
} from "./article.ts";
import { convert, stableText, stableUrl } from "./markdown.ts";
import type { Notion } from "./notion.ts";
import { Images, replaceImages, urls } from "./images.ts";
import { Blog } from "./blog.ts";
import { renderX } from "./x.ts";

export const planSchema = z.strictObject({
  baseline: z.string().min(1),
  fields: fields.partial().default({}),
  edits: z.array(z.strictObject({ old_str: z.string().min(1), new_str: z.string() })).default([]),
  transferImages: z.boolean().default(false),
  approve: z.boolean().default(false),
});
export type Plan = z.input<typeof planSchema>;
type Store = Pick<Notion, "get" | "list" | "patch" | "edit" | "properties">;
function eventTime() {
  const time = new Date();
  time.setUTCSeconds(0, 0);
  return time.toISOString();
}
function assertSame(a: Article, b: Article) {
  check(versions(a).baseline === versions(b).baseline, "页面已变化或写回结果不一致，请重新读取差异");
}
function staged(a: Article, input: Plan) {
  const plan = planSchema.parse(input);
  check(plan.baseline === versions(a).baseline, "确认基线已过期，请重新审阅");
  const updated = fields.parse({ ...a.fields, ...plan.fields });
  check(!a.fields.slug || updated.slug === a.fields.slug, "已有 slug 不能在审稿中修改");
  check(a.fields.slug || !a.records.published_at, "已发布文章缺失 slug，须单独核对来源");
  const expected = { ...a, fields: updated, raw: editedBody(a.raw, plan.edits) };
  validate(expected);
  convert(expected.raw);
  return { plan, expected };
}
export class Workflow {
  constructor(
    readonly db: Store,
    readonly images: Images,
    readonly backupDir?: string,
  ) {}
  async open(query: string) {
    const entries = await this.db.list();
    const target = locate(entries, query);
    const a = await this.db.get(target.id);
    check(a.fields.slug === target.slug && a.fields.title === target.title, "查询期间文章身份变化");
    return { a, entries };
  }
  inspect(a: Article, entries: Entry[]) {
    const generated = generateSlug(a.fields.title, a.raw, "");
    const slug = a.fields.slug || (isGenericSlug(generated) ? null : generated);
    const conflicts = entries.filter((e) => e.id !== a.id && slug && e.slug.trim().toLowerCase() === slug);
    let images, problem;
    try {
      images = this.imageReport(a);
    } catch (e) {
      problem = (e as Error).message;
    }
    return {
      page: a.id,
      fields: a.fields,
      records: a.records,
      ...state(a),
      slugProposal: slug,
      conflicts,
      images,
      problem,
      notionMarkdown: stableText(a.raw),
    };
  }
  private imageReport(a: Article) {
    return urls(a).map((url) => ({ url, transfer: !this.images.owned(url) }));
  }
  private async recheck(a: Article) {
    const live = await this.db.get(a.id);
    assertSame(a, live);
    return live;
  }
  private async record(a: Article, changes: Partial<Records>) {
    await this.db.patch(a.id, changes);
    const live = await this.recheck({ ...a, records: { ...a.records, ...changes } });
    return state(live);
  }
  async sync(a: Article, apply = false) {
    const s = state(a);
    if (apply && s.effective !== a.records.status)
      return this.record(await this.recheck(a), { status: s.effective });
    return s;
  }

  async review(a: Article, input: Plan, apply = false) {
    const { plan, expected } = staged(a, input);
    this.db.properties(plan.fields); // Reject unknown Notion options before any upload or write.
    const legacyBackups = await checkIdentity(await this.db.list(), expected, this.backupDir);
    const images = this.imageReport(expected);
    const pending = images.filter((i) => i.transfer);
    check(!pending.length || plan.transferImages || !plan.approve, "请确认转存非正式图片");
    if (plan.transferImages && pending.length) {
      // Check targeting before making an irreversible upload, including links in selected text edits.
      const simulated = new Map(
        pending.map(({ url }, i) => [stableUrl(url), "https://preview.invalid/" + i + ".png"]),
      );
      const preview = replaceImages(expected, simulated);
      check(
        editedBody(a.raw, [...plan.edits, ...preview.edits]) === preview.next.raw,
        "请分开处理文字与图片修改",
      );
    }
    if (!apply)
      return {
        dryRun: true,
        legacyBackups,
        page: a.id,
        fields: plan.fields,
        edits: plan.edits,
        images,
        approve: plan.approve,
      };
    check(
      plan.approve ||
        plan.edits.length ||
        Object.keys(plan.fields).length ||
        (pending.length && plan.transferImages),
      "没有可执行的修改",
    );
    // Refresh signed URLs after human confirmation, and again after uploads.
    const before = staged(await this.recheck(a), plan).expected;
    const replacements = plan.transferImages ? await this.images.transfer(before) : new Map<string, string>();
    const latest = await this.recheck(a);
    const current = staged(latest, plan).expected;
    const { next, edits } = replaceImages(current, replacements);
    const allEdits = [...plan.edits, ...edits];
    check(editedBody(latest.raw, allEdits) === next.raw, "文字与图片修改相互影响，请分别处理");
    const changes = { ...plan.fields };
    if (next.fields.cover !== current.fields.cover) changes.cover = next.fields.cover;
    const changed = allEdits.length || Object.keys(changes).length;
    if (plan.approve) await this.images.verify(next);
    await checkIdentity(await this.db.list(), next, this.backupDir);
    let actual = await this.recheck(latest);
    if (changed) {
      const r = a.records;
      const operationsOnly = state(a).eligible && versions(next).review === versions(a).review;
      const status = operationsOnly
        ? state(next).published
          ? "published"
          : "reviewed"
        : r.reviewed_at || r.published_at || ["reviewed", "published", "needs_review"].includes(r.status)
          ? "needs_review"
          : "pending_review";
      if (status !== r.status) {
        await this.db.patch(a.id, { status });
        actual = await this.recheck({ ...actual, records: { ...r, status } });
      }
      // Notion may rotate file signatures between reads. Build the final image edits from this read.
      const fresh = replaceImages(
        { ...actual, fields: current.fields, raw: editedBody(actual.raw, plan.edits) },
        replacements,
      );
      const batch = [...plan.edits, ...fresh.edits];
      check(editedBody(actual.raw, batch) === fresh.next.raw, "最新正文与修改方案冲突");
      if (batch.length) {
        try {
          await this.db.edit(a.id, batch);
        } catch (error) {
          const observed = await this.db.get(a.id).catch(() => null);
          const result = !observed
            ? "复读失败"
            : versions(observed).publish === versions(actual).publish
              ? "复读未发现正文变化"
              : "复读发现正文已变化";
          throw new Error((error as Error).message + "，" + result + "，未标记审核通过");
        }
        actual = await this.recheck({ ...actual, raw: fresh.next.raw });
      }
      if (Object.keys(changes).length) {
        await this.db.patch(a.id, changes);
        actual = await this.recheck({ ...actual, fields: next.fields });
      }
    }
    check(versions(actual).publish === versions(next).publish, "写回版本与确认版本不符");
    if (!plan.approve) return { page: a.id, approved: false, legacyBackups, ...state(actual) };
    const v = state(actual);
    const result = await this.record(actual, {
      status: v.published ? "published" : "reviewed",
      reviewed_hash: v.review,
      reviewed_at: eventTime(),
    });
    return { page: a.id, approved: true, legacyBackups, ...result };
  }

  private async preflight(a: Article, blog: Blog, options: { baseHash?: string; clearSeries?: boolean }) {
    validate(a);
    const legacyBackups = await checkIdentity(await this.db.list(), a, this.backupDir);
    const formats = await this.images.verify(a);
    const { article, markdown, expected, liveSeries, inherited, currentRendering, unbound } = await blog.plan(
      a,
      options,
    );
    const preview = {
      dryRun: true,
      baseline: versions(a).baseline,
      legacyBackups,
      fields: article.fields,
      expected,
      liveSeries,
      inherited,
      unbound,
      currentRendering,
      verifiedImages: formats.size,
    };
    return { preview, article, markdown, formats };
  }

  // Exercise the real projections without fabricating an approval or creating X files.
  async dryRun(a: Article, blog: Blog) {
    const { preview, formats } = await this.preflight(a, blog, {});
    const { html, contentImages, cover } = renderX(a, formats);
    await this.recheck(a);
    const status = state(a);
    return {
      ...preview,
      status: a.records.status,
      effective: status.effective,
      reviewed: status.reviewed,
      eligible: status.eligible,
      sourceUnchanged: true,
      x: {
        cover,
        images: contentImages.length,
        placeholders: contentImages.map((i) => i.placeholder),
        headings: html.match(/<h2>/g)?.length ?? 0,
      },
    };
  }

  async publish(
    a: Article,
    blog: Blog,
    options: {
      apply?: boolean;
      baseline?: string;
      skipReview?: boolean;
      baseHash?: string;
      update?: boolean;
      clearSeries?: boolean;
    } = {},
  ) {
    const v = state(a);
    check(options.skipReview || v.eligible, "当前版本未通过审核");
    check(!options.apply || options.baseline === v.baseline, "发布需绑定已查看的版本");
    const { preview, article, markdown } = await this.preflight(a, blog, options);
    const { expected, unbound, legacyBackups } = preview;
    if (!options.apply) return preview;
    check(!unbound || options.update, "同 slug 已在线，缺少发布记录，请确认更新的是同一篇文章");
    await checkIdentity(await this.db.list(), a, this.backupDir);
    await this.recheck(a);
    const posted =
      expected.status === "unchanged"
        ? expected
        : await blog.call("post", markdown, { baseHash: options.baseHash });
    check(
      posted.slug === a.fields.slug && posted.contentHash === expected.contentHash,
      "提交结果与预检不一致，请检查线上",
    );
    try {
      const verification = await blog.verify(article, markdown, posted);
      const current = await this.db.get(a.id);
      check(
        current.records.published_hash === a.records.published_hash &&
          current.records.published_at === a.records.published_at,
        "发布记录已被其他操作更新",
      );
      const same = versions(current).baseline === v.baseline;
      if (posted.status === "unchanged" && same && v.published && current.records.status === "published") {
        return { posted, verification, legacyBackups, sourceChanged: false, ...v };
      }
      const changes: Partial<Records> = { published_at: eventTime(), published_hash: v.publish };
      if (same) changes.status = "published";
      else if (current.records.status === a.records.status)
        changes.status = state(current).reviewed ? "reviewed" : "needs_review";
      const result = await this.record(current, changes);
      return { posted, verification, legacyBackups, sourceChanged: !same, ...result };
    } catch (error) {
      throw new Error(
        "Viblog 已返回 " +
          posted.status +
          " (revision " +
          (posted.revisionId ?? "—") +
          ")，核验或回写未完成，请先检查线上，勿直接重发。" +
          (error as Error).message,
      );
    }
  }
}
