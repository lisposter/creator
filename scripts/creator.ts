#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { loadEnvFiles } from "../.agents/skills/inm-post-to-blog/scripts/shared.ts";
import { check, checkIdentity, status, versions } from "./article.ts";
import { Blog } from "./blog.ts";
import { Images } from "./images.ts";
import { Notion } from "./notion.ts";
import { Workflow } from "./workflow.ts";
import { prepareX } from "./x.ts";

const root = resolve(import.meta.dir, "..");
const help = `bun run creator <命令> [slug、精确标题、页面链接或 ID] [选项]
  list [--status draft]                           按最近编辑排序
  inspect <文章>                                  读取审稿原文、版本与图片
  dry-run <文章>                                  只读检查图片、线上渲染、博客预检和 X 占位
  review <文章> --plan - [--apply]                 从标准输入读取 JSON，默认仅预演
  sync <文章> [--apply]                           检查状态，显式执行才回写
  publish <文章> [--skip-review] [--base-hash H]  只做预检，执行时加 --baseline B --apply
                 [--update] [--clear-series]       确认历史同名文章或清空线上系列
  x <文章> [--copy]                               生成本地素材，可复制 HTML 富文本
review 计划可用 --plan 文件名，字段有 baseline、fields、edits、transferImages、approve。`;

export function redact(message: string, secrets: (string | undefined)[] = []) {
  for (const value of secrets) if (value) message = message.replaceAll(value, "[redacted]");
  return message
    .replace(/(https?:\/\/[^?\s"\\<>]+)\?[^"\\\s)<>]*/gi, "$1?[redacted]")
    .replace(/Bearer\s+[^\s"\\]+/gi, "Bearer [redacted]");
}
export async function main(args: string[]) {
  const { positionals, values: opts } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: "boolean", short: "h" },
      apply: { type: "boolean" },
      plan: { type: "string" },
      status: { type: "string" },
      "skip-review": { type: "boolean" },
      "base-hash": { type: "string" },
      baseline: { type: "string" },
      update: { type: "boolean" },
      "clear-series": { type: "boolean" },
      copy: { type: "boolean" },
    },
  });
  if (!positionals.length || opts.help) {
    console.log(help);
    return;
  }
  const [cmd, query] = positionals;
  const allowed: Record<string, string[]> = {
    list: ["status"],
    inspect: [],
    "dry-run": [],
    review: ["plan", "apply"],
    sync: ["apply"],
    publish: ["baseline", "apply", "skip-review", "update", "clear-series", "base-hash"],
    x: ["copy"],
  };
  check(
    Object.hasOwn(allowed, cmd) &&
      positionals.length === (cmd === "list" ? 1 : 2) &&
      Object.keys(opts).every((k) => allowed[cmd].includes(k)),
    help,
  );
  const input = opts.plan && JSON.parse(await (opts.plan === "-" ? Bun.stdin : Bun.file(opts.plan)).text());
  if (cmd === "review") check(input, "缺少 --plan");
  loadEnvFiles(root);
  const env = process.env;
  const db = await Notion.connect({
    token: env.NOTION_ACCESS_TOKEN ?? "",
    database: env.NOTION_DATABASE_ID,
    source: env.NOTION_DATA_SOURCE_ID,
  });
  if (cmd === "list") {
    const filter = opts.status && status.parse(opts.status);
    return (await db.list())
      .filter((e) => !filter || e.status === filter)
      .sort((a, b) => b.edited.localeCompare(a.edited));
  }
  const images = new Images(
    env.CREATOR_IMAGE_HOSTS ?? "imgs.innomad.io",
    join(root, "tmp"),
    env.PICLIST_API_URL,
  );
  const vault = join(root, "data", "obsidian", "30-Outputs", "innomad.io");
  const backup = env.CREATOR_BACKUP_DIR || (existsSync(vault) ? vault : undefined);
  const flow = new Workflow(db, images, backup);
  const { a, entries } = await flow.open(query);
  const blog = () => new Blog(env.PUBLISH_API_URL || "https://innomad.io", env.PUBLISH_API_TOKEN ?? "");
  switch (cmd) {
    case "inspect":
      return { ...flow.inspect(a, entries), backupCheckAvailable: !!backup };
    case "sync":
      return flow.sync(a, opts.apply);
    case "dry-run":
      return flow.dryRun(a, blog());
    case "review":
      return flow.review(a, input, opts.apply);
    case "publish":
      return flow.publish(a, blog(), {
        baseline: opts.baseline,
        apply: opts.apply,
        skipReview: opts["skip-review"],
        update: opts.update,
        clearSeries: opts["clear-series"],
        baseHash: opts["base-hash"],
      });
    case "x": {
      const legacyBackups = await checkIdentity(entries, a, backup);
      const result = await prepareX(a, images, join(root, "posts"));
      check(
        versions(await db.get(a.id)).baseline === versions(a).baseline,
        "准备 X 时稿件发生变动，请重新生成",
      );
      if (opts.copy) {
        const copy = Bun.spawnSync(
          [
            process.execPath,
            join(root, ".agents/skills/inm-post-to-x/scripts/copy-to-clipboard.ts"),
            "html",
            "--file",
            result.html,
          ],
          { stdout: "ignore", stderr: "ignore" },
        );
        check(copy.exitCode === 0, "复制失败，素材已保存在 " + result.html);
      }
      return { ...result, legacyBackups, copied: !!opts.copy };
    }
  }
}

if (import.meta.main) {
  const safe = (s: string) => redact(s, [process.env.NOTION_ACCESS_TOKEN, process.env.PUBLISH_API_TOKEN]);
  try {
    const result = await main(process.argv.slice(2));
    if (result) console.log(safe(JSON.stringify(result, null, 2)));
  } catch (error) {
    const msg =
      error instanceof z.ZodError
        ? "字段格式不匹配：" + error.issues.map((i) => i.path.join(".")).join(", ")
        : error instanceof SyntaxError
          ? "JSON 格式无效"
          : (error as Error).message;
    console.error(safe(msg));
    process.exitCode = 1;
  }
}
