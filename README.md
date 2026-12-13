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

## Android 侧载包

在 GitHub Actions 中手动运行 **Android APK**，或推送一个 tag。工作流构建与网页版相同的 `apps/ui/dist`，同步至原生工程，再用 Gradle 打包。签名包在运行页的 `coco-release` artifact 中，tag 构建还会将 `coco-release.apk` 附加到对应的 GitHub Release。未设置签名 Secrets 时会生成 `coco-debug` artifact。调试签名与正式签名不同，切换时需要卸载重装。

在本机生成并备份 `coco-release.jks`，妥善保存密码。后续覆盖安装需要同一签名。在仓库的 **Settings → Secrets and variables → Actions** 添加以下 Secrets。

| Secret | 内容 |
| --- | --- |
| `KEYSTORE_BASE64` | keystore 文件的完整 Base64 编码 |
| `KEYSTORE_PASSWORD` | keystore 密码 |
| `KEY_ALIAS` | 签名密钥别名 |
| `KEY_PASSWORD` | 该密钥的密码 |

本地使用 Node 24、JDK 21 和 Android SDK 36，在仓库根目录执行以下命令。Windows 用 `gradlew.bat`。

```bash
pnpm install --frozen-lockfile
pnpm build:shared
pnpm build:ui
pnpm --filter @my-agent/ui exec cap sync android
cd apps/ui/android
./gradlew :app:assembleDebug
```

APK 位于 `app/build/outputs/apk/debug/`。本地正式签名时，将 `KEYSTORE_PATH` 设为仓库外 keystore 的绝对路径，并设置 `KEYSTORE_PASSWORD`、`KEY_ALIAS`、`KEY_PASSWORD`，再运行 `./gradlew :app:assembleRelease`。

APK 首次使用 `https://coco.zephyr110.com`，构建前可设置 `VITE_DEFAULT_BASE_URL`（CI 使用同名 Actions variable）。登录页的自定义节点优先。部署时将 `https://localhost` 加入 Brain 的 `CORS_ALLOWED_ORIGINS` 并重启服务。安装后用账号密码或 Master Token 登录，检查聊天、后台任务、状态栏与物理返回键。推送沿用 ntfy。

### Android 应用内更新

首个支持应用内更新的包为 `versionCode 2` / `versionName "1.1.0"`（旧包为 `1` / `1.0`）。旧包需先手动覆盖安装一次。此后每次发版都要递增 `apps/ui/android/app/build.gradle` 中的两个值并沿用原签名；客户端仅按 `versionCode` 判断新旧。当前版本复用已安装的 Capacitor App 插件 `getInfo()`，无需在前端另存版本号。静态清单由 Android 原生 HTTP 读取，不依赖 WebView 的跨域权限或自定义登录节点。

部署侧参考 [`deploy/version.example.json`](deploy/version.example.json)：先发布签名 APK，再更新 `https://coco.zephyr110.com/downloads/version.json`。两者版本必须一致；APK 使用同站 `/downloads/` 下的 HTTPS 直链，不走重定向。建议补充 `sha256` 字段，值为最终签名 APK 的 64 位十六进制 SHA-256。示例不打入网页产物。

**待真机验收**（无头浏览器不能验证系统授权和安装器）：

1. 安装支持更新的基线包。在测试发布渠道提供同包名、同签名、更高版本的 APK 和匹配的清单。冷启动约 4 秒后确认版本与说明，点「稍后再说」，切换页面确认不再自动弹窗。
2. 在「后台 → 设置 → 安全与设备」核对当前版本，点「检查更新 → 立即更新」。确认显示下载中；断网重试及错误 `sha256` 均不得启动安装器。
3. Android 8+ 首次安装时在系统设置允许 Coco「安装未知应用」，返回后应自动进入系统安装器。也测试拒绝后点「重试」，不重复下载已校验的包。
4. 确认安装后重启，核对新版本与原登录状态，同版本不再提示。另检查竖屏登录背景连续循环、快捷入口与电脑动画、键盘时序、状态栏封顶和抽屉拖拽回弹。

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
