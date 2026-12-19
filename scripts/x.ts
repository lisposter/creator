import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { check, validate, state, type Article } from "./article.ts";
import { convert } from "./markdown.ts";
import { urls, type Images } from "./images.ts";

export async function prepareX(a: Article, images: Images, posts: string) {
  validate(a);
  check(state(a).eligible, "X 素材需要当前版本已通过审核");
  const { body, pictures } = convert(a.raw);
  const dir = join(posts, a.fields.slug, "platforms", "x");
  await mkdir(dir, { recursive: true });
  const files = new Map<string, string>();
  for (const [index, url] of urls(a).entries()) {
    const asset = await images.get(url);
    const name =
      url === a.fields.cover ? "cover" : "image-" + String(index + (a.fields.cover ? 0 : 1)).padStart(2, "0");
    const file = name + "." + asset.ext;
    await writeFile(join(dir, file), asset.bytes);
    files.set(url, file);
  }
  let cursor = 0,
    source = "";
  const contentImages = pictures.map((pic) => {
    const file = files.get(pic.url)!;
    const placeholder = "【" + file + "】";
    source +=
      body.slice(cursor, pic.start) + placeholder + (pic.caption ? " " + Bun.escapeHTML(pic.caption) : "");
    cursor = pic.end;
    return { line: pic.line, placeholder, localPath: join(dir, file) };
  });
  source += body.slice(cursor);
  const html = Bun.markdown
    .html(source, { noHtmlBlocks: true, tagFilter: true })
    .replace(/<(\/?)h[1-6]>/g, "<$1h2>");
  check(
    !/<img\b/i.test(html) && contentImages.every((i) => html.includes(i.placeholder)),
    "X 插图占位不完整",
  );
  const file = join(dir, "article.html");
  await writeFile(file, html);
  return {
    title: a.fields.title,
    html: file,
    cover: a.fields.cover ? join(dir, files.get(a.fields.cover)!) : null,
    contentImages,
  };
}
