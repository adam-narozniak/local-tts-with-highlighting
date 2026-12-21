const { DEFAULT_OPTIONS } = globalThis.LocalTtsConfig;
const SitePlugins = globalThis.LocalTtsSitePlugins;
const DomExtraction = SitePlugins.domExtraction;
const HOST_CLASSES = ["local-tts-message-host", "local-tts-message-min-height", "local-tts-github-issue-message-host", "local-tts-github-pr-message-host"];
const ITEM_HOST = "data-local-tts-item-host";

export default class MessageToolbarController {
  constructor({ state, pluginForMessage, readSingleMessage, sendMessage }) {
    this.state = state;
    this.toolbars = new Map();
    this.pendingPositions = new Set();
    this.pluginForMessage = pluginForMessage;
    this.readSingleMessage = readSingleMessage;
    this.sendMessage = sendMessage;
  }

  ensureMessageToolbar(message) {
    const plugin = this.pluginForMessage(message);
    const placement = this.messageToolbarPlacement(message, plugin);
    const host = placement.host;
    const previous = this.toolbars.get(message.id);
    // Frameworks can clone a row without cloning its click listener.
    for (const child of [...host.children]) {
      if (child.classList.contains("local-tts-message-toolbar") && this.toolbars.get(child.dataset.localTtsMessageId)?.toolbar !== child) {
        child.remove();
      }
    }
    if (previous?.host === host && previous.toolbar.parentElement === host && previous.toolbar.isConnected) {
      previous.message = message;
      this.positionToolbar(previous);
      return;
    }
    if (previous) this.removeToolbar(previous);
    if (!plugin.readableBodies) this.prepareMessageToolbarHost(message.element, placement);
    const toolbar = document.createElement("div");
    toolbar.className = "local-tts-message-toolbar";
    toolbar.dataset.localTtsMode = "message-play";
    toolbar.dataset.localTtsMessageId = message.id;
    if (plugin.interactionZIndex) toolbar.style.zIndex = plugin.interactionZIndex;
    toolbar.classList.toggle("local-tts-item-toolbar", Boolean(plugin.readableBodies));
    toolbar.hidden = Boolean(plugin.readableBodies);
    toolbar.classList.toggle("local-tts-github-pr-avatar-toolbar", placement.kind === "github-pr-avatar");
    toolbar.innerHTML = `
      <button class="local-tts-icon-button local-tts-message-button" data-local-tts-message-action="one" data-local-tts-icon="play" type="button"></button>
      <span class="local-tts-audio-warning" title="This tab appears muted. If you cannot hear speech, check the tab, browser, system speakers, and output device." aria-label="Audio may be muted" hidden>!</span>
    `;
    const action = "Play this " + (plugin.itemLabel || "message");
    const play = toolbar.querySelector("button");
    if (plugin.toolbarBelow) play.append(toolbar.querySelector(".local-tts-audio-warning"));
    play.setAttribute("aria-label", action);
    play.title = action;
    toolbar.addEventListener("click", event => {
      if (event.isTrusted === false || this.toolbars.get(message.id)?.toolbar !== toolbar || !toolbar.isConnected) return;
      const button = event.target.closest("button[data-local-tts-message-action]");
      if (!button) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.readSingleMessage(message.id, message.element);
    }, { signal: this.state.siteReader?.signal });
    const entry = { message, toolbar, host, plugin };
    this.toolbars.set(message.id, entry);
    if (placement.kind === "github-pr-avatar" || plugin.toolbarPlacement === "append") {
      host.append(toolbar);
    } else {
      host.prepend(toolbar);
    }
    this.renderAudioWarnings(toolbar);
    this.positionToolbar(entry);
  }

  clearMessageToolbars() {
    // Virtualized pages can reattach cached nodes after discovery stops.
    for (const entry of this.toolbars.values()) this.removeToolbar(entry);
    this.toolbars.clear();
    this.pendingPositions = new Set();
    for (const toolbar of document.querySelectorAll(".local-tts-message-toolbar")) this.removeToolbar({ toolbar });
    for (const block of document.querySelectorAll(".local-tts-message-inset")) clearInset(block);
    for (const host of document.querySelectorAll([...HOST_CLASSES.map(name => "." + name), `[${ITEM_HOST}]`].join(", "))) {
      host.style.removeProperty("--local-tts-message-min-height");
      host.removeAttribute(ITEM_HOST);
      host.classList.remove(...HOST_CLASSES);
    }
  }

