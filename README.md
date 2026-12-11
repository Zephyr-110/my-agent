# My Agent — Self-Hosted Personal AI Agent

> 自托管、Muse 风格的 Always-on 个人 AI 智能体，面向 **2C4G Linux VPS**，集「全权服务器管家 + 个人异步助手 + X / 抖音电子宠物」于一体，采用 **TypeScript + Rust** 双语言轻量架构，零 Redis / MQ / JVM 重型中间件。

详细设计与协议文档见 [`docs/personal-agent-docs/README.md`](docs/personal-agent-docs/README.md)。

## 仓库结构

```text
my-agent/
├── packages/shared/       # 全局 Zod Schema、协议类型与跨语言 canonicalJson
├── ops-hand/              # [Rust] UDS/NDJSON 全权 Shell + L3 安全安检门 + Watchdog 自愈
├── apps/brain/            # [TS] Hono + SQLite(WAL+FTS5) + AI SDK v7 + 四层记忆 + Passkey
├── apps/ui/               # [TS] React 19 + Vite 8 + Tailwind v4 + Capacitor (Web/Android)
├── deploy/                # Caddyfile、systemd 单元、配置模板、rsync 部署与异地冷备脚本
├── docs/                  # 需求、架构、UDS 协议、REST/WS API 与 SQLite Schema 文档
└── .github/workflows/     # CI 测试 + Linux x86_64-musl 静态产物交叉编译
```

## 核心特性

- **冷血内核与宠物皮肤物理分离**：宠物模式物理剔除 `ops-hand` 工具注册表，且 Markdown Vault 硬性禁止读取 `ops/` 与 `projects/` 目录。
- **全权 Shell + L3 高危安检门**：Rust `ops-hand` 拦截防失联/防自毁/防越权命令，挂起任务并推送审批卡片；批准后签发 60 秒一次性 HMAC-SHA256 令牌（绑定规范化参数 SHA-256 与 LRU `nonce` 防重放）后从断点恢复。
- **四层记忆体系**：L1 常驻注入（`INDEX.md` 200 行硬上限）+ L2 工作记忆与 Pre-Compaction Flush + L3 文件名索引库 + L4 夜间 Dreaming 与 7 天媒体清理，支持 SQLite FTS5 跨会话按需检索。
- **多厂商模型路由**：通过 Vercel AI SDK v7 统一接入 Anthropic、Google、OpenAI 及 OpenAI-Compatible，支持 `main_ops` / `fast_worker` / `memory_dream` / `pet_social` 四角色主备 Fallback 路由，API Key 仅落盘 `brain.env` 不明文入库。
- **双端控台与强安全**：React + Capacitor 响应式双端界面，支持 Master Token + 原生 WebAuthn Passkey 双轨认证、ntfy 锁屏推送与 `/approvals/:id` Deep Link 直达。

## 本地开发与验证

### 环境要求
- Node.js >= 22 + pnpm 12 (`pnpm install`)
- Rust >= 1.85 (`cargo`)
- Python >= 3.9 与 Office 虚拟环境（用于 DOCX、XLSX、PDF 和 ZIP 入站验收测试及聊天预览）

在 Office 虚拟环境中运行 `python -m pip install -r apps/brain/requirements-office.txt`。将 `OFFICE_PYTHON` 指向该环境的 Python，或激活该环境后运行测试。聊天预览读取当前消息的附件。ZIP 预览列出成员并读取少量文本内容，始终直接从归档读取。

### 常用命令

```bash
# 安装依赖
pnpm install

# 构建全部 TS 包 (shared + brain + ui)
pnpm build

# 运行 TS 与 Rust 全部单元测试
pnpm test
cargo test --manifest-path ops-hand/Cargo.toml

# 前端 Lint
pnpm --filter @my-agent/ui lint
```

### 本地联调启动（3 个终端）

```bash
# 1. 启动 Rust ops-hand（Windows 自动监听 127.0.0.1:18791，Linux 监听 /run/my-agent/hand.sock）
cargo run --manifest-path ops-hand/Cargo.toml

# 2. 启动 TS 主脑（默认端口 8787，开发默认口令 dev-master-token）
pnpm dev:brain

# 3. 启动前端控制台（默认 http://localhost:5173，已代理 /api 与 /ws）
pnpm dev:ui
```

## 2C4G Linux VPS 零编译部署

禁止在 VPS 本地执行 `cargo build` 或 `vite build`：

1. 使用 GitHub Actions [`.github/workflows/ci-release.yml`](.github/workflows/ci-release.yml) 产出 `ops-hand` 静态 Linux musl 二进制及 `brain`/`ui` 预构建产物，或在本地交叉编译后执行 [`deploy/scripts/deploy-sync.sh`](deploy/scripts/deploy-sync.sh)。
2. 参考 [`deploy/hand.toml.example`](deploy/hand.toml.example)、[`deploy/brain.env.example`](deploy/brain.env.example)、[`deploy/Caddyfile`](deploy/Caddyfile) 与 [`deploy/systemd/`](deploy/systemd/) 配置服务。
3. 通过 [`deploy/scripts/backup-cold.sh`](deploy/scripts/backup-cold.sh) 定时推送 `memories/` 至私有 Git 仓库并加密冷备 `agent.db`。

手动部署 CI 产物时，从解压后的 `my-agent-ts-bundle.zip` 根目录执行以下命令，再重启 `agent-brain`。脚本将包内的 `packages/shared/package.json` 和 `packages/shared/dist/` 安装为 Brain 的本地运行时包，替换指向 `my-agent-src` 的旧软链接。Brain 的其他生产依赖沿用现有安装。

```bash
bash deploy/scripts/install-brain-shared.sh packages/shared /opt/my-agent/brain
cd /opt/my-agent/brain
node --input-type=module -e 'await import("@my-agent/shared"); console.log(import.meta.resolve("@my-agent/shared"))'
```

解析路径应为 `/opt/my-agent/brain/node_modules/@my-agent/shared/dist/index.js`。
