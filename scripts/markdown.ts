import { DomUtils, parseDocument } from "htmlparser2";
import { toString } from "mdast-util-to-string";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
export type Picture = { url: string; start: number; end: number; line: number; caption: string };

// Ignore only volatile signature components on Notion storage. A CDN query
// (e.g. crop, version) remains part of an ordinary external image's identity.
export function stableUrl(value: string) {
  let u: URL;
  try {
    u = new URL(value.replaceAll("&amp;", "&"));
  } catch {
    return value;
  }
  const host = u.hostname;
  if (
    !/(?:^|\.)(notion-static\.com|notion\.so|notion\.com|notion\.site)$/.test(host) &&
    !(/\.amazonaws\.com$/.test(host) && /notion|prod-files-secure|prod-files-public/.test(host + u.pathname))
  )
    return value;
  for (const k of [...u.searchParams.keys()]) {
    if (/^(x-amz-.+|signature|expires|awsaccesskeyid|key-pair-id|policy)$/i.test(k)) u.searchParams.delete(k);
  }
  return u.href;
}
export function stableText(raw: string) {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\n+$/, "")
    .replace(/https:\/\/[^\s<>"')]+/g, stableUrl);
}

function attr(tag: string, key: string) {
  const node = parseDocument(tag, { xmlMode: true }).children[0];
  return node && "attribs" in node ? node.attribs[key] : undefined;
}
function table(xml: string) {
  const rows = [...xml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) =>
      c[1]
        .trim()
        .replace(/(?<!\\)\|/g, "\\|")
        .replace(/\n/g, "<br />"),
    ),
  );
  if (
    !rows[0]?.length ||
    rows.some((r) => r.length !== rows[0].length) ||
    /\b(?:colspan|rowspan)=|<table\b.*<table\b/s.test(xml)
  )
    throw new Error("复杂表格需要人工处理");
  if (!/header-row="true"|<th\b/.test(xml)) rows.unshift(rows[0].map(() => ""));
  rows.splice(
    1,
    0,
    rows[0].map(() => "---"),
  );
  return rows.map((r) => "| " + r.join(" | ") + " |").join("\n");
}

function inlineCode(source: string) {
  // Decode XML entities once, without treating code examples as real markup.
  const text = DomUtils.textContent(parseDocument(source.replaceAll("<", "&lt;")));
  if (!text || /[\r\n]/.test(text)) throw new Error("空或跨行的 code 标签需要人工处理");
  const fence = "`".repeat(1 + Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)));
  const pad = /^`|`$/.test(text) || (/^ .* $/.test(text) && text.trim()) ? " " : "";
  return fence + pad + text + pad + fence;
}

// The write API always receives Notion's original v2 syntax. Only render a
// separate projection for delivery. Preserve literal XML in examples and code.
export function convert(raw: string) {
  if (raw.includes("\u0000")) throw new Error("正文含无效字符");
  const literals: string[] = [];
  const hide = (s: string) => "\u0000" + (literals.push(s) - 1) + "\u0000";
  const restore = (s: string) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => literals[+i]);
  let body = raw
    .replace(/\r\n/g, "\n")
    .replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\2[ \t]*$/gm, hide)
    .replace(
      /(`+)[^\n]*?\1|\\<|^ *\$\$\n[\s\S]*?^\$\$ *$|<code(?:\s[^>]*)?>([\s\S]*?)<\/code>/gm,
      (whole, _ticks, code) => hide(code === undefined ? whole : inlineCode(code)),
    );
  body = body
    .replace(/<table\b[^>]*>[\s\S]*?<\/table>/g, table)
    .replace(/<image\b[^>]*\/>|<image\b[^>]*>([\s\S]*?)<\/image>|<img\b[^>]*>/g, (full, label) => {
      const src = attr(full, "source") ?? attr(full, "src");
      if (!src || !/^https:\/\/[^\s<>]+$/.test(src)) throw new Error("图片缺少有效外链");
      const caption = (label ?? attr(full, "alt") ?? "").trim().replace(/([\[\]])/g, "\\$1");
      return "![" + caption + "](<" + src + ">)";
    })
    .replace(/<\/?span\b[^>]*>/g, "")
    .replace(/<(\/?)(b|i|s)>/g, (_, _end, k) => (k === "s" ? "~~" : k === "i" ? "*" : "**"))
    .replace(/<p\s*\/>/g, "\n")
    .replace(/<p\b[^>]*>([\s\S]*?)<\/p>/g, "$1\n")
    .replace(/<h([1-4])\b[^>]*>(.*?)<\/h\1>/g, (_, n, title) => "#".repeat(+n) + " " + title)
    .replace(/<equation\b[^>]*>([\s\S]*?)<\/equation>/g, (_, s) => "$$\n" + s + "\n$$")
    .replace(
      /<todo\b([^>]*)>(.*?)<\/todo>/g,
      (_, attrs, label) => (/checked="true"/.test(attrs) ? "- [x] " : "- [ ] ") + label,
    );
  for (let i = 0; i < 16 && /<(quote|callout)\b/.test(body); i++) {
    body = body.replace(
      /<(quote|callout)\b([^>]*)>\n?((?:(?!<(?:quote|callout)\b)[\s\S])*?)\n?<\/\1>/g,
      (tag, _kind, _props, inside) => {
        const icon = attr(tag, "icon");
        const prefix = icon && !/^https?:/.test(icon) ? icon + " " : "";
        return (prefix + inside)
          .split("\n")
          .map((s) => "> " + s)
          .join("\n");
      },
    );
  }
  const unknown = body.match(/<\/?(?!br\b|u\b)[a-zA-Z][\w-]*(?=[\s/>])[^>]*>/);
  if (unknown) throw new Error("未支持的 Notion 块或标签 " + unknown[0].split(/[\s>]/)[0] + "，请先处理");
  body = restore(body).trimEnd() + "\n";
  if (!body.trim()) throw new Error("转换后的正文为空");
  const pictures: Picture[] = [];
  const headings: string[] = [];
  const links: string[] = [];
  visit(parser.parse(body), (node) => {
    if (node.type === "heading") headings.push(node.depth + ":" + toString(node, { includeHtml: false }));
    if (node.type === "link") links.push(node.url);
    if (node.type === "imageReference" || node.type === "linkReference")
      throw new Error("请改用内联链接或图片");
    if (node.type === "image" || node.type === "link" || node.type === "definition") {
      if (!/^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i.test(node.url)) throw new Error("不支持的链接协议");
    }
    if (node.type === "image") {
      const pos = node.position!;
      pictures.push({
        url: node.url,
        start: pos.start.offset!,
        end: pos.end.offset!,
        line: pos.start.line,
        caption: node.alt ?? "",
      });
    }
    if (node.type === "html" && !/^<(br\s*\/?|\/?u)>$/.test(node.value))
      throw new Error("未支持的 HTML 内容");
  });
  return { body, pictures, headings, links };
}
