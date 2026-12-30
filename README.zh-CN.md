# Paseo BTW 旁问

[English](README.md) | 简体中文

一个用于旁问的 [Paseo](https://paseo.sh) 插件。在 agent 的输入框里输入 `/btw <问题>`，主聊天旁边会打开旁问面板。可以连续追问，也可以用 `/btw-new` 再开一个。agent 继续工作，会话历史里不会增加任何内容。

![主聊天旁边的旁问面板](assets/desktop-zh-CN.png)

## 安装

```bash
paseo plugin add git:CheckCodeAgain/paseo-btw-side-chat
```

需要 Paseo 0.23.0 或更高版本。每个客户端首次加载时会询问一次是否允许运行插件。

工作方式、会发送给模型提供方的内容以及限制，见 [OVERVIEW.zh-CN.md](OVERVIEW.zh-CN.md)。

## 开发

```bash
npm install
npm run typecheck
paseo plugin install /absolute/path/to/paseo-btw-side-chat
paseo plugin reload btw-side-chat
```

## 许可证

[MIT](LICENSE)
