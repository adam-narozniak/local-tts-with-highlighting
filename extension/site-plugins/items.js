// Some feeds render both the folded and expanded body at once. Choose a
// single displayed representation and keep its original text nodes.
function firstBody(element, selector, visible) {
  return [...element.querySelectorAll(selector)].find(visible);
}

const facebookPreview = '[data-ad-preview="message"], [data-ad-comet-preview="message"]';
const facebookBody = '[data-ad-rendering-role="story_message"], ' + facebookPreview;
const facebook = {
  id: "facebook", label: "Facebook", itemLabel: "post",
  toolbarWithinCard: true,
  hosts: ["facebook.com", "www.facebook.com"],
  messageSelector: '[data-pagelet^="FeedUnit_"], [data-pagelet^="TimelineFeedUnit_"], [role="article"], ' + facebookBody,
  messageIdentityAttributes: ["data-post-id", "href", "data-pagelet"],
  messageContentAttributes: ["data-ad-rendering-role", "data-ad-preview", "data-ad-comet-preview"],
  content(element, visible) {
    // Feed units may wrap an article, which itself contains a nested preview.
    if (element.parentElement?.closest(this.messageSelector)) return null;
    const body = element.matches(facebookBody) ? element : firstBody(element, facebookBody, visible);
    return body && (firstBody(body, facebookPreview, visible) || body);
  },
  identity(element) {
    const links = 'a[href*="/posts/"], a[href*="/reel/"], a[href*="story_fbid="], a[href*="/permalink/"]';
    const link = [...element.querySelectorAll(links)].find(anchor => !anchor.closest(facebookBody));
    return element.getAttribute("data-post-id")
      || link?.getAttribute("href")?.match(/(?:\/(?:posts|permalink|reel)\/|[?&]story_fbid=)([\w-]+)/)?.[1];
  },
  skipSelector: '[role="button"]:not(:has([role="button"])), [data-ad-rendering-role="comment"]'
};

const linkedin = {
  id: "linkedin", label: "LinkedIn", itemLabel: "post",
  toolbarWithinCard: true,
  hosts: ["linkedin.com", "www.linkedin.com"],
  messageSelector: 'article[data-activity-urn], article.main-feed-activity-card, .feed-shared-update-v2, [data-urn^="urn:li:activity:"], [data-testid="mainFeed"] [role="listitem"][componentkey], [componentkey^="update-card"]',
  messageIdentityAttributes: ["data-activity-urn", "data-urn", "componentkey"],
  content(element, visible) {
    if (element.parentElement?.closest(this.messageSelector)) return null;
    const body = '.attributed-text-segment-list__content, [data-testid="expandable-text-box"], .update-components-text, .feed-shared-update-v2__description';
    return firstBody(element, body, node => visible(node) && !node.closest('.comments-comment-item, [componentkey^="comment-"], [componentkey*=":comment:"]'));
  },
  identity(element) {
    return element.getAttribute("data-activity-urn") || element.getAttribute("data-urn") || element.getAttribute("componentkey");
  },
  skipSelector: '[role="button"], [data-testid="expandable-text-button"], .feed-shared-inline-show-more-text__see-more-less-toggle',
  // The public company feed has a full-card link at z-index 100.
  interactionZIndex: 101
};

const reddit = {
  id: "reddit", label: "Reddit", itemLabel: "post",
  toolbarWithinCard: true,
  hosts: ["reddit.com", "www.reddit.com", "old.reddit.com"],
  messageSelector: 'shreddit-post, .thing.link[data-fullname], [data-testid="post-container"]',
  messageIdentityAttributes: ["post-id", "data-post-id", "data-fullname", "permalink"],
  messageContentAttributes: ["slot", "data-click-id"],
  content(element, visible) {
    if (element.parentElement?.closest(this.messageSelector)) return null;
    const own = node => visible(node) && node.closest(this.messageSelector) === element && !node.closest('shreddit-comment, .thing.comment, .local-tts-message-toolbar');
    return [
      firstBody(element, '[slot="title"], h1, a.title, [data-testid="post-title"], [data-click-id="body"] h3', own),
      firstBody(element, '[slot="text-body"], shreddit-post-text-body, .usertext-body .md, [data-click-id="text"], [id$="-post-rtjson-content"]', own)
    ];
  },
  identity(element) {
    return element.getAttribute("post-id") || element.getAttribute("data-post-id") || element.getAttribute("data-fullname")
      || element.id || element.getAttribute("permalink");
  },
  skipSelector: 'shreddit-post-flair, [slot="post-flair"], shreddit-comment, .thing.comment, [role="button"]',
  // Use the visible title or body slot even if both copies are mounted.
  toolbarSlot(node) {
    return node.parentElement.closest("shreddit-post > [slot]")?.slot || "";
  }
};

