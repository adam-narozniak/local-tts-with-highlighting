import { classifyPage } from "./page-classifier.mjs";
import { articleNodes } from "./page-readability.mjs";

const { SKIP_SELECTOR, HEADING_SELECTOR, TEXT_BLOCK_SELECTOR } = globalThis.LocalTtsSitePlugins.constants;
const { headingRank } = globalThis.LocalTtsSitePlugins.domExtraction;
const mainSelector = "main, [role=main]";
const articleSelector = "article, [role=article], [itemprop=articleBody]";
const excluded = [
  SKIP_SELECTOR, "nav, aside, footer, menu, label, datalist, dialog, iframe, object, noscript, template, audio, video",
  "table.infobox, ol.references, sup.reference, [role=doc-noteref], [role=doc-bibliography], td.gutter:has(~ td.code pre)",
  "details:not([open]), [contenteditable]:not([contenteditable=false i]), .sr-only, .visually-hidden, .element-invisible",
  ...["navigation", "complementary", "contentinfo", "search", "dialog", "alert", "alertdialog",
    "menu", "menubar", "toolbar", "button", "textbox", "combobox", "listbox", "tablist", "switch", "checkbox", "feed"].map(role => `[role="${role}"]`)
].join(", ");

// Inspect structural labels, excluding page state like "has-sidebar" or
// "comments-open". A word in the story itself is never an exclusion.
const modifier = /(?:^|[-_])(?:has|no|with|without|layout|tag|category|topic)[-_]|[-_](?:open|closed|enabled|disabled)$/i;
const auxiliary = /(?:^|[-_])(?:nav|navbar|navigation|menu|sidebar|side-bar|breadcrumbs?|toc|table-of-contents|footer|masthead|cookies?|consent|newsletter|sign-?up|subscribe|subscription|related|recommended|recommendations|advertisement|ads?|comments?|social-share|pagination)(?:$|[-_])/i;
const suggestions = /^(?:see also|related (?:articles|posts|stories|topics)|read next|you (?:may|might) also like|recommended (?:reading|for you))[:.]?$/i;
const card = /(?:^|[\s_-])(?:card|teaser|tile|post-preview)(?:$|\s|--)/i;
const storyLink = 'a[href]:not([href^="#"])';
const continuation = /^(?:read more|continue reading|(?:read|view) (?:the )?(?:full )?(?:story|article|post))[\s.…→»›]*$/i;
const prompt = /^(?:(?:we|this (?:web)?site) uses? cookies|(?:accept|manage) (?:all )?cookies|(?:sign up|subscribe) (?:to|for) )/i;

// Article and documentation IDs often come from titles. Keep a section
// anchor even when it names the UI component the document describes.
function headingId(element) {
  const first = element.firstElementChild;
  if (!first?.matches(HEADING_SELECTOR)) return false;
  const slug = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return slug(first.textContent) === slug(element.id) && !element.querySelector("button, input, form, [role=button]");
}

function hasInlineNeighbor(element, direction) {
  for (let node = element[direction]; node; node = node[direction]) {
    if (node.nodeType === 3 && node.nodeValue.trim()) return true;
    if (node.nodeType === 1) return !node.matches(TEXT_BLOCK_SELECTOR + ", br");
  }
  return false;
}

function isAuxiliary(element, labels) {
  if (!element.matches('div, section, ul, ol, li, header, article, p, [role="paragraph"], a, span')) return false;
  const name = element.getAttribute("aria-label")?.trim();
  const id = element.id.replace(/([a-z])([A-Z])/g, "$1-$2");
  const marked = (name && (suggestions.test(name) || (!/\s/.test(name) && auxiliary.test(name))))
    || (auxiliary.test(id) && !modifier.test(id) && !element.matches(articleSelector) && !headingId(element))
    || labels.split(/\s+/).some(label => auxiliary.test(label) && !modifier.test(label));
  if (!marked) return false;
  // Syntax highlighters use classes such as "comment" for source text.
  if (element.closest("pre")) return false;
  // A multi-column layout can name its sidebar on the grid that contains
  // the story. Exclude the sidebar itself, keeping its primary column.
  if (/side-?bar/i.test(id + " " + labels) && (
    /(?:^|[-_])(?:main-column|columns)(?:$|[-_])/i.test(labels) ||
    element.querySelector("main, [role=main], article h1, [class*=main-column]")
  )) return false;
  // A standalone signup link can act as a banner. Keep a link within
  // a sentence, even when it sits inside an extra emphasis wrapper.
  for (let node = element; node && !node.matches(TEXT_BLOCK_SELECTOR); node = node.parentElement) {
    if (hasInlineNeighbor(node, "previousSibling") || hasInlineNeighbor(node, "nextSibling")) return false;
  }
  return true;
}

