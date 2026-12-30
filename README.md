# BTW side chat for Paseo

English | [简体中文](README.zh-CN.md)

A [Paseo](https://paseo.sh) plugin for side questions. Type `/btw <question>` in an agent's message box and a side chat opens next to the main chat. Follow up there as often as you like. Each `/btw <question>` starts a new side chat. Attach images and files, or ask a different model. The agent keeps working and nothing is added to its history.

![A side chat in the panel next to the main chat](assets/desktop-en.png)

## Install

```bash
paseo plugin add git:CheckCodeAgain/paseo-btw-side-chat
```

Requires Paseo 0.23.0 or later. Each app asks once whether to allow the plugin.

See [OVERVIEW.md](OVERVIEW.md) for how it works, what it sends to your model provider, and its limits.

## Develop

```bash
npm install
npm run typecheck
paseo plugin install /absolute/path/to/paseo-btw-side-chat
paseo plugin reload btw-side-chat
```

Tests:

```bash
npm test                  # unit tests
npm run test:e2e          # real Claude, Codex and Antigravity through a running daemon
npm run test:android      # the real app on a connected Android phone or emulator
```

The last two need the plugin installed and use a little of your model quota. Add provider names to run fewer, such as `npm run test:e2e -- codex`. The options are described at the top of [scripts/e2e.mjs](scripts/e2e.mjs) and [scripts/android.mjs](scripts/android.mjs).

## License

[MIT](LICENSE)
