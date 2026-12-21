import { trees } from "./core/page-model.mjs";
import { pageRule } from "./site-plugins/page-rules.mjs";

// Collect only structural counts. Training and inference use this same
// pass on the light DOM, with no layout reads or dependence on the URL.
const skip = "script, style, noscript, template, svg, canvas, iframe, nav, aside, footer, menu, form, button, textarea, select, dialog, [role=navigation], [hidden], [inert], [aria-hidden=true], [contenteditable]:not([contenteditable=false])";

export function pageFeatures(document) {
  let chars = 0, linked = 0, links = 0, headings = 0, linkedHeadings = 0;
  let paragraphs = 0, longest = 0, longParagraphs = 0, paragraphChars = 0;
  let articles = 0, largestArticle = 0, longestRun = 0, items = 0, code = 0;
  let titles = 0, proseBlocks = 0, maxSiblings = 0;

  function visit(element, inLink) {
    if (element.matches(skip)) return;
    const tag = element.tagName;
    const isLink = tag === "A" && element.hasAttribute("href") && !element.getAttribute("href").startsWith("#");
    if (isLink) links++;
    const start = chars, startLinked = linked, startLinks = links;
    const startProse = chars - linked;
    let siblings = 0;
    for (let node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === 1) {
        const before = links;
        visit(node, inLink || isLink);
        if (links > before) siblings++;
      } else if (node.nodeType === 3) {
        const length = node.nodeValue.trim().length;
        chars += length;
        if (inLink || isLink) linked += length;
        else longestRun = Math.max(longestRun, length);
      }
    }
    const prose = chars - linked - startProse;
    if (tag === "P" && prose) {
      paragraphs++;
      paragraphChars += prose;
      longest = Math.max(longest, prose);
      if (prose >= 120) longParagraphs++;
    }
    if (tag === "PRE") code += prose;
    if (tag === "LI") items++;
    if (prose >= 80 && links === startLinks && (tag === "P" || tag === "DIV")) proseBlocks++;
    if (tag === "ARTICLE" || element.getAttribute("role") === "article") {
      articles++;
      largestArticle = Math.max(largestArticle, prose);
    }
    if (/^H[1-6]$/.test(tag) || element.getAttribute("role") === "heading") {
      headings++;
      if (tag === "H1") titles++;
      if (linked - startLinked > (chars - start) / 2) linkedHeadings++;
    }
    maxSiblings = Math.max(maxSiblings, siblings);
  }
  if (document.body) visit(document.body, false);
  const prose = chars - linked;
  const share = (n, d) => Math.round(1000 * n / Math.max(1, d));
  return {
    chars, links, articles, headings, linkedHeadings, titles, paragraphs, longest, longParagraphs, items, code,
    longestRun, proseBlocks, maxSiblings,
    articleMeta: Number(!!document.querySelector('meta[property="og:type"][content="article"], [itemprop=articleBody]')),
    articleShare: share(largestArticle, prose),
    linkShare: share(linked, chars),
    linkedHeadingShare: share(linkedHeadings, headings),
    paragraphShare: share(paragraphChars, prose),
    averageParagraph: Math.round(paragraphChars / Math.max(1, paragraphs)),
    prosePerLink: Math.round(prose / Math.max(1, links))
  };
}

// Leaves are contributions to the log odds of a single readable page.
export function pageScore(features) {
  let score = 0;
  for (let tree of trees) {
    while (Array.isArray(tree)) tree = features[tree[0]] <= tree[1] ? tree[2] : tree[3];
    score += tree;
  }
  return score;
}

// An explicit request favors reading borderline pages. A very short post
// without repeated links may have almost none of the trained article cues.
export function shouldRead(features) {
  if (!features.chars) return false;
  // Several similarly sized articles with linked headlines are previews.
  if (features.articles > 1 && features.linkedHeadings >= 2 &&
      features.linkedHeadingShare >= 500 && features.articleShare <= 550) return false;
  if (features.links < 5 && features.articles < 2) return true;
  // Code manuals often include a long linked chapter list beside the text.
  if (features.code && features.titles === 1 && features.paragraphs && features.linkShare < 250 && features.articles <= 1) return true;
  // In a book, even a small fraction of linked headings can look like a
  // directory by raw count. Require sustained prose and mostly plain headings.
  if (features.articles <= 1 && features.longParagraphs >= 50 && features.paragraphShare >= 800 &&
      features.linkedHeadingShare < 100 && features.linkShare < 200) return true;
  return pageScore(features) >= -1;
}

export function classifyPage(document) {
  const rule = pageRule(document);
  if (rule) return rule;
  const features = pageFeatures(document);
  // The model ignores forms. A server-rendered page may wrap even its
  // article in one, so let the extractor inspect that landmark.
  if (!features.chars && document.querySelector("form :is(article, main, [role=main], [role=article])")) {
    return { read: true };
  }
  return { read: shouldRead(features) };
}
