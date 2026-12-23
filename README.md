# DevDock — 开发者一体化本地工作台

<p align="left">
  <a href="https://github.com/wdjyc93/devDock/releases/latest">
    <img src="https://img.shields.io/github/v/release/wdjyc93/devDock?style=flat-square&color=2563eb" alt="Latest Release" />
  </a>
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Web-0d7a56?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Backend-Go-00ADD8?style=flat-square" alt="Go" />
  <img src="https://img.shields.io/badge/Frontend-React%20%2B%20TypeScript-3178C6?style=flat-square" alt="React + TypeScript" />
  <img src="https://img.shields.io/badge/Architecture-Local--First-f59e0b?style=flat-square" alt="Local-First" />
</p>

**DevDock** 是一款轻量、本地优先（Local-First）的开发者一体化桌面工作台（Go 单二进制 + 原生 WKWebView / WebView2 桌面壳 + React / TypeScript）。

它按 **「项目 + 环境」** 将日常高频使用的 **MySQL、Redis、Elasticsearch、SSH 终端与跳板机隧道（含 JumpServer）、HTTP/API 调试、Markdown 文本编辑器、12 合一离线小工具** 以及 **本机 AI CLI 助手** 收纳在同一工作台中——不必在十几个窗口间来回切换，同时内置 **生产环境红色安全线与只读护栏**，避免误操作线上数据。

> 📦 **开箱即用**：前往 [GitHub Releases](https://github.com/wdjyc93/devDock/releases/latest) 下载 `DevDock-macOS-arm64.dmg`（macOS）或 `setup-devdock-amd64.exe`（Windows），支持应用内一键自动更新。

---

## 核心亮点

- **环境隔离与生产只读护栏**
  - 按项目与环境（`local` / `dev` / `test` / `staging` / `prod`）管理所有连接与变量；切换至生产环境时顶部自动亮起环境安全警戒线与提示。
  - 一键开启 **只读保护锁**：自动拦截写 SQL、危险 Redis 命令、ES 写请求、SFTP 写入/删除及非幂等 HTTP 请求，高危操作二次确认。
  - 所有连接密码与 SSH 私钥均通过本地 `AES-256-GCM` 密钥库加密保存在 `~/.devdock/`；Web 服务仅监听 `127.0.0.1` 并采用一次性会话 Token 握手。

- **MySQL 数据库工作区**
  - 左侧对象树清晰区分库、数据表、视图、函数与保存查询；点表直接进入纯数据预览，不占用查询页签。
  - 集成 Monaco SQL 编辑器（表/别名/字段感知自动补全、`Cmd/Ctrl + Enter` 执行、`EXPLAIN` 计划分析）。
  - 类 DataGrip 两行堆叠结果表头（主键钥匙标记 + 类型显示）、点击字段名一键复制、整行/多行选中 `Cmd/Ctrl + C` 复制、右键生成 `INSERT` / `UPDATE` SQL，以及 CSV / JSON / TSV 导出。

- **Redis & Elasticsearch 工作区**
  - **Redis**：支持单机与 Sentinel 哨兵模式；底层强制 `SCAN` 遍历（禁用 `KEYS *`）、按 `:` 分隔符折叠 Key 树、String/Hash/List/Set/ZSet 可视化编辑、TTL 管理与安全嵌入式 CLI。
  - **Elasticsearch / OpenSearch**：集群健康与索引 Mapping 浏览、Kibana DevTools 风格请求编辑器与结果检查。

- **SSH 跳板机隧道池、SFTP 与 JumpServer 集成**
  - 支持密码/私钥与多跳 `ProxyJump` 隧道；通过 Go 内存 `DialContext` 复用连接，MySQL / Redis / ES 均可直连内网，无需占用本地端口。
  - 支持 **JumpServer** 资产发现与临时令牌接入，内置 `xterm.js` 终端与 SFTP 文件浏览。

- **内置 AI 技术助手（`Cmd/Ctrl + J`）**
  - 零额外配置复用本机已登录的 AI CLI：**Antigravity CLI (`agy`)**、**Claude Code (`claude`)**、**Codex CLI (`codex`)**、**Gemini CLI (`gemini`)** 或完全离线的 **Ollama** 本地模型。
  - **跨库 Schema 记忆与代理只读直查**：可为 MySQL / ES 连接建立持久结构记忆，AI 在回答过程中按需通过后端安全代理自动执行只读探查，再给出准确 SQL/DSL。
  - **编辑器联动**：支持按文档隔离对话、一键「📌 锁定上下文」防切换串台、粘贴图片/截图排障，以及 AI 直接写入或改写工作区文档（带一键撤销）。

- **HTTP 调试、文本编辑器与 12 合一离线小工具**
  - **HTTP / API 调试**：支持环境变量替换、请求历史与响应查看。
  - **文本编辑器**：多文档标签页、草稿持久化、Markdown 分屏与 Mermaid 流程图预览。
  - **12 合一离线工具箱**：JSON 格式化与 TS/Go Struct 生成、JWT 解析、时间戳转换、文本 Diff 对比、Base64/URL/Unicode 编解码、SHA-256/512 哈希、UUID/随机密钥生成、Cron 解析、正则测试、SQL 美化、URL 参数拆解、进制与存储单位换算。
  - **效率壳体**：`Cmd/Ctrl + K` 全局命令面板、左右分屏对比工作区、多套亮色/暗色主题与动态字号缩放。

---

## 安装与使用

### 方式一：直接下载桌面端（推荐）

前往 [Releases 页面](https://github.com/wdjyc93/devDock/releases/latest) 下载对应安装包：

- **macOS (Apple Silicon)**：`DevDock-macOS-arm64.dmg`（原生 WKWebView 桌面容器）
- **Windows (x64)**：`setup-devdock-amd64.exe`（NSIS 安装器，基于 WebView2）

### 方式二：从源码编译或命令行运行

环境要求：Go（见 `go.mod`，当前为 `1.27.4`）、Node.js `22+`、`pnpm`

```bash
# 1. 构建前端并编译单二进制（产物位于 bin/devdock）
make build

# 2. 启动单二进制（仅桌面模式或 --headless 无头浏览器模式）
./bin/devdock --port 19820
./bin/devdock --headless --port 19820
```

打包各平台桌面安装包：

```bash
# macOS .app 与 .dmg（需在 macOS 下执行）
make mac-app

# Windows amd64 GUI 可执行文件
make build-win
```

### 本地热更新开发

```bash
# 终端 1：启动 Go API（--dev 模式跳过 Token 校验供 Vite 代理）
make dev-backend

# 终端 2：启动 React + Vite（http://localhost:5173）
make dev-frontend
```

---

## 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 桌面宿主 | macOS 原生 Swift / WKWebView、Windows WebView2 |
| 后端引擎 | Go（内置静态资源嵌入、`AES-256-GCM` 本地密钥库、SQLite 元数据存储、内存 SSH 隧道池） |
| 前端界面 | React 19、TypeScript、Tailwind CSS v4、Zustand、TanStack Query、Monaco Editor、xterm.js |

更多版本更新详情请参阅 [CHANGELOG.md](./CHANGELOG.md)。
