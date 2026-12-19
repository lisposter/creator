import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { check, editedBody, type Article, type Edit } from "./article.ts";
import { convert, stableUrl } from "./markdown.ts";
import { request, type Transport } from "./notion.ts";

type Asset = { bytes: Buffer; ext: string };
type Download = (url: string, permitted?: (url: string) => boolean) => Promise<Asset>;
const limit = 25 * 1024 * 1024;
export function secureUrl(value: string) {
  const u = new URL(value);
  check(
    u.protocol === "https:" &&
      !u.port &&
      !u.username &&
      !u.password &&
      !/(^|\.)(localhost|local|internal)\.?$/i.test(u.hostname),
    "图片仅允许公网 HTTPS 地址",
  );
  return u;
}

export function imageType(data: Buffer, mime: string) {
  const ext = data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    ? "png"
    : data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
      ? "jpeg"
      : /^GIF8[79]a/.test(data.toString("ascii", 0, 6))
        ? "gif"
        : data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP"
          ? "webp"
          : data.toString("ascii", 4, 12) === "ftypavif"
            ? "avif"
            : null;
  check(ext && mime.split(";")[0].toLowerCase() === "image/" + ext, "图片类型或内容异常");
  return ext === "jpeg" ? "jpg" : ext;
}

// The system proxy can hand out fake IPv4 addresses in 198.18.0.0/15.
// Only explicitly trusted DNS names may use its HTTPS transport. Third-party
// downloads still connect to a checked public IP, including after redirects.
type Address = { address: string; family: number };
type Resolve = (host: string) => Promise<Address[]>;
const fakePool = ipaddr.parseCIDR("198.18.0.0/15");

async function openImage(u: URL, trusted: boolean, resolve: Resolve, send: Transport) {
  const host = u.hostname.replace(/^\\[|\\]$/g, "");
  const addresses = await resolve(host);
  const ips = addresses.map((a) => ipaddr.process(a.address));
  check(ips.length, "图床域名无法解析");
  const proxy = ips.some((ip) => ip.kind() === "ipv4" && ip.match(fakePool));
  if (proxy && trusted && !ipaddr.isValid(host)) {
    check(
      ips.every((ip) => ip.range() === "unicast" || (ip.kind() === "ipv4" && ip.match(fakePool))),
      "拒绝私网或保留地址",
    );
    const res = await send(u.href, {
      method: "GET",
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    return {
      code: res.status,
      location: res.headers.get("location"),
      length: res.headers.get("content-length"),
      mime: res.headers.get("content-type"),
      stream: res.body,
      close: () => res.body?.cancel().catch(() => {}),
    };
  }
  check(
    ips.every((ip) => ip.range() === "unicast"),
    "拒绝私网或保留地址",
  );
  const ip = addresses.find((a) => a.family === 4) ?? addresses[0];
  const res = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    get(
      {
        hostname: ip.address,
        servername: u.hostname,
        path: u.pathname + u.search,
        headers: { Host: u.host },
        agent: false,
        signal: AbortSignal.timeout(20000),
      },
      resolve,
    ).on("error", reject);
  });
  return {
    code: res.statusCode ?? 0,
    location: res.headers.location,
    length: res.headers["content-length"],
    mime: res.headers["content-type"],
    stream: res,
    close: () => res.destroy(),
  };
}

export async function download(
  url: string,
  permitted?: (url: string) => boolean,
  resolve: Resolve = (host) => lookup(host, { all: true }),
  send: Transport = request,
): Promise<Asset> {
  for (let redirects = 0; redirects <= 4; redirects++) {
    const u = secureUrl(url);
    check(!permitted || permitted(u.href), "图片跳转到未配置的图床");
    const res = await openImage(u, !!permitted, resolve, send);
    try {
      if ([301, 302, 303, 307, 308].includes(res.code) && res.location) {
        url = new URL(res.location, u).href;
        continue;
      }
      check(
        res.code === 200 && res.stream && Number(res.length ?? 0) <= limit,
        "图片不可读或过大，HTTP " + res.code,
      );
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of res.stream) {
        size += chunk.length;
        check(size <= limit, "图片超过 25 MB");
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      return { bytes, ext: imageType(bytes, res.mime ?? "") };
    } finally {
      res.close();
    }
  }
  throw new Error("图片跳转次数过多");
}