  updateMessageToolbarPlacement(host, toolbar) {
    if (!toolbar) {
      return;
    }
    if (!host || !host.classList.contains("local-tts-github-issue-message-host")) {
      toolbar.classList.remove("local-tts-message-toolbar-inside");
      return;
    }
    toolbar.classList.remove("local-tts-message-toolbar-inside");
    const toolbarRect = toolbar.getBoundingClientRect();
    const hostStyles = window.getComputedStyle(host);
    const viewportGap = cssPixelValue(hostStyles.getPropertyValue("--local-tts-github-issue-toolbar-viewport-gap"));
    toolbar.classList.toggle("local-tts-message-toolbar-inside", toolbarRect.left < viewportGap);
  }

  positionToolbar({ message, toolbar, plugin }) {
    if (plugin.readableBodies) {
      this.scheduleUpdateMessageToolbarPositions(message.id);
    } else {
      this.updateMessageToolbarPosition(message, toolbar);
      this.updateMessageToolbarPlacement(toolbar.parentElement, toolbar);
    }
  }

  updateMessageToolbarPositions(ids = this.toolbars.keys()) {
    const items = [];
    for (const id of ids) {
      const entry = this.toolbars.get(id);
      if (!entry?.toolbar.isConnected) continue;
      if (entry.plugin.readableBodies) {
        items.push(entry);
      } else {
        this.positionToolbar(entry);
      }
    }

    // A feed can have hundreds of items. Separate layout reads from writes
    // so a rescan does not force a browser layout for every single button.
    for (const item of items) {
      clearItemLayout(item);
      item.position = null;
      if (item.toolbar.hidden) item.toolbar.hidden = false;
    }
    // Project the control beside the first painted text before measuring
    // its size. A hidden or unassigned slot gives it a zero-sized box.
    const slots = [];
    for (const { message, toolbar, plugin } of items) {
      if (!plugin.toolbarSlot) continue;
      const line = this.firstReadableLine(message, plugin);
      if (line) slots.push({ toolbar, slot: plugin.toolbarSlot(line.node) });
    }
    for (const { toolbar, slot } of slots) {
      if (slot !== toolbar.slot) toolbar.slot = slot;
    }
    // A virtualizer can already position the item. Forcing absolute rows
    // into normal flow moves the entire thread.
    for (const item of items) {
      const style = getComputedStyle(item.host);
      // X can drop its own relative positioning when it rewrites the
      // article classes. Keep the same containing block across that paint.
      item.anchorHost = style.position === "static" || (item.plugin.toolbarBelow && style.position === "relative");
      item.clipsY = style.overflowY && style.overflowY !== "visible";
      // A collapsed message may still expose Range rectangles for its text.
      // Keep observing it without forcing it open to fit the control.
      item.collapsed = item.clipsY && item.host.clientHeight === 0;
      item.needsHeight = item.clipsY && !item.collapsed && item.host.clientHeight < item.toolbar.offsetHeight;
    }
    for (const { host, anchorHost, needsHeight, collapsed } of items) {
      if (collapsed) continue;
      if (anchorHost) host.setAttribute(ITEM_HOST, "");
      if (needsHeight) host.classList.add("local-tts-message-min-height");
    }

    for (const item of items) {
      if (item.collapsed) continue;
      const line = this.firstReadableLine(item.message, item.plugin);
      if (line) measureItem(item, line);
    }
    const insetItems = items.filter(item => item.inset);
    for (const { inset } of insetItems) {
      inset.block.style.setProperty("--local-tts-message-padding", `${inset.padding}px`);
      inset.block.classList.add("local-tts-message-inset");
    }
    for (const item of insetItems) {
      const { inset } = item;
      const text = firstTextNodeRect(inset.node, inset.offset);
      if (text) item.position = itemPosition(item, text, lineLeft(text, inset.block, inset.markerSpace, item.scaleX));
    }
    for (const item of items) {
      const { toolbar, position } = item;
      if (position) {
        if (position.minHeight) {
          item.host.style.setProperty("--local-tts-message-min-height", `${position.minHeight}px`);
          item.host.classList.add("local-tts-message-min-height");
        }
        toolbar.style.left = `${Math.round(position.left)}px`;
        toolbar.style.top = `${Math.round(position.top)}px`;
      } else {
        clearItemLayout(item);
        toolbar.hidden = true;
      }
    }
  }