// A heading may be the only content of several layout wrappers. Pass it
// up to the level that also owns the paragraphs or previews it introduces.
function wrapsOnlyHeading(element, child) {
  return element.firstElementChild === child && element.lastElementChild === child
    && ![...element.childNodes].some(node => node.nodeType === 3 && node.nodeValue.trim());
}

export function isHiddenPageElement(element) {
  const style = element.ownerDocument.defaultView?.getComputedStyle?.(element) || element.style;
  // No viewport test. A long article may even use content-visibility:auto.
  return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse"
    || style.opacity === "0" || style.contentVisibility === "hidden" || style.clipPath === "inset(50%)"
    || style.clip === "rect(0px, 0px, 0px, 0px)"
    || clipped(style.overflowY || style.overflow, style.height, style.maxHeight)
    || clipped(style.overflowX || style.overflow, style.width, style.maxWidth);
}

function clipped(overflow, size, maxSize) {
  return (overflow === "hidden" || overflow === "clip") && (parseFloat(size) === 0 || parseFloat(maxSize) === 0);
}

// Collect subtree totals bottom up. Each candidate is a slice of the same
// original nodes in document order, so ancestors don't copy their descendants.
function measure(element, nodes, exclude, inLink = false) {
  if (element.matches(excluded) || element.isContentEditable || (exclude && element.matches(exclude))) return null;
  // Some server-rendered sites put the entire page inside a form. Follow
  // its landmarks while continuing to exclude individual inputs and drafts.
  if (element.tagName === "FORM" && !element.querySelector(mainSelector + ", " + articleSelector)) return null;
  const article = element.matches(articleSelector);
  const labels = String(element.className).replace(/([a-z])([A-Z])/g, "$1-$2");
  if (isAuxiliary(element, labels) || isHiddenPageElement(element)) return null;

  const start = nodes.length;
  nodes.push(element);
  const children = [];
  const link = element.matches("a[href]");
  const heading = element.matches(HEADING_SELECTOR);
  const main = element.matches(mainSelector);
  let sectionHeading = heading ? element : null;
  let recommendationsAt = 0;
  let title = element.matches("h1, [role=heading][aria-level='1']");
  let links = link ? 1 : 0, linkedCards = 0;
  let startsWithPrompt = false, sentence = false;
  let length = 0, linked = 0, prose = 0, paragraphs = 0, headings = 0, linkedHeadings = 0;
  for (let node = element.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3) {
      if (recommendationsAt) continue;
      nodes.push(node);
      const text = node.nodeValue.trim();
      if (!length && text) startsWithPrompt = prompt.test(text);
      length += text.length;
      if (inLink || link) linked += text.length;
      else {
        sentence ||= /[.!?。！？]$/u.test(text);
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        prose += text.length;
      }
    } else if (node.nodeType === 1) {
      const child = measure(node, nodes, exclude, inLink || link);
      if (!child) continue;
      if (child.sectionHeading) {
        if (wrapsOnlyHeading(element, node)) {
          sectionHeading = child.sectionHeading;
        } else {
          const rank = headingRank(child.sectionHeading);
          if (rank <= recommendationsAt) recommendationsAt = 0;
          if (!recommendationsAt && rank > 1 && suggestions.test(child.sectionHeading.textContent.trim())) {
            recommendationsAt = rank;
          }
        }
      }
      if (recommendationsAt) {
        nodes.length = child.start;
        continue;
      }
      if (child.preview) {
        linkedCards++;
        nodes.length = child.start;
        continue;
      }
      // Thumbnails and empty layout wrappers stay in the DOM slice, but
      // cannot precede a title or follow a continuation in reading order.
      if (child.length) children.push(child);
      if (!length && child.length) startsWithPrompt = child.startsWithPrompt;
      sentence ||= child.sentence;
      length += child.length;
      linked += child.linked;
      links += child.links;
      linkedCards += child.linkedCards;
      headings += child.headings;
      linkedHeadings += child.linkedHeadings;
      title ||= child.title;
      paragraphs += child.paragraphs;
      prose += child.prose;
    }
  }

  // A group of links offers little evidence of a story. Evaluate the group,
  // never an inline link inside a sentence.
  const linkGroup = links > 1 && !paragraphs && !sentence && linked > length * 0.65;
  // Carry a standalone continuation through inline and block wrappers
  // before filtering link-only navigation. Prose links have other text.
  const continues = links === 1 && linked === length && (link
    ? element.matches(storyLink) && continuation.test(element.textContent.trim())
    : children.some(child => child.continues));
  // Keep the title of a plain card until its summary has been measured.
  // A list of book titles in a story is content, unlike an anchor index.
  const linkTitle = links === 1 && linked > 0 && linked === length && !continues
    && (link ? element.matches(storyLink) : children.some(child => child.linkTitle));
  const contentList = links && (children.some(child => child.contentList) ||
    (element.matches("ul, ol") && element.querySelector(storyLink) &&
      (element.closest(articleSelector) || element.previousElementSibling?.matches("p, blockquote"))));
  const linkMenu = links && !continues && !contentList && !(linkTitle && element.matches("div, section"))
    && element.matches("div, section, header, ul, ol")
    && (linked === length || (linkGroup && prose < 10));
  // Match a compact prompt at its nearest enclosing controls. A sentence
  // about cookies later in the article cannot label the whole article.
  const banner = startsWithPrompt && paragraphs <= 3 && length <= 600 && element.matches("div, section, p")
    && (!headings || children[0]?.sectionHeading) && element.querySelector("button, input, form, [role=button]");
  if (banner || (!headings && linkMenu)) {
    nodes.length = start;
    return null;
  }
  if (heading) {
    headings = 1;
    linkedHeadings = linked > length / 2 && (element.closest(storyLink) || element.querySelector(storyLink)) ? 1 : 0;
  }
  // Heading and code text stay in the snapshot but cannot win on volume.
  if (heading || element.tagName === "PRE") prose = 0;
  const plainBlock = element.matches("body, div, section") && (sentence || prose >= 30)
    && !children.some(child => child.element.matches("div, article, section"));
  if (prose && !paragraphs && (element.tagName === "P" || plainBlock)) paragraphs++;
  const markedCard = card.test(labels) || (!article && card.test(element.id))
    || (link && children.filter(child => child.element.matches("div, p, section")).length > 1);
  const hasContinuation = children.at(-1)?.continues;
  const linkedSummary = !headings && children[0]?.linkTitle && paragraphs === 1
    && children.some(child => child.paragraphs);
  const linkedTeaser = linkedSummary || (headings === 1 && (linkedHeadings || hasContinuation));
  const teaser = markedCard || linkedTeaser;
  const story = article || (!main && (link || element.matches("div, section, li")) && teaser);
  // Keep the evidence of independent previews without mixing their words
  // into a surrounding article. A nested heading alone is still prose.
  const preview = !sectionHeading && (
    (linked && linked === length && (story || (link && linkedHeadings))) ||
    (story && !title && linkedTeaser && (markedCard || hasContinuation))
  );
  // Give several short paragraphs a chance against one long, isolated block.
  const score = prose + 40 * paragraphs;
  const region = { element, start, end: nodes.length, children, length, linked, links, headings, linkedHeadings,
    title, paragraphs, prose, score, main, story, teaser, preview, sectionHeading, continues, linkedCards,
    linkTitle, contentList, startsWithPrompt, sentence: sentence && prose > 0 };
  for (const child of children) child.parent = region;
  return region;
}

