import { defineTranslations } from "@getpaseo/plugin/client";

export const messages = defineTranslations({
  resources: {
    en: {
      title: "Side chat",
      command: {
        ask: "Ask in the side chat without interrupting the agent",
        askHint: "[question]",
        new: "Start a new side chat",
        newHint: "[question]",
        open: "Open side chat",
      },
      pill: { answering: "Answering…" },
      source: "About: {{title}}",
      untitled: "Untitled chat",
      new: "New side chat",
      draft: "New",
      close: "Close side chat",
      loadFailed: "Could not load side chats.",
      retry: "Try again",
      noAgent: "Open a chat to ask about it here.",
      empty: {
        heading: "Ask on the side",
        body: "It knows this chat and can read the files here. It runs read-only, and the main chat never sees it.",
      },
      suggestion: {
        progress: "Where are we now?",
        decisions: "Sum up the decisions so far",
        explain: "Explain the last reply simply",
      },
      placeholder: "Ask on the side…",
      send: "Send",
      stop: "Stop",
    },
    "zh-CN": {
      title: "旁问",
      command: {
        ask: "在侧边旁问，不打断当前任务",
        askHint: "[问题]",
        new: "新开一个旁问会话",
        newHint: "[问题]",
        open: "打开旁问",
      },
      pill: { answering: "回答中…" },
      source: "关于：{{title}}",
      untitled: "未命名会话",
      new: "新开旁问",
      draft: "新旁问",
      close: "关闭旁问会话",
      loadFailed: "旁问会话加载失败。",
      retry: "重试",
      noAgent: "打开一个会话后，可以在这里提问。",
      empty: {
        heading: "顺便问一句",
        body: "它了解当前会话，也能查看这里的文件。它以只读方式运行，主会话看不到这里的对话。",
      },
      suggestion: {
        progress: "现在进展到哪了？",
        decisions: "总结一下目前的决定",
        explain: "通俗解释一下最后的回答",
      },
      placeholder: "顺便问一句…",
      send: "发送",
      stop: "停止",
    },
  },
});