  updateMessageToolbarPosition(message, toolbar) {
    if (toolbar.classList.contains("local-tts-github-pr-avatar-toolbar")) {
      toolbar.hidden = false;
      toolbar.style.removeProperty("--local-tts-message-toolbar-top");
      return;
    }

    const line = this.firstReadableLine(message, this.pluginForMessage(message));
    toolbar.hidden = !line;
    if (!line) return;
    const hostRect = message.element.getBoundingClientRect();
    const lineRect = line.rect;
    if (!hostRect.height) {
      toolbar.hidden = true;
      return;
    }
    const button = toolbar.querySelector(".local-tts-message-button");
    const buttonHeight = button ? button.offsetHeight || 28 : 28;
    const lineCenter = lineRect.top - hostRect.top + lineRect.height / 2;
    const maxTop = Math.max(0, hostRect.height - buttonHeight);
    const top = clamp(lineCenter - buttonHeight / 2, 0, maxTop);
    toolbar.style.setProperty("--local-tts-message-toolbar-top", `${Math.round(top)}px`);
  }

  firstReadableLine(message, plugin) {
    const hooks = plugin.hooks || SitePlugins.unsupportedPlugin.hooks;
    const codeBehavior = this.state.options.codeBehavior || DEFAULT_OPTIONS.codeBehavior;
    const { roots, visible } = plugin.readableBodies?.(message.element) || {
      roots: [message.element],
      visible: node => !isVisuallyHiddenTextParent(node.parentElement, message.element)
    };
    for (const root of roots) {
      const line = firstLineInBody(root, hooks, visible, codeBehavior);
      if (line) return line;
    }
    return null;
  }

  syncMessageToolbars() {
    const ids = new Set(this.state.messages.map(message => message.id));
    for (const [id, entry] of this.toolbars) {
      if (!ids.has(id)) {
        this.removeToolbar(entry);
        this.toolbars.delete(id);
      }
    }
    for (const toolbar of document.querySelectorAll(".local-tts-message-toolbar")) {
      if (this.toolbars.get(toolbar.dataset.localTtsMessageId)?.toolbar !== toolbar) this.removeToolbar({ toolbar });
    }
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    if (!this.state.messageToolbarResizeObserver) {
      this.state.messageToolbarResizeObserver = new ResizeObserver(() => this.scheduleUpdateMessageToolbarPositions());
    }
    this.state.messageToolbarResizeObserver.disconnect();
    for (const message of this.state.messages) {
      this.state.messageToolbarResizeObserver.observe(message.element);
    }
  }

  messageToolbarPlacement(message, plugin) {
    const isGithubPullMessage = Boolean(plugin.isPullPage && plugin.isPullPage(location));
    if (isGithubPullMessage) {
      const timelineItem = message.element.closest(".TimelineItem");
      const avatar = timelineItem && timelineItem.querySelector(":scope > .TimelineItem-avatar");
      if (timelineItem && avatar) {
        return { kind: "github-pr-avatar", host: timelineItem };
      }
    }

    const isGithubIssueMessage = Boolean(plugin.isIssuePage && plugin.isIssuePage(location));
    return {
      kind: isGithubIssueMessage ? "github-issue" : "default",
      host: message.element
    };
  }

  prepareMessageToolbarHost(messageElement, placement) {
    const host = placement.host;
    host.classList.add("local-tts-message-host");
    host.classList.toggle("local-tts-github-issue-message-host", placement.kind === "github-issue");
    host.classList.toggle("local-tts-github-pr-message-host", placement.kind === "github-pr-avatar");

    if (host !== messageElement) {
      messageElement.classList.remove(...HOST_CLASSES);
    }
  }

  removeToolbar(entry) {
    // A host can clear its children before the discovery observer runs.
    const { toolbar, host = toolbar.parentElement } = entry;
    toolbar.remove();
    if (entry.inset) clearInset(entry.inset.block);
    if (host && !host.querySelector(":scope > .local-tts-message-toolbar")) {
      clearItemLayout({ host });
      host.classList.remove(...HOST_CLASSES);
    }
  }

