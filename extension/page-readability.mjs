import { Readability } from "@mozilla/readability";

// Reconstruct only admitted nodes in an inert document. No active elements,
// URLs, event attributes, scripts or resource-bearing attributes are copied.
// Readability may reparent an inline run or change its tags. Text identity,
// including the second occurrence of a repeated sentence, survives the move.
export function articleNodes(document, nodes) {
  const copy = document.cloneNode(false);
  const html = copy.appendChild(copy.createElement("html"));
  html.appendChild(copy.createElement("head"));
  const body = html.appendChild(copy.createElement("body"));
  const copies = new Map([[document.body, body]]);
  for (const node of nodes) {
    if (node === document.body) continue;
    const parent = copies.get(node.parentNode);
    if (!parent) continue;
    if (node.nodeType === 3) {
      copies.set(node, parent.appendChild(copy.createTextNode(node.data)));
      continue;
    }
    const element = copy.createElement(node.localName);
    for (const attr of ["class", "id", "role"]) {
      if (node.hasAttribute(attr)) element.setAttribute(attr, node.getAttribute(attr));
    }
    if (node.matches("a[href]")) element.setAttribute("href", node.getAttribute("href").startsWith("#") ? "#section" : "/");
    copies.set(node, parent.appendChild(element));
  }

  // An innerHTML retry would sever the connection to the originals. Take
  // the first nonempty pass and let our structural fallback handle misses.
  const article = new Readability(copy, {
    charThreshold: 1, disableJSONLD: true, serializer: element => element
  }).parse();
  if (!article) return null;
  const kept = new WeakSet();
  for (const node of nodes) {
    if (node.nodeType === 3 && article.content.contains(copies.get(node))) {
      for (let source = node; source && !kept.has(source); source = source.parentNode) kept.add(source);
    }
  }

  // The parser can move the sole title into metadata, or drop isolated
  // code, lists and tables within a passage. Keep these at their real offsets.
  const first = nodes.findIndex(node => node.nodeType === 3 && kept.has(node) && node.data.trim());
  if (first < 0) return null;
  const last = nodes.findLastIndex(node => node.nodeType === 3 && kept.has(node) && node.data.trim());
  const headings = nodes.filter(node => node.nodeType === 1 && node.matches('h1, [role=heading][aria-level="1"]'));
  const title = headings.length === 1 && nodes.indexOf(headings[0]) < first ? headings[0] : null;
  const preserve = new WeakSet();
  return nodes.filter((node, index) => {
    const inside = index >= first && index <= last;
    if (node === title || preserve.has(node.parentNode)
        || (inside && node.nodeType === 1 && node.matches("pre, table, ul, ol, h2, h3, h4, h5, h6"))) {
      preserve.add(node);
      return true;
    }
    // Double breaks may have been replaced by paragraphs in the copy.
    return kept.has(node) || (inside && kept.has(node.parentNode) &&
      (node.nodeName === "BR" || (node.nodeType === 3 && !node.data.trim())));
  });
}
