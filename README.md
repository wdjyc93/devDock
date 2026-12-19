# DevDock — 开发者一体化工作台

轻量、本地优先的多数据源与开发工具工作台（Go 单二进制 + React + TypeScript + Tailwind CSS），按「项目 + 环境」统一收纳关系型数据库、Redis、跳板机隧道与高频离线开发小工具。

## 已交付能力（Phase 1）

- **微内核工作台壳体**：顶部项目/环境切换、生产环境红色警示与一键**只读保护锁**、左侧可折叠资源树、多标签与**真·左右分屏**、`Cmd/Ctrl + K` 全局命令面板、暗色/浅色主题。
- **本地安全与凭证库**：默认仅监听 `127.0.0.1` + 一次性会话 Token 握手 Cookie + Origin 白名单；密码与 SSH 私钥使用本地 `AES-256-GCM` 加密存入 `~/.devdock/devdock.db`。
- **SSH 跳板机隧道池**：配置一次跳板机（支持密码、私钥与多跳 ProxyJump），MySQL / Redis 全部通过 Go 内存 `DialContext` 复用，不占用本地端口。
- **MySQL 数据库工作区**：集成 Monaco SQL 编辑器（`Cmd+Enter` 执行、表/别名/字段感知智能自动补全）、`EXPLAIN`、表结构/DDL、CSV/JSON 导出、单元格一键分屏发送到 JSON/时间小工具、生产只读拦截与高危 SQL 二次确认。
- **Redis 缓存工作区**：底层强制 `SCAN`（禁 `KEYS *`）、按 `:` 分隔符折叠 Key 树、String/Hash/List/Set/ZSet 浏览与编辑、TTL 管理、实例内存/OPS/命中率概览、嵌入式安全 CLI。
- **12 合一离线开发小工具箱**：JSON 格式化与 TS/Go Struct 生成、JWT 解码、时间戳转换、文本 Diff、Base64/URL/Unicode、SHA-256/512 哈希、UUID/密钥生成、Cron 解析、正则测试、SQL 美化、URL 参数拆解、进制与容量换算。

## 快速运行

```bash
# 1. 编译前端并打包为单二进制（约 27MB）
make build

# 2. 启动单二进制（日志会输出带一次性安全 Token 的本地访问链接）
./bin/devdock --port 19820
```

### 本地热更新开发模式

```bash
# 终端 1：启动 Go API（--dev 模式跳过 Token 校验供 Vite 代理）
make dev-backend

# 终端 2：启动 React + Vite（http://localhost:5173）
make dev-frontend
```
