# BTW side chat for Paseo

English | [简体中文](README.zh-CN.md)

A [Paseo](https://paseo.sh) plugin for side questions. Type `/btw <question>` in an agent's message box and a side chat opens next to the main chat. Follow up as often as you like, or start another one with `/btw-new`. The agent keeps working and nothing is added to its history.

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

## License

[MIT](LICENSE)
