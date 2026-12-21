// Only for an explicit Read this page. A route and its current markup must
// agree. When a site changes layout, leave the decision to generic detection.
export function pageRule(document) {
  const location = document.location || document.defaultView?.location;
  if (!location || !/^https?:$/.test(location.protocol)) return null;
  const { hostname, pathname } = location;

  if (hostname.endsWith(".wikipedia.org") && /^\/wiki\/[^:]+$/.test(pathname)) {
    const query = new URLSearchParams(location.search);
    if (query.has("action") || query.has("veaction")) return null;
    const root = document.querySelector("#content");
    const mainPage = root?.querySelector("#mp-topbanner, #mp-tfa");
    if (pathname === "/wiki/Main_Page") return mainPage ? { read: false } : null;
    if (mainPage || /%3a/i.test(pathname)) return null;
    if (!root?.querySelector("#firstHeading") || !root.querySelector("#mw-content-text .mw-parser-output p")) return null;
    return {
      read: true, root,
      exclude: [
        ".vector-dropdown, .vector-page-toolbar, .vector-column-end, .vector-body-before-content",
        ".noprint, .hatnote, .infobox, .mw-editsection, .navbox, .catlinks, .printfooter",
        ".reference, .mw-references-wrap, .reflist",
        ...["See_also", "Note", "Notes", "References", "Further_reading", "External_links"]
          .map(id => `section[aria-labelledby="${id}"]`)
      ].join(", ")
    };
  }

  if (["bbc.com", "www.bbc.com", "bbc.co.uk", "www.bbc.co.uk"].includes(hostname)) {
    // Both BBC indexes and stories are wrapped in an article.
    const root = document.querySelector("main article");
    if (!root) return null;
    const story = root.querySelector('[data-component="text-block"] p');
    if (/^\/(?:news\/?)?$/.test(pathname) && !story && root.querySelectorAll("[data-indexcard]").length > 1) {
      return { read: false };
    }
    if (/^\/news\/articles\/[^/]+\/?$/.test(pathname) && story && root.querySelector("h1")) {
      return {
        read: true, root,
        exclude: '[data-component="byline-block"], [data-component="links-block"], [data-component="tag-list-block"], [data-indexcard]'
      };
    }
  }

  if (hostname === "github.com") {
    const directory = /^\/[^/]+\/[^/]+(?:\/tree\/.+)?\/?$/.test(pathname)
      && document.querySelector('main table[aria-labelledby="folders-and-files"], main [data-testid="directory-content"]');
    const readme = /^\/[^/]+\/[^/]+\/blob\/.+\/readme(?:\.[^/]+)?$/i.test(pathname);
    if (!directory && !readme) return null;
    const root = document.querySelector("main article.markdown-body");
    if (root) return { read: true, root };
    if (directory) return { read: false };
  }

  if (hostname === "news.ycombinator.com" && /^\/(?:news\/?)?$/.test(pathname)
    && document.querySelectorAll("#hnmain .athing .titleline").length > 1) return { read: false };

  if (hostname === "developer.mozilla.org" && /^\/[^/]+\/docs\/.+/.test(pathname)) {
    const root = document.querySelector("main#content");
    if (root?.querySelector("h1") && root.querySelector(".content-section")) {
      return { read: true, root, exclude: 'mdn-survey, .baseline-indicator, .article-footer, section[aria-labelledby="see_also"]' };
    }
  }
  return null;
}
