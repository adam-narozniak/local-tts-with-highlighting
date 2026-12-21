// Gemini's public shares render a response-container directly. In the app,
// model-response owns that container and may replace it while streaming.
const gemini = {
  id: "gemini",
  label: "Gemini",
  hosts: ["gemini.google.com"],
  messageSelector: "user-query, model-response, share-turn-viewer response-container",
  // Gemini puts short prompts in the screen-reader heading and marks the
  // displayed paragraph aria-hidden. Map speech to the visible copy only.
  paintedAriaHiddenSelector: "user-query .query-text p.query-text-line",
  toolbarColumnLeft(element) {
    // The full prompt row starts at the reply's text column, even before
    // Gemini renders the reply. Only the bubble inside it is right-aligned.
    if (!element.matches("user-query")) return;
    const row = element.getBoundingClientRect();
    if (row.width) return row.left;
  },
  role(element) {
    if (element.parentElement?.closest("model-response, response-container")) return null;
    return element.matches("user-query") ? "user" : "assistant";
  },
  content(element, visible) {
    if (element.matches("user-query")) return [...element.querySelectorAll(".query-text")].find(visible);
    const body = [...element.querySelectorAll(".presented-response-container")].find(visible) || element;
    return [...body.querySelectorAll("message-content")];
  },
  identity(element) {
    return element.dataset.messageId || element.id || element.querySelector("message-content")?.id
      || element.closest("share-turn-viewer, .conversation-container")?.id;
  },
  skipSelector: ".cdk-visually-hidden, mat-icon, model-thoughts, processing-state, source-footnote, sources-carousel, generated-image"
};

const studio = {
  id: "ai-studio",
  label: "Google AI Studio",
  hosts: ["aistudio.google.com"],
  messageSelector: "ms-chat-turn",
  messageIdentityAttributes: ["data-turn-id", "data-turn-role"],
  role(element) {
    if (element.closest("ms-prompt-box")) return null;
    const role = (element.dataset.turnRole || element.querySelector("[data-turn-role]")?.dataset.turnRole)?.toLowerCase();
    if (role === "user" || element.matches(".user-turn")
      || element.querySelector(".chat-turn-container.user, .user-prompt-container")) return "user";
    if (role === "model" || element.matches(".model-turn")
      || element.querySelector(".chat-turn-container.model, .model-prompt-container")) return "assistant";
    return null;
  },
  content(element) {
    // A turn can alternate prose and code. Thoughts can also contain full
    // text chunks, so exclude their entire subtree even while expanded.
    return [...element.querySelectorAll("ms-text-chunk, ms-code-chunk, ms-prompt-chunk > ms-cmark-node")]
      .filter(chunk => !chunk.closest("ms-thought-chunk, .thought-panel"));
  },
  identity: element => element.dataset.turnId || element.dataset.messageId || element.id,
  skipSelector: "ms-chat-turn-options, .actions-container, mat-icon, .cdk-visually-hidden"
};

const notebook = {
  id: "notebooklm",
  label: "NotebookLM",
  hosts: ["notebooklm.google.com", "notebook.google.com"],
  messageSelector: "chat-message, .chat-message-pair > .individual-message",
  role(element) {
    if (element.parentElement?.closest(this.messageSelector) || element.closest("note-editor, [contenteditable=true]")) return null;
    if (element.querySelector(".from-user-message-inner-content, .from-user-message-card-content")) return "user";
    if (element.querySelector(".to-user-message-inner-content, .to-user-message-card-content")) return "assistant";
    return null;
  },
  content(element, visible) {
    return [...element.querySelectorAll(".from-user-message-inner-content, .to-user-message-inner-content")].find(visible)
      || [...element.querySelectorAll(".from-user-message-card-content, .to-user-message-card-content")].find(visible);
  },
  identity: element => element.dataset.messageId || element.id || element.closest(".chat-message-pair")?.id,
  skipSelector: "mat-icon, mat-card-actions, .cdk-visually-hidden, .citation-marker, .suggested-questions, .message-actions"
};

const question = '.brandable--question, [data-message-author-role="user"]';
const evidence = {
  id: "openevidence",
  label: "OpenEvidence",
  hosts: ["www.openevidence.com", "openevidence.com"],
  messageSelector: `.brandable--wrapper :is(article, ${question})`,
  messageIdentityAttributes: ["data-answer-id"],
  role(element) {
    if (element.parentElement?.closest(`article, ${question}, .brandable--references, .brandable--follow-up-questions`)) return null;
    return element.matches(question) ? "user" : "assistant";
  },
  content: element => element.querySelector(".brandable--answer") || element,
  identity: element => element.dataset.messageId || element.dataset.answerId || element.id,
  skipSelector: [
    ".brandable--references", ".brandable--follow-up-questions", ".brandable--query-bar--container",
    ".hide-on-print", ".avatar-gutter", ".MuiStepper-root", ".MuiCollapse-hidden", '[class*="ArticleReferences_"]'
  ].join(", ")
};

module.exports = [gemini, studio, notebook, evidence];
