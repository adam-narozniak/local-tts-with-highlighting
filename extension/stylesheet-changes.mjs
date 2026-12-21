// Both automatic discovery and active manual reads can lose visible
// content when a site swaps styles without touching the story itself.
export function isStylesheetLoad(event) {
  return event.target?.matches?.('link[rel~="stylesheet"]');
}

export function isStylesheetMutation(record) {
  const selector = 'style, link[rel~="stylesheet"]';
  const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
  if (element?.matches(selector)) return true;
  if (element?.tagName === "LINK" && record.attributeName === "rel") return true;
  return [...(record.addedNodes || []), ...(record.removedNodes || [])]
    .some(node => node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector)));
}
