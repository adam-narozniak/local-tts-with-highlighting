// The matching tests/fixtures/sites/<id>.html is a sanitized page, with
// expected speech in DOM order. Newlines separate blocks of the same item.
module.exports = [
  {
    id: "claude", label: "Claude", url: "https://claude.ai/chat/example", chat: true,
    messages: [
      "When should I plant spring bulbs?",
      "Plant the bulbs in autumn, before the ground freezes.\nChoose a spot with good drainage."
    ]
  },
  {
    id: "deepseek", label: "DeepSeek", url: "https://chat.deepseek.com/a/chat/s/example", chat: true,
    messages: [
      "How does a compass work?",
      "A compass needle is a small magnet.\nIt turns to line up with Earth's magnetic field."
    ]
  },
  {
    id: "gemini", label: "Gemini", url: "https://gemini.google.com/share/demo", chat: true,
    messages: [
      "Why does the sky turn orange at sunset?",
      "At sunset, light travels through more of the atmosphere.\nMore blue light scatters away, leaving red and orange."
    ]
  },
  {
    id: "ai-studio", label: "Google AI Studio", url: "https://aistudio.google.com/prompts/demo", chat: true,
    messages: [
      "How do I keep basil fresh?",
      "Trim the stems and place them in a glass of water.\nKeep the leaves above the waterline."
    ]
  },
  {
    id: "grok", label: "Grok", url: "https://grok.com/share/example", chat: true,
    messages: [
      "Why do fireflies glow?",
      "Fireflies produce light through a chemical reaction.\nThey use flashes to find a mate."
    ]
  },
  {
    id: "grok-x", label: "Grok on X", url: "https://x.com/i/grok?conversation=example", chat: true,
    messages: [
      "What makes a rainbow?",
      "Sunlight bends as it enters a raindrop.\nThe light separates into colors."
    ]
  },
  {
    id: "notebooklm", label: "NotebookLM", url: "https://notebook.google.com/notebook/demo", chat: true,
    messages: [
      "What did the field team observe?",
      "The team recorded twelve nesting pairs near the river."
    ]
  },
  {
    id: "openevidence", label: "OpenEvidence", url: "https://www.openevidence.com/ask/demo", chat: true,
    messages: [
      "What is a systematic review?",
      "A systematic review uses a defined method to find and evaluate studies."
    ]
  },
  {
    id: "perplexity", label: "Perplexity", url: "https://www.perplexity.ai/session/example", chat: true,
    anonymous: true,
    messages: [
      "What is a tide pool?",
      "A tide pool is a pocket of seawater left behind at low tide.\nSmall crabs and snails often live there."
    ]
  },
  {
    id: "facebook", label: "Facebook", url: "https://www.facebook.com/garden/", chat: false,
    item: "post",
    messages: [
      "Our first sunflowers are in bloom. Bring a sketchbook on Saturday!",
      "The seed exchange has moved to the front desk."
    ]
  },
  {
    id: "linkedin", label: "LinkedIn", url: "https://www.linkedin.com/feed/", chat: false,
    item: "post",
    messages: [
      "We opened our design library to the community.",
      "The summer fellowship is accepting applications.",
      "Our new field station runs on solar power."
    ]
  },
  {
    id: "reddit", label: "Reddit", url: "https://www.reddit.com/r/space/", chat: false,
    item: "post",
    messages: [
      "A clear night for stargazing\nThe meteor shower peaks after midnight.",
      "Packing a telescope for the trail.\nChoose a short tripod and a padded case."
    ]
  },
  {
    id: "x", label: "X", url: "https://x.com/home", chat: false,
    item: "post",
    messages: [
      "The moon rises above the eastern hills at nine.",
      "Meet us by the fountain for the evening walk.",
      "The ridge trail is open again.",
      "The park opens tomorrow.",
      "The south gate is open.",
      "Thanks to @trails for the update.",
      "New maps are available.",
      "This is what I reposted",
      "Finding the planets.\nWhere should you look?\n\nStart at dusk.\nFirst steps\n\nCheck the star chart.\nLook west for Venus."
    ]
  },
  {
    id: "outlook", label: "Outlook", url: "https://outlook.live.com/mail/0/inbox/id/ABC", chat: false,
    item: "email",
    messages: [
      "Meet at the visitor center at ten.\nPlease bring a water bottle.",
      "I can bring a spare map."
    ]
  },
  {
    id: "youtube", label: "YouTube", url: "https://www.youtube.com/watch?v=jNQXAC9IVRw", chat: false,
    item: "comment",
    messages: [
      "The robin at the end made my day.",
      "We saw a pair nesting by the bridge."
    ]
  }
];