export function urls(a: Article) {
  return [
    ...new Set([...(a.fields.cover ? [a.fields.cover] : []), ...convert(a.raw).pictures.map((p) => p.url)]),
  ];
}
export class Images {
  private hosts: Set<string>;
  constructor(
    hosts: string,
    readonly temp: string,
    private api = "http://127.0.0.1:36677/upload",
    private read: Download = download,
    private send: Transport = request,
  ) {
    this.hosts = new Set(
      hosts
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    check(this.hosts.size, "请配置正式图片域名");
  }
  owned = (url: string) => {
    const u = secureUrl(url);
    return (
      this.hosts.has(u.hostname) &&
      ![...u.searchParams.keys()].some((k) => /^(x-amz-|signature$|expires$)/i.test(k))
    );
  };
  get(url: string) {
    check(this.owned(url), "图片尚未转存到正式图床");
    return this.read(url, this.owned);
  }
  async verify(a: Article) {
    const sources = urls(a);
    const formats = new Map<string, string>();
    for (let i = 0; i < sources.length; i += 4) {
      await Promise.all(
        sources.slice(i, i + 4).map(async (url, offset) => {
          try {
            formats.set(url, (await this.get(url)).ext);
          } catch {
            throw new Error("正式图床图片检查失败（含封面去重后第 " + (i + offset + 1) + " 张）");
          }
        }),
      );
    }
    return formats;
  }
  async transfer(a: Article) {
    const pending = urls(a).filter((s) => !this.owned(s));
    const replacements = new Map<string, string>();
    if (!pending.length) return replacements;
    const target = new URL(this.api);
    check(
      ["127.0.0.1", "localhost", "[::1]"].includes(target.hostname) && /^https?:$/.test(target.protocol),
      "PicList 必须在本机运行",
    );
    await mkdir(this.temp, { recursive: true });
    const dir = await mkdtemp(join(this.temp, "upload-"));
    try {
      for (const [i, url] of pending.entries()) {
        if (replacements.has(stableUrl(url))) continue;
        const { bytes, ext } = await this.read(url);
        const file = join(dir, a.fields.slug + "-" + Date.now() + "-" + (i + 1) + "." + ext);
        await writeFile(file, bytes, { mode: 0o600 });
        const response = await this.send(this.api, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(60000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ list: [file] }),
        });
        check(response.ok, "PicList 上传失败");
        const { result } = z
          .object({ success: z.literal(true), result: z.tuple([z.string()]) })
          .parse(await response.json());
        const remote = result[0];
        check(
          !/[<>"()\s]/.test(remote) && ![...replacements.values()].includes(remote),
          "图床返回重复或无效地址",
        );
        await this.get(remote);
        replacements.set(stableUrl(url), remote);
      }
      return replacements;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

// Construct exact edits from the latest signed URLs, not from the review preview.
// Reject ambiguous occurrences (a link or code sample can repeat an image URL).
export function replaceImages(a: Article, replacements: Map<string, string>) {
  const edits: Edit[] = [];
  const cover = a.fields.cover;
  const nextCover = cover && (replacements.get(stableUrl(cover)) ?? cover);
  const { pictures } = convert(a.raw);
  for (const url of new Set(pictures.map((p) => p.url))) {
    const remote = replacements.get(stableUrl(url));
    if (!remote) continue;
    const old = a.raw.includes(url) ? url : url.replaceAll("&", "&amp;");
    edits.push({ old_str: old, new_str: remote });
  }
  const next = { ...a, raw: editedBody(a.raw, edits), fields: { ...a.fields, cover: nextCover } };
  const after = convert(next.raw).pictures;
  check(
    after.length === pictures.length &&
      pictures.every((p, i) => after[i].url === (replacements.get(stableUrl(p.url)) ?? p.url)),
    "图片替换结果不完整",
  );
  return { next, edits };
}