// Only compare disjoint candidates. A nested article is part of its parent.
function outermost(region, key, found = []) {
  if (region[key] && region.score) found.push(region);
  else for (const child of region.children) outermost(child, key, found);
  return found;
}

function dominant(regions) {
  // A longer blurb is still a blurb. A linked title needs independent
  // evidence of a full story to break a tie between previews.
  if (regions.length > 1 && regions.every(region => region.teaser && region.paragraphs <= 1)) return null;
  const best = regions.reduce((a, b) => a.score > b.score ? a : b);
  const titled = regions.filter(region => region.title);
  if (titled.length === 1) {
    const [story] = titled;
    if (story.score >= best.score * 0.75 || (!story.teaser && regions.every(other => other === story || other.teaser))) return story;
  }
  return regions.some(other => other !== best && other.score * 2 > best.score) ? null : best;
}

function choose(body) {
  const mains = outermost(body, "main");
  const scope = mains.length ? dominant(mains) : body;
  if (!scope?.score) return null;
  const stories = outermost(scope, "story");
  if (!stories.length && scope.linkedCards > 1 && scope.paragraphs < 2) return null;
  if (stories.length && stories.reduce((total, region) => total + region.score, 0) >= scope.score / 2) {
    return dominant(stories);
  }
  if (scope.main) return scope;
  if (!scope.paragraphs && !scope.headings && scope.prose < 30) return null;

  // Narrow past layout and link-only siblings. Short titles and closing
  // lines beside a paragraph group still belong to the reading.
  let region = scope;
  while (true) {
    const group = region.children.find(child => child.paragraphs && child.headings === region.headings
      && child.length - child.linked === region.length - region.linked);
    if (!group) return region;
    region = group;
  }
}

