import { DomUtils, type parseDocument } from "htmlparser2";
import { check } from "./article.ts";
import type { convert } from "./markdown.ts";

type Nodes = ReturnType<typeof parseDocument>["children"];
type Expected = Pick<ReturnType<typeof convert>, "pictures" | "headings" | "links">;

function bodyRoot(n: Nodes[number] | ReturnType<typeof parseDocument>) {
  return (
    "attribs" in n &&
    ("data-markdown-copy-root" in n.attribs ||
      n.attribs.class?.split(/\s+/).includes("article-content") === true)
  );
}

export function seriesFromDetail(nodes: Nodes) {
  const articles = DomUtils.getElementsByTagName("article", nodes);
  const scope = articles.length ? articles : nodes;
  const labels = DomUtils.getElementsByTagName("p", scope).filter((p) => {
    if (!/^属于系列/.test(DomUtils.textContent(p).trim())) return false;
    for (let node = p.parent; node; node = node.parent) {
      if (bodyRoot(node)) return false;
    }
    return true;
  });
  if (!labels.length) {
    const navigation = DomUtils.findOne((n) => n.attribs["aria-label"] === "Series navigation", scope);
    check(!navigation, "线上有系列导航，但无法确认系列与序号");
    return null;
  }
  const anchors = DomUtils.getElementsByTagName("a", labels);
  const slug = anchors[0]?.attribs.href?.match(/^\/series\/([a-z0-9_-]+)\/?$/)?.[1];
  const order = Number(DomUtils.textContent(labels[0]).match(/第\s*(\d+)\s*篇\s*$/)?.[1]);
  check(
    labels.length === 1 && anchors.length === 1 && slug && Number.isSafeInteger(order) && order > 0,
    "无法唯一确认线上系列和序号，已停止",
  );
  return { series: slug, seriesOrder: order };
}

function compare(expected: string[], actual: string[]) {
  return {
    expected: expected.length,
    actual: actual.length,
    match: expected.length === actual.length && expected.every((value, i) => value === actual[i]),
  };
}

// Exclude the article title, cover, table of contents, series navigation, and
// embedded application state. Only nodes in the Markdown body count.
export function inspectRendering(nodes: Nodes, source: Expected, url: string) {
  const roots = DomUtils.findAll(bodyRoot, nodes);
  const root = roots.length === 1 ? roots[0] : null;
  const content = root ? root.children : [];
  const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
  function absolute(value: string) {
    try {
      return value ? new URL(value, url).href : "";
    } catch {
      return "";
    }
  }
  const images = compare(
    source.pictures.map((p) => absolute(p.url)),
    DomUtils.getElementsByTagName("img", content).map((n) => absolute(n.attribs.src)),
  );
  const headings = compare(
    source.headings.map(normalize),
    DomUtils.findAll((n) => /^h[1-6]$/.test(n.name), content).map((n) =>
      normalize(n.name.slice(1) + ":" + DomUtils.textContent(n)),
    ),
  );
  const links = compare(
    source.links.map(absolute),
    DomUtils.getElementsByTagName("a", content).map((n) => absolute(n.attribs.href)),
  );
  // Literal Markdown in code samples is intentional.
  const copy = root?.cloneNode(true);
  if (copy) {
    DomUtils.findAll((n) => ["pre", "code", "script", "style"].includes(n.name), copy.children).forEach((n) =>
      DomUtils.removeElement(n),
    );
  }
  const text = copy ? DomUtils.textContent(copy) : "";
  const rawImages = text.match(/!\[[^\]\n]*\]\(<?https?:\/\/[^\n)]+\)/gi)?.length ?? 0;
  const rawCallouts = DomUtils.getElementsByTagName("callout", content).length;
  const present =
    !!root &&
    (!!DomUtils.textContent(root).trim() ||
      images.actual > 0 ||
      DomUtils.getElementsByTagName("hr", content).length > 0);
  return {
    ok: present && images.match && headings.match && links.match && !rawImages && !rawCallouts,
    present,
    images,
    headings,
    links,
    rawImages,
    rawCallouts,
  };
}