const xPost = 'article, [data-testid="tweet"][role="article"]';
const xEmbed = '[data-slot="embedded-tweet-frame"], [data-testid="card.wrapper"], [data-testid="quoteTweet"]';
const xBody = '[data-testid="tweetText"], .whitespace-pre-wrap[dir="auto"]';
const xLongformBody = '.x-article-body, [data-testid="twitterArticleRichTextView"]';
const xLongformTitle = 'h1.font-article, [data-testid="twitterArticleTitle"]';
const xLongform = xLongformBody + ", " + xLongformTitle;
const xContent = xBody + ", " + xLongform;
const xAvatar = '.x-avatar, [data-testid="Tweet-User-Avatar"], [data-slot="avatar"]';
// In a native repost the outer article holds the attribution. Its direct
// child owns the author's text and avatar. Quotes have a separate frame.
const xArticle = 'article[role="none"]:not(' + xEmbed + ')';
const xRepost = xArticle + " > " + xArticle;
// Opening a post from the feed briefly renders one or more previews beside
// a loading skeleton. The actual thread mounts its articles in list rows.
const xPreview = '[class*="--x-timeline-max-width"]:has(> div > article)';
const previousReposts = new WeakMap();
const repostsByRow = new WeakMap();
let nextRepost = 0;

// Only a link *inside* the post can be a quote. X also makes the whole
// timeline row clickable and can give the timestamp anchor role="link".
function tweetPart(element, selector, include = () => true) {
  return firstBody(element, selector, node => {
    if (node.closest(x.messageSelector) !== element) return false;
    const frame = node.parentElement.closest(xEmbed + ', [role="link"]');
    return (!frame || frame === element || !element.contains(frame)) && include(node);
  });
}