  disconnectMessageToolbarResizeObserver() {
    if (this.state.messageToolbarResizeObserver) {
      this.state.messageToolbarResizeObserver.disconnect();
    }
    if (this.state.messageToolbarFrame) {
      window.cancelAnimationFrame(this.state.messageToolbarFrame);
      this.state.messageToolbarFrame = 0;
    }
  }

  async refreshAudioWarning(signal) {
    const response = await this.sendMessage({ type: "tabAudioState" });
    if (signal.aborted) return;
    this.state.audioWarning = {
      muted: Boolean(response.muted),
      reason: response.reason || ""
    };
    this.renderAudioWarnings();
  }

  startAudioWarningRefresh(signal) {
    const refresh = () => {
      if (!document.hidden) this.refreshAudioWarning(signal).catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh, { signal });
    document.addEventListener("visibilitychange", refresh, { signal });
    const timer = window.setInterval(refresh, 5000);
    signal.addEventListener("abort", () => window.clearInterval(timer), { once: true });
  }

  renderAudioWarnings(root = document) {
    const warnings = root.querySelectorAll(".local-tts-audio-warning");
    let layoutChanged = false;
    for (const warning of warnings) {
      const hidden = !this.state.audioWarning.muted;
      layoutChanged = layoutChanged || warning.hidden !== hidden;
      warning.hidden = hidden;
      warning.title = this.state.audioWarning.reason
        ? `This tab appears muted (${this.state.audioWarning.reason}). If you cannot hear speech, check the tab, browser, system speakers, and output device.`
        : "This tab appears muted. If you cannot hear speech, check the tab, browser, system speakers, and output device.";
    }
    if (layoutChanged) {
      this.scheduleUpdateMessageToolbarPositions();
    }
  }

  scheduleUpdateMessageToolbarPositions(id) {
    if (id) this.pendingPositions?.add(id);
    else this.pendingPositions = null; // Resize, font or warning changes affect every row.
    if (this.state.messageToolbarFrame) {
      return;
    }
    this.state.messageToolbarFrame = window.requestAnimationFrame(() => {
      this.state.messageToolbarFrame = 0;
      const ids = this.pendingPositions || this.toolbars.keys();
      this.pendingPositions = new Set();
      this.updateMessageToolbarPositions(ids);
    });
  }
}

function firstLineInBody(root, hooks, visible, codeBehavior) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  const sections = DomExtraction.createSectionTracker(root, hooks);
  let codeBlock, codeStart;
  while ((node = walker.nextNode())) {
    if (!node.nodeValue.trim() || !DomExtraction.isReadableTextNode(node, visible, hooks)) continue;
    const pre = node.parentElement.closest("pre");
    if (codeBehavior !== "include" && pre) continue;
    sections.advance(node);
    if (sections.skippingSources) continue;
    // Use the same original source span as speech for a leading code block,
    // including a language label stripped from the start of a text node.
    if (pre && pre !== codeBlock) {
      codeBlock = pre;
      codeStart = DomExtraction.preReadableSource(pre, visible, hooks).sourceWords?.[0]?.[0];
    }
    if (pre && codeStart && codeStart.node !== node) continue;
    const offset = pre ? codeStart?.startOffset : 0;
    const rect = firstTextNodeRect(node, offset);
    if (rect) {
      return { node, offset, rect };
    }
  }
  return null;
}

const ITEM_TEXT_GAP_PX = 8;

