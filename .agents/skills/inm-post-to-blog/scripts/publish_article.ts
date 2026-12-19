#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import {
  atomicWrite,
  buildMarkdown,
  loadEnvFiles,
  readMarkdown,
  resolveFilePath,
  type Frontmatter,
} from "./shared.ts";

import { Blog } from "../../../../scripts/blog.ts";

interface PublishPayload {
  confirmed: boolean;
  file: string;
  frontmatter: Frontmatter;
  force?: boolean;
  baseHash?: string;
}

interface PublishResult {
  file: string;
  sourceUpdated: boolean;
  validate?: unknown;
  publish?: unknown;
  writeOnly: boolean;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h") || args.length === 0) {
    printUsage();
    process.exit(args.length === 0 ? 1 : 0);
  }

  const payloadPath = readOption(args, "--payload") ?? args.find((arg) => !arg.startsWith("--"));
  const writeOnly = args.includes("--write-only");
  if (!payloadPath) {
    throw new Error("Payload JSON path is required.");
  }

  const payload = readPayload(resolveFilePath(payloadPath));
  if (payload.confirmed !== true) {
    throw new Error("Refusing to write or publish: payload.confirmed must be true.");
  }
  if (!payload.frontmatter || typeof payload.frontmatter !== "object") {
    throw new Error("Payload must include frontmatter.");
  }

  const file = resolveFilePath(payload.file);
  const parsed = readMarkdown(file);
  const updated = buildMarkdown(payload.frontmatter, parsed.body, parsed.frontmatterOrder);
  atomicWrite(file, updated);

  const result: PublishResult = {
    file,
    sourceUpdated: true,
    writeOnly,
  };

  if (writeOnly) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  loadEnvFiles(findProjectRoot(process.cwd()));
  const api = process.env.PUBLISH_API_URL || "https://innomad.io";
  const token = process.env.PUBLISH_API_TOKEN;
  if (!token) {
    throw new Error("PUBLISH_API_TOKEN is required. Put it in shell env, ~/.env, project .env, or .innomad-skills/inm-post-to-blog/.env.");
  }

  const blog = new Blog(api, token);
  const options = { baseHash: payload.baseHash, force: payload.force === true };
  result.validate = await blog.call("validate", updated, options);
  result.publish = await blog.call("post", updated, options);
  console.log(JSON.stringify(result, null, 2));
}

function readPayload(file: string): PublishPayload {
  return JSON.parse(fs.readFileSync(file, "utf-8")) as PublishPayload;
}

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function findProjectRoot(start: string): string {
  let current = start;
  while (current !== path.dirname(current)) {
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    current = path.dirname(current);
  }
  return start;
}

function printUsage(): void {
  console.error("Usage: bun publish_article.ts --payload /tmp/confirmed-payload.json [--write-only]");
}

await main();
