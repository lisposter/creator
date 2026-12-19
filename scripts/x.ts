import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { check, validate, state, type Article } from "./article.ts";
import { convert } from "./markdown.ts";
import { urls, type Images } from "./images.ts";

function assetName(a: Article, url: string, index: number, ext: string) {
  const name =
    url === a.fields.cover ? "cover" : "image-" + String(index + (a.fields.cover ? 0 : 1)).padStart(2, "0");
  return name + "." + ext;
}

export function renderX(a: Article, formats: ReadonlyMap<string, string>) {
  const { body, pictures } = convert(a.raw);
  const files = new Map<string, string>();
  for (const [index, url] of urls(a).entries()) {
    const ext = formats.get(url);
    check(ext, "X 图片未校验");
    files.set(url, assetName(a, url, index, ext));
  }
  let cursor = 0,
    source = "";
  const contentImages = pictures.map((pic) => {
    const file = files.get(pic.url)!;
    const placeholder = "【" + file + "】";
    source +=
      body.slice(cursor, pic.start) + placeholder + (pic.caption ? " " + Bun.escapeHTML(pic.caption) : "");
    cursor = pic.end;
    return { line: pic.line, placeholder, file };
  });
  source += body.slice(cursor);
  const html = Bun.markdown
    .html(source, { noHtmlBlocks: true, tagFilter: true })
    .replace(/<(\/?)h[1-6]>/g, "<$1h2>");
  check(
    !/<img\b/i.test(html) && contentImages.every((i) => html.includes(i.placeholder)),
    "X 插图占位不完整",
  );
  return { html, contentImages, cover: a.fields.cover ? files.get(a.fields.cover)! : null };
}

export async function prepareX(a: Article, images: Images, posts: string) {
  validate(a);
  check(state(a).eligible, "X 素材需要当前版本已通过审核");
  const dir = join(posts, a.fields.slug, "platforms", "x");
  await mkdir(dir, { recursive: true });
  const formats = new Map<string, string>();
  for (const [index, url] of urls(a).entries()) {
    const { bytes, ext } = await images.get(url);
    await writeFile(join(dir, assetName(a, url, index, ext)), bytes);
    formats.set(url, ext);
  }
  const { html, cover, contentImages } = renderX(a, formats);
  const file = join(dir, "article.html");
  await writeFile(file, html);
  return {
    title: a.fields.title,
    html: file,
    cover: cover ? join(dir, cover) : null,
    contentImages: contentImages.map(({ file, ...item }) => ({ ...item, localPath: join(dir, file) })),
  };
}
