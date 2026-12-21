// Some renderers emit several markdown blocks per answer. Prefer the most
// specific available representation and keep all of its blocks in DOM order.
function blocks(root, visible, ...selectors) {
  for (const selector of selectors) {
    const matches = [...root.querySelectorAll(selector)].filter(visible);
    if (matches.length) return matches;
  }
  return null;
}

const claudeUser = '[data-testid="user-message"]';
const claudeMessage = claudeUser + ', [data-testid="assistant-message"], div.font-claude-response';
const claude = {
  id: "claude",
  label: "Claude",
  hosts: ["claude.ai"],
  messageSelector: claudeMessage,
  messageIdentityAttributes: ["data-turn-key"],
  messageContentAttributes: ["data-is-streaming"],
  role(element) {
    // Older conversations put this font class on the answer, but also on
    // unrelated project links in the side pane.
    if (element.parentElement?.closest(claudeMessage) || element.closest("a, nav, aside")) return null;
    return element.matches(claudeUser) ? "user" : "assistant";
  },
  identity: element => element.closest("[data-turn-key]")?.dataset.turnKey || element.dataset.messageId,
  content(element, visible) {
    return element.matches(claudeUser)
      ? blocks(element, visible, ".cds-user-message-body") || element
      : blocks(element, visible, ".standard-markdown", ".prose") || element;
  },
  skipSelector: '[data-testid="thinking-block"], [data-testid="tool-use"], [data-testid$="message-actions"], [role="status"], .thinking-block'
};

const deepseekUser = '.ds-user-message, .fbb737a4, [data-role="user"], [data-testid="user-message"]';
const deepseekMessage = '.ds-message, .ds-user-message, .fbb737a4, [data-testid="user-message"], [data-testid="assistant-message"]';
const deepseek = {
  id: "deepseek",
  label: "DeepSeek",
  hosts: ["chat.deepseek.com"],
  messageSelector: deepseekMessage,
  messageIdentityAttributes: ["data-role"],
  role(element) {
    if (element.parentElement?.closest(deepseekMessage)) return null;
    return element.matches(deepseekUser) || element.querySelector(deepseekUser) ? "user" : "assistant";
  },
  identity: element => element.closest("[data-message-id]")?.dataset.messageId,
  content(element, visible) {
    if (this.role(element) === "user") {
      return blocks(element, visible, ".ds-collapsible-text", ".fbb737a4", ".ds-user-message") || element;
    }
    // A reasoning panel may have its own .ds-markdown before the reply.
    return blocks(element, visible, ".ds-assistant-message-main-content", ".ds-markdown");
  },
  skipSelector: '.ds-think-content, .ds-think, ._4d41763, [data-testid="thinking"], .ds-icon-button, .ds-markdown-cite, .ds-message-actions'
};

const grokRow = '[data-plane-row^="response:"]';
const grokUser = '[data-testid="user-message"], [data-testid="grokUserMessage"], [data-testid="grokQuery"], [data-role="user"]';
const grokAnswer = '[data-testid="assistant-message"], [data-testid="grokResponse"], [data-testid="grokResponseText"]';
const grokBubble = '.message-bubble, ' + grokUser + ', ' + grokAnswer;
const grok = {
  id: "grok",
  label: "Grok",
  hosts: ["grok.com"],
  messageSelector: grokRow + ", " + grokBubble,
  messageIdentityAttributes: ["data-plane-row", "data-response-id", "data-role"],
  messageContentAttributes: ["data-bubble-text", "data-response-markdown", "data-no-copy"],
  role(element) {
    if (element.parentElement?.closest(this.messageSelector)) return null;
    if (element.matches(grokUser) || element.querySelector(grokUser)) return "user";
    if (element.matches(grokAnswer) || element.querySelector(grokAnswer + ", [data-response-markdown], .response-content-markdown")) return "assistant";
    return element.querySelector("[data-bubble-text], .whitespace-pre-wrap") ? "user" : null;
  },
  identity(element) {
    return element.dataset.planeRow || element.dataset.responseId || element.dataset.messageId
      || element.closest('[id^="response-"]')?.id;
  },
  content(element, visible) {
    return this.role(element) === "user"
      ? blocks(element, visible, "[data-bubble-text]", ".whitespace-pre-wrap", grokUser) || element
      : blocks(element, visible, "[data-response-markdown]", ".response-content-markdown", '[data-testid="grokResponseText"]', grokAnswer) || element;
  },
  skipSelector: '[data-no-copy], [data-pdf-exclude], [data-trace-slot], [data-attachment], [role="status"], [data-testid="user-message-actions"], [data-testid="response-footer-actions"]'
};

const grokX = {
  ...grok,
  id: "grok-x",
  label: "Grok on X",
  hosts: ["x.com", "www.x.com"],
  matchesPath: url => /^\/i\/grok(?:\/|$)/.test(url.pathname),
  pageKey: url => url.pathname + "?conversation=" + (url.searchParams.get("conversation") || ""),
  role(element) {
    if (element.closest('[data-testid="tweet"], nav, aside')) return null;
    return grok.role(element);
  },
  skipSelector: grok.skipSelector + ', [data-testid="tweet"], [data-testid="tweetText"]'
};

const perplexityUser = '[data-message-bubble="right"], [data-testid="query-text"]';
const perplexityMessage = perplexityUser + ', [data-workflow-final-text], [data-testid="answer"]';
const perplexity = {
  id: "perplexity",
  label: "Perplexity",
  hosts: ["www.perplexity.ai", "perplexity.ai"],
  messageSelector: perplexityMessage,
  messageIdentityAttributes: ["data-message-bubble", "data-workflow-final-text", "data-entry-id"],
  messageContentAttributes: ["data-renderer", "data-workflow-text-footer", "data-pplx-citation", "data-context-pane"],
  role(element) {
    if (element.parentElement?.closest(perplexityMessage) || element.closest("[data-context-pane], aside")) return null;
    return element.matches(perplexityUser) ? "user" : "assistant";
  },
  // data-workflow-entry is a list position. It is not a durable response ID.
  identity: element => element.dataset.messageId || element.closest("[data-entry-id]")?.dataset.entryId,
  content(element, visible) {
    // Workflow status and source counts arrive before the first answer block.
    const answer = blocks(element, visible, ".prose", "[data-renderer]");
    return answer || (element.hasAttribute("data-workflow-final-text") ? null : element);
  },
  skipSelector: "[data-workflow-text-footer], [data-pplx-citation], [data-citation], [data-testid=related-questions], .citation"
};

module.exports = [claude, deepseek, grok, grokX, perplexity];
