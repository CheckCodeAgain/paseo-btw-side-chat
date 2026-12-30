Ask side questions in a panel next to the chat. The side chat knows what the main chat is about, remembers its own earlier questions, and leaves the agent alone: the main chat is not interrupted and nothing is added to its history.

## Use

- `/btw <question>` continues the current side chat, or starts the first one. `/btw` alone opens the panel.
- `/btw-new <question>` starts another side chat. The + button in the panel does the same.
- The Side chat button above the message box and the Command Center open the panel too.

Each chat can have several side chats, shown as tabs. They survive restarts until you close them. The panel follows the chat you are looking at. On phones it covers the screen.

## How it works

A side chat is a hidden background agent on the same provider, model and thinking level as the main chat. It starts with the main chat's history, and each follow-up also brings what has happened in the main chat since. If a lot has happened, or part of the main chat was undone, the current history is sent again.

There is nothing to configure. It works with Claude Code, Codex and Antigravity. Paseo 0.23.0 or later is required on both the daemon and the app. The interface is in English and Simplified Chinese and follows the app language.

## Tools and permissions

Side chats are read-only:

- Claude Code gets only its file reading and search tools. MCP servers and your hooks are off, except hooks enforced by an administrator.
- Codex runs in its read-only sandbox with web search off. Your Codex MCP servers stay available: tools that need approval are refused, but tools that are marked read-only or that you approved in your Codex settings can still run.
- Antigravity runs in its default mode, and every request for permission is refused. Commands you allowed in your Antigravity settings can still run.

Custom providers based on these three work the same way. Other providers are not supported, because the plugin cannot make them read-only.

Asking needs the `workspace.write` permission.

## Data

Questions, the main chat's history and any files the side chat reads go to the model provider of that chat and count toward your usage or bill there. The plugin contacts no other service. Side chats are stored by Paseo and by the provider like any other agent session. Closing a side chat, or archiving the main chat, archives it.

## Limits

- The history sent at the start, or sent again later, is capped at about 100,000 characters. Older messages are left out, and tool calls appear in shortened form.
- A side chat keeps the model it started with. If the main chat moves to another provider, the next question starts a new side chat.
- Paseo does not run plugin commands while the message box has attachments.