// The item owns the control even when its text lives inside a clipped
// expander, a link, or a subtree replaced on every streaming update.
function measureItem(item, line) {
  const { host, toolbar, plugin } = item;
  const box = toolbar.getBoundingClientRect();
  // Ranges and bounding boxes are in viewport pixels. A zoomed or scaled
  // card needs its padding and absolute offsets in local CSS pixels.
  item.scaleX = toolbar.offsetWidth && box.width / toolbar.offsetWidth || 1;
  item.scaleY = toolbar.offsetHeight && box.height / toolbar.offsetHeight || 1;
  const block = textBlock(line.node, host);
  const padding = cssPixelValue(getComputedStyle(block).paddingLeft);
  const markerSpace = block.matches("ol, ul") ? padding : 0;
  const textLeft = lineLeft(line.rect, block, markerSpace, item.scaleX);
  const anchor = plugin.toolbarBelow?.(host, textLeft, line);
  const left = anchor && anchor.left + (anchor.width - box.width) / 2;
  const top = anchor && anchor.bottom + 4 * item.scaleY;
  const requiredHeight = anchor ? top + box.height - host.getBoundingClientRect().top : 0;
  const bounds = toolbarBounds(host, plugin, textLeft, requiredHeight);
  if (anchor && left >= bounds.left && left + box.width <= textLeft && top >= bounds.top && top + box.height <= bounds.bottom) {
    item.position = toolbarOffsets(item, box, left, top);
    // A compact row without actions can end just below the avatar. Keep
    // Play in this row without clamping it back onto the profile link.
    const bottom = Math.ceil(item.position.top + box.height / item.scaleY);
    if (bottom > host.clientHeight) item.position.minHeight = bottom;
    return;
  }
  const fallbackTop = itemTop(item, line.rect, box, bounds);
  const edge = obstacleBoundary(host, plugin, textLeft, fallbackTop, box, bounds.left) + 4;
  const minTextLeft = edge + box.width + ITEM_TEXT_GAP_PX * item.scaleX;
  if (textLeft < minTextLeft) {
    // Preserve existing padding and reserve only the missing space.
    const missing = (minTextLeft - textLeft) / item.scaleX;
    item.inset = { block, node: line.node, offset: line.offset, markerSpace, padding: padding + missing, requiredHeight };
  } else {
    // A preferred column can use spare space without forcing a text inset.
    const column = plugin.toolbarColumnLeft?.(host) ?? textLeft;
    item.position = itemPosition(item, line.rect, clamp(column, minTextLeft, textLeft), box, fallbackTop);
  }
}

function itemTop(item, text, current, bounds) {
  const { host, clipsY, scaleY } = item;
  const top = text.top + (text.height - current.height) / 2;
  let min = bounds.top;
  let max = bounds.bottom - current.height;
  if (clipsY) {
    const start = host.getBoundingClientRect().top + host.clientTop * scaleY;
    min = Math.max(min, start);
    max = Math.min(max, start + host.clientHeight * scaleY - current.height);
  }
  return clamp(top, min, max);
}

function itemPosition(item, text, textLeft, current = item.toolbar.getBoundingClientRect(), top) {
  // Reserving space can reflow both this line and its clipping ancestors.
  top ??= itemTop(item, text, current, toolbarBounds(item.host, item.plugin, textLeft, item.inset.requiredHeight));
  const left = textLeft - current.width - ITEM_TEXT_GAP_PX * item.scaleX;
  return toolbarOffsets(item, current, left, top);
}

function toolbarOffsets({ toolbar, scaleX, scaleY }, current, left, top) {
  // Use the actual origin of the positioned box. Inline custom elements,
  // transformed rows and slotted children need not share the item's origin.
  return {
    left: cssPixelValue(toolbar.style.left) + (left - current.left) / scaleX,
    top: cssPixelValue(toolbar.style.top) + (top - current.top) / scaleY
  };
}

function textBlock(node, item) {
  const list = node.parentElement.closest("ol, ul");
  if (list && item.contains(list)) return list;
  let block = node.parentElement;
  while (block !== item && ["inline", "contents"].includes(getComputedStyle(block).display)) {
    block = block.parentElement;
  }
  return block;
}

function lineLeft(text, block, markerSpace, scaleX) {
  // A leading image, list marker or bidirectional run can paint to the
  // left of the first glyph. Keep the whole text column clear.
  const column = block.getBoundingClientRect();
  if (!column.width) return text.left;
  const padding = cssPixelValue(getComputedStyle(block).paddingLeft);
  return Math.min(text.left, column.left + (block.clientLeft + padding - markerSpace) * scaleX);
}