// A title, byline and standfirst may sit just outside the story. Never
// cross an earlier article, its heading or a separate content block.
function leadingTitle(region) {
  if (region.title) return null;
  for (let child = region; child.parent; child = child.parent) {
    const siblings = child.parent.children;
    for (let i = siblings.indexOf(child) - 1; i >= 0; i--) {
      const prior = siblings[i];
      if (!prior.length) continue;
      if (prior.title && !prior.story && prior.headings === 1) return prior;
      if (prior.story || prior.headings || !prior.element.matches(
        'p, time, .byline, .dateline, .author, .post-meta, .article-meta, [rel~=author], [itemprop=author], [itemprop=datePublished]'
      )) return null;
    }
  }
  return null;
}

export function choosePageRegion(document) {
  const decision = classifyPage(document);
  return decision.read ? extractPageRegion(document, decision) : null;
}

// A site can supply a precise scope. For other pages, let Readability find
// the article after removing visible controls, ads and unrelated previews.
export function extractPageRegion(document, { root, exclude } = {}) {
  const container = root ?? document.body;
  if (!container) return null;
  for (let parent = container.parentElement; parent; parent = parent.parentElement) {
    if (parent.matches(excluded) || parent.isContentEditable || isHiddenPageElement(parent)) return null;
  }
  const nodes = [];
  const body = measure(container, nodes, exclude);
  if (root) return body?.length ? snapshot(root, nodes) : null;
  if (!body?.score) return null;

  const region = choose(body);
  // Readability can isolate a single row of a layout table or discard
  // examples from a manual. Preserve the sequence of sections in both cases.
  const structured = region?.headings && region.paragraphs && region.element.querySelector("pre, table p");
  // A short post may only be one line. Avoid allocating a second DOM for
  // book-sized pages when there is already a clear structural boundary.
  if (!structured && body.prose >= 500 && nodes.length <= 12000) {
    try {
      const selected = articleNodes(document, nodes);
      if (selected) return snapshot(container, selected);
    } catch {
      // Malformed markup or a failed parse must not prevent a manual read.
    }
  }

  if (!region) return null;
  const title = leadingTitle(region);
  return snapshot(title ? title.parent.element : region.element, nodes.slice(title?.start ?? region.start, region.end));
}

function snapshot(root, selected) {
  const included = new WeakSet(selected);
  return {
    root,
    textNodes: selected.filter(node => node.nodeType === 3 && node.nodeValue.trim()),
    includeNode: node => included.has(node)
  };
}