function statusId(path) {
  return path?.match(/\/status\/(\d+)\/?(?:[?#]|$)/)?.[1];
}

function postId(element) {
  // Feed rows and replies own a data-href. The focal post only has a
  // timestamp link, sometimes *after* links in the text and media.
  const id = element.getAttribute("data-tweet-id") || statusId(element.getAttribute("data-href"));
  if (id) return id;
  if (element.matches(xRepost)) return postId(element.parentElement) || timestampId(element);
  return statusId(element.closest("[data-href]")?.getAttribute("data-href")) || timestampId(element);
}

function timestampId(element) {
  const link = tweetPart(element, 'a[href*="/status/"]', node =>
    !node.closest(xContent) && statusId(node.getAttribute("href")));
  return statusId(link?.getAttribute("href"));
}

function repostState(element) {
  if (!element.matches(xRepost)) return null;
  const outer = element.parentElement;
  // An unmarked quote can be a direct child too. The attribution has
  // no author header of its own, and both articles share one status.
  const label = element.previousElementSibling;
  if (tweetPart(outer, xAvatar, avatar => !label?.contains(avatar)) || timestampId(outer)) return null;
  const outerId = postId(outer);
  const innerId = element.getAttribute("data-tweet-id") || statusId(element.getAttribute("data-href")) || timestampId(element);
  if (outerId && innerId && outerId === innerId) return "ready";
  if (!hasRepostAttribution(element, outer, label)) return null;
  // X may recycle a row before replacing the old timestamp. Neither
  // the label nor the stale body belongs to a playable post yet.
  return outerId && innerId ? "pending" : "ready";
}

function hasRepostAttribution(element, outer, label) {
  // Without two permalinks require attribution evidence. A link inside
  // the author's own text can just be a mention or an external URL.
  if (!label) return false;
  const body = tweetPart(outer, xBody);
  if (body && !label.contains(body)) return false;
  if (label.matches('[data-testid="socialContext"]') || label.querySelector('[data-testid="socialContext"]')) return true;
  const link = label.matches("a") ? label : label.querySelector("a");
  if (link?.hasAttribute("href") && !repostHandle(element)) return false;
  const text = label.textContent.trim();
  // Check a standalone attribution before rejecting inline mentions.
  if (/^@?[\p{L}\p{N}_]+\s+reposted$/iu.test(text)) return true;
  if (/@\w+/.test(text)) return false; // Author headers and inline mentions.
  // X may localize the entire attribution link or wrap only the account
  // name. A bare author link or an inline mention is insufficient.
  if (link && !link.textContent.trim().startsWith("@")) {
    const suffix = label.nextSibling?.nodeType === 3 && label.nextSibling.textContent.trim();
    if (!body && (text !== link.textContent.trim() || suffix)) return true;
    if (body && text.startsWith(link.textContent.trim()) && tweetPart(element, xAvatar)) return true;
    if (/\breposted$/i.test(text) && text.startsWith(link.textContent.trim())) return true;
  }
  return false;
}

function repostHandle(element) {
  const label = element.previousElementSibling;
  const profileLink = label?.matches("a[href]") ? label : label?.querySelector("a[href]");
  const href = profileLink?.getAttribute("href");
  if (!href) return null;
  try {
    const profile = new URL(href, "https://" + x.hosts[0]);
    if (!x.hosts.includes(profile.hostname)) return null;
    return profile.pathname.match(/^\/(\w+)\/?$/)?.[1]?.toLowerCase();
  } catch {
    return null;
  }
}

function repostRow(element) {
  return element.parentElement.closest("[data-href]") || element.parentElement;
}

// Reconcile one scan at a time. Two accounts can repost the same status,
// and X may replace or reorder both rows before all profile links load.
// Keep only the last scan's identities, without retaining its DOM nodes.
function matchReposts(document, elements, isReadable) {
  const available = previousReposts.get(document) || new Set();
  const positions = new Map();
  for (const prior of available) {
    if (prior.index != null) positions.set(prior.id + ":" + prior.index, prior);
  }
  const rows = [];
  const hidden = new Set();
  for (const element of elements) {
    if (!element.matches(xRepost)) continue;
    const row = repostRow(element);
    const index = row.closest("[data-index]")?.getAttribute("data-index");
    const handle = repostHandle(element);
    const id = postId(element);
    const previous = repostsByRow.get(row);
    if (!isReadable(element)) {
      if (previous && previous.id === id && (!handle || !previous.handle || handle === previous.handle)) hidden.add(previous);
      continue;
    }
    const occupant = available.has(previous) && previous.id === id ? previous : positions.get(id + ":" + index);
    rows.push({ row, id, handle, index, confirmed: Boolean(handle), previous, occupant });
  }

  function assign(matches) {
    for (const current of rows) {
      if (current.key) continue;
      for (const prior of available) {
        if (prior.id !== current.id || (current.handle && prior.handle && current.handle !== prior.handle)) continue;
        if (!matches(current, prior)) continue;
        current.key = prior.key;
        if (current.previous === prior && prior.confirmed) current.confirmed = true;
        current.handle ||= prior.handle;
        available.delete(prior);
        break;
      }
    }
  }
  // A handle previously seen on this DOM row survives a link reload.
  // A handle inferred from a replacement's index must yield to a real
  // profile link if the replacements finish loading in a different order.
  const sameAccount = (current, prior) => current.handle && current.handle === prior.handle;
  const sameIndex = (current, prior) => current.index != null && current.index === prior.index;
  const surviving = (current, prior) => current.previous === prior;
  assign((current, prior) => surviving(current, prior) && (!prior.handle || sameAccount(current, prior)));
  assign((current, prior) => sameAccount(current, prior) && sameIndex(current, prior));
  // A different account on a previously occupied row is positive evidence
  // of a swap. A new copy alone does not displace a surviving account.
  assign((current, prior) => sameAccount(current, prior) && current.occupant?.handle && current.occupant.handle !== current.handle);
  assign((current, prior) => surviving(current, prior) && prior.confirmed);
  assign(sameAccount);
  assign(surviving);
  assign(sameIndex);
  // Follow moves through the previous positions. For [A, B] becoming
  // [?, A], B is the remaining candidate for the first row until its
  // profile link arrives. A new position has no such evidence.
  const displaced = new Map(rows.filter(row => row.confirmed && row.key && row.occupant)
    .map(row => [row.key, row.occupant]));
  for (const current of rows) {
    if (current.key || current.handle) continue;
    while (displaced.has(current.occupant?.key)) {
      const key = current.occupant.key;
      current.occupant = displaced.get(key);
      displaced.delete(key);
    }
  }
  assign((current, prior) => !current.handle && current.occupant === prior);

  // A temporarily empty row can return. Keep its identity only if no
  // readable replacement already claimed it during this scan.
  const identities = new Set([...hidden].filter(prior => available.has(prior)));
  for (const { row, id, handle, index, key, confirmed } of rows) {
    const identity = { id, handle, index, confirmed, key: key || id + "-repost-" + ++nextRepost };
    identities.add(identity);
    repostsByRow.set(row, identity);
  }
  previousReposts.set(document, identities);
}

const x = {
  id: "x", label: "X", itemLabel: "post",
  toolbarWithinCard: true,
  hosts: ["x.com", "www.x.com"],
  messageSelector: xPost,
  messageContextSelector: xPreview,
  messageIdentityAttributes: ["href", "data-href", "data-tweet-id", "data-index"],
  messageContentAttributes: ["data-slot", "dir"],
  content(element, visible) {
    if (element.closest(xEmbed + ', [data-testid="GrokDrawer" i]')) return null;
    // The attribution can use the same text classes as the post body.
    if (element.matches(xArticle) && [...element.children].some(repostState)) return null;
    const repost = repostState(element);
    if (repost === "pending") return null;
    const outer = repost ? element.parentElement : element;
    if (outer.parentElement?.closest(this.messageSelector)) return null;
    const group = outer.parentElement?.parentElement;
    if (group?.matches(xPreview)
      && firstBody(group, ':scope > div:not(:has(> article)) [role="status"] [class*="x-skeleton-shimmer"]', visible)) return null;
    if (!element.matches('[data-testid="tweet"]') && !postId(element)) return null;
    // Each paragraph in an X Article can match the ordinary post selector.
    // Read the enclosing body once, leaving the byline and author card out.
    const article = tweetPart(element, xLongformBody, visible);
    if (article) return [tweetPart(element, xLongformTitle, visible), article];
    return tweetPart(element, xBody, visible);
  },
  prepareIdentities: matchReposts,
  identity(element) {
    const id = postId(element);
    if (!id || !element.matches(xRepost)) return id;
    const entry = repostsByRow.get(repostRow(element));
    const handle = repostHandle(element);
    // A changed identity between scans triggers full discovery. Never let
    // a recycled row keep playing the previous status.
    return entry?.id === id && (!handle || entry.handle === handle) ? entry.key : null;
  },
  toolbarObstacles: xAvatar + ", img",
  toolbarBelow(element, textLeft, { node, rect: line }) {
    // A centered headline can start to the right of the avatar even
    // though the article's cover occupies the space below the avatar.
    if (node.parentElement.closest(xLongform)) return;
    // Only feed layouts leave a column below the photo. A focal post can
    // put its full-width text directly under the same author header.
    for (const avatar of element.querySelectorAll(xAvatar)) {
      if (avatar.closest(this.messageSelector) !== element || avatar.closest(xEmbed)) continue;
      const rect = avatar.getBoundingClientRect();
      if (rect.width && rect.height && rect.right <= textLeft && rect.top <= line.top) return rect;
    }
  },
  skipSelector: [
    xEmbed, '[role="button"], [data-testid="tweet-text-show-more-link"]',
    // An article can contain whole posts or linked cards alongside prose.
    `:is(${xLongformBody}) :is(${xPost}, div[role="link"])`
  ].join(", ")
};

const outlookBody = '[id^="UniqueMessageBody"], [data-testid="message-body"]';
const outlook = {
  id: "outlook", label: "Outlook", itemLabel: "email",
  hosts: ["outlook.live.com", "outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft"],
  matchesPath: url => /^\/(?:mail|owa)(?:\/|$)/i.test(url.pathname),
  messageSelector: outlookBody + ', [data-app-section="MailReadCompose"] [role="document"], #ReadingPaneContainerId [role="document"]',
  messageIdentityAttributes: ["data-item-id", "data-itemid", "data-message-id", "data-app-section"],
  content(element) {
    if (element.closest('[role="textbox"], [contenteditable=true]') || element.parentElement?.closest(outlookBody)) return null;
    if (element.matches(outlookBody)) return element;
    // A reading-pane document may contain several separate message bodies.
    return element.querySelector(outlookBody) || element.parentElement?.closest(this.messageSelector) ? null : element;
  },
  identity(element) {
    // "UniqueMessageBody" is reused for every expanded email in a thread.
    const host = element.closest("[data-item-id], [data-itemid], [data-message-id]");
    return host?.getAttribute("data-item-id") || host?.getAttribute("data-itemid") || host?.getAttribute("data-message-id");
  },
  skipSelector: [
    '[role="button"]', 'blockquote[type="cite"]', '.gmail_quote', '.x_gmail_quote', '.yahoo_quoted', '.x_yahoo_quoted',
    '[id$="divRplyFwdMsg" i]', '[id$="divRplyFwdMsg" i] ~ *'
  ].join(", ")
};

const youtube = {
  id: "youtube", label: "YouTube", itemLabel: "comment",
  hosts: ["youtube.com", "www.youtube.com"],
  messageSelector: "ytd-comment-view-model, ytd-comment-renderer",
  messageIdentityAttributes: ["href", "comment-id", "data-comment-id"],
  pageKey: url => url.pathname === "/watch" ? "/watch?v=" + url.searchParams.get("v") : url.pathname,
  content(element, visible) {
    return firstBody(element, "#content-text", node => visible(node) && node.closest(this.messageSelector) === element);
  },
  identity(element) {
    const link = element.querySelector('#published-time-text a[href*="lc="], a#published-time-text[href*="lc="]');
    return element.getAttribute("comment-id") || element.getAttribute("data-comment-id")
      || link?.getAttribute("href").match(/[?&]lc=([^&#]+)/)?.[1];
  },
  toolbarObstacles: "#author-thumbnail, #author-thumbnail-button",
  skipSelector: '[role="button"], #more, #less'
};

module.exports = [facebook, linkedin, reddit, x, outlook, youtube];
