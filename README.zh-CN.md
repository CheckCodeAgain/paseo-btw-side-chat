# Paseo BTW 旁问

[English](README.md) | 简体中文

一个用于旁问的 [Paseo](https://paseo.sh) 插件。在 agent 的输入框里输入 `/btw <问题>`，主聊天旁边会打开旁问面板。可以在面板里连续追问，每次输入 `/btw <问题>` 都会新开一个旁问；支持添加图片和文件，也能换别的模型来回答。agent 继续工作，会话历史里不会增加任何内容。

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

测试：

```bash
npm test                  # 单元测试
npm run test:e2e          # 通过运行中的守护进程，用真实的 Claude、Codex、Antigravity 测试
npm run test:android      # 在已连接的安卓手机或模拟器上操作真实 App
```

后两个需要先安装插件，会消耗少量模型额度。可以只测指定的 provider，例如 `npm run test:e2e -- codex`。其他选项见 [scripts/e2e.mjs](scripts/e2e.mjs) 和 [scripts/android.mjs](scripts/android.mjs) 开头的说明。

## 许可证

[MIT](LICENSE)