function toolbarBounds(item, plugin, textLeft, requiredHeight) {
  const bounds = { left: 0, top: -Infinity, bottom: Infinity };
  let checkVertical = Boolean(plugin.toolbarBelow);
  for (let ancestor = item; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    const card = ancestor === item && plugin.toolbarWithinCard;
    const containsPaint = /paint|strict|content/.test(style.contain);
    const clips = style.overflowX !== "visible" || containsPaint;
    if (card || clips) {
      const left = ancestor.getBoundingClientRect().left + ancestor.clientLeft;
      // A padded card can border the next feed column. A text-only item
      // with no inset can use the ordinary outside margin.
      if (clips || left < textLeft) bounds.left = Math.max(bounds.left, left);
    }
    // A scrollable feed can bring offscreen rows into view. Clipping on
    // the outer page shell says nothing about space inside those rows.
    if (checkVertical && ancestor !== item) {
      const scrolls = ["auto", "scroll", "overlay"].includes(style.overflowY);
      // overflow-x:hidden also computes to overflow-y:auto on a fixed
      // row. Do not make users scroll a single card to find its button.
      if (scrolls || containsPaint || ["hidden", "clip"].includes(style.overflowY)) {
        const rect = ancestor.getBoundingClientRect();
        const scale = ancestor.offsetHeight && rect.height / ancestor.offsetHeight || 1;
        const top = rect.top + cssPixelValue(style.borderTopWidth) * scale;
        const bottom = rect.bottom - cssPixelValue(style.borderBottomWidth) * scale;
        if (scrolls && bottom - top - cssPixelValue(style.paddingTop) * scale >= requiredHeight) {
          checkVertical = false;
        } else {
          bounds.top = Math.max(bounds.top, top);
          bounds.bottom = Math.min(bounds.bottom, bottom);
        }
      }
    }
  }
  return bounds;
}

function obstacleBoundary(item, plugin, textLeft, top, box, edge) {
  if (plugin.toolbarObstacles) {
    for (const obstacle of item.querySelectorAll(plugin.toolbarObstacles)) {
      const rect = obstacle.getBoundingClientRect();
      if (rect.right <= textLeft && rect.top < top + box.height && rect.bottom > top) {
        edge = Math.max(edge, rect.right);
      }
    }
  }
  return edge;
}

function clearItemLayout(entry) {
  const { host, inset } = entry;
  if (inset) clearInset(inset.block);
  entry.inset = null;
  host.style.removeProperty("--local-tts-message-min-height");
  host.removeAttribute(ITEM_HOST);
  host.classList.remove("local-tts-message-host", "local-tts-message-min-height");
  if (host.classList.contains("local-tts-message-inset")) clearInset(host);
  // Frameworks can clone a padded block. Nested replies own their own inset.
  for (const block of host.querySelectorAll(".local-tts-message-inset")) {
    if (block.closest("[data-local-tts-message-id]") === host) clearInset(block);
  }
}

function clearInset(block) {
  block.classList.remove("local-tts-message-inset");
  block.style.removeProperty("--local-tts-message-padding");
}

function cssPixelValue(value) {
  const numericValue = Number.parseFloat(value);
  return Number.isFinite(numericValue) ? numericValue : 0;
}

function isVisuallyHiddenTextParent(element, root) {
  let current = element;
  while (current && current !== root.parentElement) {
    if (current.hidden || current.getAttribute("aria-hidden") === "true") {
      return true;
    }
    if (/\b(?:sr-only|visually-hidden)\b/.test(current.className || "")) {
      return true;
    }
    const style = getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return true;
    }
    const rect = current.getBoundingClientRect();
    const clipped = /rect\(0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?[, ]+0(?:px)?\)|inset\(50%\)/i.test(`${style.clip} ${style.clipPath}`);
    if (clipped && rect.width <= 1 && rect.height <= 1) {
      return true;
    }
    if (current === root) {
      break;
    }
    current = current.parentElement;
  }
  return false;
}

function firstTextNodeRect(node, start = 0) {
  const painted = /[^\s\p{Default_Ignorable_Code_Point}]/gu;
  painted.lastIndex = start;
  const match = painted.exec(node.nodeValue || "");
  if (!match) {
    return null;
  }
  const range = document.createRange();
  range.setStart(node, match.index);
  range.setEnd(node, painted.lastIndex);
  const rect = [...range.getClientRects()].find(candidate => candidate.width || candidate.height) || range.getBoundingClientRect();
  range.detach();
  return rect && rect.height >= 8 && rect.width >= 1 ? rect : null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
