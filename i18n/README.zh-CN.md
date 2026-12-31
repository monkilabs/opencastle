# OpenCastle

<p align="center">
  <img src="../opencastle-logo.png" alt="OpenCastle" width="480" />
</p>

<p align="center">
  <strong>团队的 AI 学到的东西，留在团队里。</strong>
</p>

<p align="center">
  <a href="https://github.com/monkilabs/opencastle/stargazers"><img src="https://img.shields.io/github/stars/monkilabs/opencastle?style=flat" alt="GitHub stars" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/v/opencastle.svg?v=1" alt="npm version" /></a>
  <a href="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml"><img src="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/dm/opencastle.svg?v=1" alt="downloads" /></a>
</p>

<p align="center">
  <a href="https://www.opencastle.dev/">网站</a> &middot;
  <a href="../docs/quickstart.md">快速上手</a> &middot;
  <a href="https://www.opencastle.dev/docs/">文档</a> &middot;
  <a href="../ARCHITECTURE.md">架构</a> &middot;
  <a href="../CONTRIBUTING.md">参与贡献</a>
</p>

<div align="center">

[English](../README.md) · [Español](README.es.md) · [Português (Brasil)](README.pt-BR.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **简体中文**

</div>

*本文译自[英文版 README](../README.md)，如有出入，以英文版为准。文中链接的文档均为英文。*

Claude Code 记得哪个构建需要加参数、哪个预发布 API 会限流，但这些只存在于你自己的机器上。OpenCastle 把你的助手学到的东西变成仓库里的文件。你像审查代码一样在拉取请求中审查它们，团队里每个人的助手都会在开始下一个任务前读到。

支持 **Claude Code、GitHub Copilot、Cursor、Windsurf、Codex、OpenCode 和 Antigravity**，同一个团队里也可以混用。没有服务器，也不需要账号。

**整个团队都在用 GitHub Copilot？** 那么 [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) 可能就够了：它会把 Copilot 在某个仓库中学到的内容分享给所有能在该仓库使用它的人。OpenCastle 适合同时使用多种助手的团队，也适合希望先审查经验再分享给其他人、并把它保存在 Git 里的团队。

## 先看看你自己的数字

在你已经使用 AI 助手的仓库里运行下面的命令，不需要任何配置：

```bash
npx opencastle scan   # writes nothing, sends nothing, prints counts only
```

它的回答类似这样：`Claude Code holds 87 memories about this repo; 0 reached a teammate.` 它读取 Claude Code、VS Code 和 Codex 保存在你机器上的记忆，但从不显示记忆的内容。它不写入、不发送任何内容，只输出数量。Cursor 和 Copilot Memory 的记忆保存在服务器上，因此不计入。

[![在演示项目中运行 opencastle scan：Claude Code 保存了 5 条关于这个仓库的记忆，没有一条传到队友那里](../website/public/opencastle-demo.jpg)](https://www.opencastle.dev/opencastle-demo.mp4)

▶ **[观看演示](https://www.opencastle.dev/opencastle-demo.mp4)**（1:44，英文配音）：从这个数字开始，直到队友的 Cursor 也知道 Claude Code 学到的东西。

## 快速开始

你需要 Node.js 22.5 或更高版本，以及一个 Git 仓库。

```bash
npx opencastle init --dry-run   # shows every place it writes to, and writes nothing
npx opencastle init             # shows the same, asks once, and writes them
```

第一行列出它会写入的每个位置，但不写入任何内容。第二行显示同样的内容，询问一次，然后写入。每个助手都有自己的文件：Claude Code 大约 60 个，三个助手大约 170 个。请像对待 lockfile 一样提交它们：

| 以 Claude Code 为例 | 内容 |
| --- | --- |
| `.opencastle/` | 所有内容的来源，供你编辑：项目信息、经验和设置 |
| `CLAUDE.md` | 在你自己的文字下方加入一个带标记的区块，你的文字保持不变 |
| `.claude/` | 智能体、技能和命令。只有任务需要时，助手才会加载其中一个 |
| `.claude/settings.json` | 一个钩子。会话结束时，它运行 `opencastle promote memory`，由后者写出经验 |
| `.mcp.json` | 你所用工具的 MCP 服务器 |

然后在 Claude Code 或 Copilot Chat 中输入一次 `/oc:bootstrap-customizations`。智能体会补上代码本身说明不了的内容。如果是全新的空项目，可以以后再做。

**改主意了？** `npx opencastle uninstall` 会把它移除。你自己的文字、规则、技能和智能体都会保留，你在 `.opencastle/` 中写的内容会保存在 `.opencastle.removed/` 里。

**想让助手来完成？** 把下面这句话粘贴给它。它会先给你看预览，等你同意后再继续：

> Set up OpenCastle in this repository by following https://www.opencastle.dev/llms.txt

[上手教程](../docs/quickstart.md)需要十分钟，最后你会用 OpenCastle 完成第一次改动。

## 一条经验的旅程

1. **智能体学到了东西，** 并像平时一样保存下来。
2. **它变成一个文件。** 会话结束时，Claude Code 或 VS Code 中的钩子会把一条经验写入 `.opencastle/lessons/`。被助手标记为与你个人有关的记忆会留在你的机器上。其余内容请在提交前读一遍，就像审查任何改动一样。
3. **团队来审查，** 与相关工作放在同一个拉取请求里。
4. **每个人的智能体都知道了。** Claude Code、Copilot、Cursor 和 Windsurf 会在每个任务开始前加载团队的经验。

## 命令

| 命令 | 作用 |
| --- | --- |
| `npx opencastle scan` | 统计你的助手记住了多少关于这个仓库的内容，以及其中有多少已经传到队友那里 |
| `npx opencastle` | 告诉你当前的状态，以及接下来该运行什么 |
| `npx opencastle sync` | 在你修改 `.opencastle/` 之后，重新写出所有助手的文件 |
| `npx opencastle sync --check` | 当某个文件与来源不一致时失败。`npx opencastle ci` 可在 GitHub 上配置它 |
| `npx opencastle add stripe` | 添加一个集成：包括它的技能和 MCP 服务器。`add --list` 列出全部 33 个 |
| `npx opencastle remove stripe` | 移除该集成 |
| `npx opencastle doctor` | 查找配置问题，并检查你的 MCP 服务器会运行什么 |

[全部命令和选项](https://www.opencastle.dev/docs/cli/)。

## 你的助手会得到什么

- **来自代码的项目信息：** 技术栈及版本、命令、路由和模型。
- **13 个智能体，** 各有分工，例如开发、审查或安全；以及 **18 项技能**，例如测试或无障碍。你会得到适合你项目的部分，也可以去掉其中任何一个。
- **33 个集成，** 例如 Supabase、Stripe 或 Linear。`init` 会选出你的项目用到的那些。
- **所有助手共用一个来源。** 每个助手得到自己的格式，因此团队可以混用，也可以更换。

助手在每个任务前大约读取其中的 3,000 个 token：指令，以及其余内容的索引。`npx opencastle explain` 会显示在你的项目里具体是什么。

## 用于多个仓库

组织可以把自己的标准放在一个 npm 包里，由每个仓库扩展：指令、技能、智能体，以及规定哪些 MCP 服务器可以运行的策略。仓库可以比它更严格，但绝不能更宽松。参见[面向团队的 OpenCastle](https://www.opencastle.dev/docs/teams/)。

## 更多

- [概念](https://www.opencastle.dev/docs/concepts/)和[故障排除](https://www.opencastle.dev/docs/troubleshooting/)
- [参与贡献](../CONTRIBUTING.md)和[架构](../ARCHITECTURE.md)
- 私下[报告安全漏洞](../SECURITY.md)

采用 MIT 许可，参见 [LICENSE](../LICENSE)。
