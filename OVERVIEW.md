Ask side questions in a panel next to the chat. The side chat knows what the main chat is about, remembers its own earlier questions, and leaves the agent alone: the main chat is not interrupted and nothing is added to its history.

## Use

- `/btw <question>` starts a new side chat. Follow up in the panel.
- `/btw` alone opens the panel at your current side chat.
- The + button in the panel starts another side chat too.
- The Side chat button above the message box and the Command Center open the panel too.

Each chat can have several side chats, shown as tabs. They survive restarts until you close them. The panel follows the chat you are looking at. On phones it covers the screen.

### Models

The button under the question box shows the model and changes it, along with its thinking level. New side chats follow the main chat unless you pick something else in a new one; the pick then applies to later ones too, until you restart the app. Picking another model from the same provider keeps the conversation; picking one from another provider starts a new side chat.

### Images and files

Attach files with the paperclip, or paste them on desktop and in the browser. On phones the paperclip opens the system photo and file picker. A question can carry up to 8 files, 10 MB in total. Unsent text and attachments stay with their side chat when you switch tabs. If you pick a model from another provider, they move to the new side chat it starts. Whether a file type can be read depends on the model.

## How it works

A side chat is a hidden background agent on the same provider, model and thinking level as the main chat, unless you choose another model. It starts with the main chat's history, and each follow-up also brings what has happened in the main chat since. If a lot has happened, or part of the main chat was undone, the current history is sent again.

There is nothing to configure. It works with Claude Code, Codex and Antigravity. Paseo 0.23.0 or later is required on both the daemon and the app. The interface is in English and Simplified Chinese and follows the app language.

## Tools and permissions

Side chats are read-only:

- Claude Code gets only its file reading and search tools. MCP servers and your hooks are off, except hooks enforced by an administrator.
- Codex runs in its read-only sandbox with web search off. Your Codex MCP servers stay available: tools that need approval are refused, but tools that are marked read-only or that you approved in your Codex settings can still run.
- Antigravity runs in its default mode, and every request for permission is refused, except to read files you attached. It may end its answer early after a refusal. Commands you allowed in your Antigravity settings can still run.

Custom providers based on these three work the same way. Other providers are not supported, because the plugin cannot make them read-only.

Asking needs the `workspace.write` permission.

## Data

Questions, attachments, the main chat's history and any files the side chat reads go to the model provider of the side chat and count toward your usage or bill there. The plugin contacts no other service. Side chats are stored by Paseo and by the provider like any other agent session. Closing a side chat, or archiving the main chat, archives it.

Attachments other than images and short text files are saved in the plugin's data folder on the daemon machine, so that the model can open them. Each side chat can only be given access to its own files. They are deleted when you close the side chat or archive the main chat. Paseo keeps its own copy of images, as it does in any chat.

## Limits

- The history sent at the start, or sent again later, is capped at about 100,000 characters. Older messages are left out, and tool calls appear in shortened form.
- If the main chat moves to another provider, the next question starts a new side chat, unless you picked the model yourself.
- Side chats started with version 0.1.0 accept images and short text files only.
- If you change a side chat's provider or mode elsewhere in Paseo, its next question starts a new side chat, because the read-only settings are lost.
- Paseo does not run plugin commands while the message box has attachments. Attach files in the panel instead.
- While the plugin is running, Paseo tells a parent agent about a permission request from its subagent up to about 20 seconds later than usual.
