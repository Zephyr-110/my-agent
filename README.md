# My Agent — Self-Hosted Personal AI Agent

> Coco 是面向 **2C4G Linux VPS** 的常驻、自托管 AI 助手。酷酷（Kuku）负责受控运维与后台任务，抠抠（Koukou）负责陪伴聊天，主人可审阅 X / 抖音社媒草稿。后端采用 **TypeScript + Rust**，数据保存在 SQLite 和 Markdown Vault 中。

当前实现见 [架构地图](ARCHITECTURE.md)，历史设计与协议文档见 [personal-agent-docs](docs/personal-agent-docs/README.md)。

## 仓库结构

```text
my-agent/
├── packages/shared/       # 全局 Zod Schema、协议类型与跨语言 canonicalJson
├── ops-hand/              # [Rust] UDS/NDJSON、受控 Shell、L3 审批与 Watchdog
├── apps/brain/            # [TS] Hono + SQLite(WAL+FTS5) + AI SDK v7 + 四层记忆 + Passkey
├── apps/ui/               # [TS] React 19 + Vite 8 + Tailwind v4 + Capacitor (Web/Android)
├── deploy/                # Caddyfile、systemd 单元、配置模板、rsync 部署与异地冷备脚本
├── docs/                  # 需求、架构、UDS 协议、REST/WS API 与 SQLite Schema 文档
└── .github/workflows/     # CI 测试 + Linux x86_64-musl 静态产物交叉编译
```

## 核心特性

- **人格和租户隔离。** 主人抠抠仅可读取 Vault 公开层，运维工具由酷酷使用。普通账号只使用宠物功能，可在各自独立 Vault 中搜索、读取和写入记忆。
- **受控运维。** 生产环境的 Shell 子进程按 `shell_user` 降权。Rust `ops-hand` 将命中高危规则的操作交由主人审批，批准后 Brain 签发默认 60 秒有效的单次令牌并恢复任务。酷酷还可用 `list_dir` 查看允许列表内目录的直接子项。
- **四层记忆。** 酷酷读取身份、`MEMORY.md`、近期日记和有界的 Dreaming 摘要。工作记忆支持会话压缩，Vault 独立维护最多 200 行的 `INDEX.md` 文件索引。夜间 Dreaming 会整理记忆并清理超过 7 天的临时媒体，SQLite FTS5 支持跨会话检索。
- **多厂商模型路由。** Vercel AI SDK v7 接入 Anthropic、Google、OpenAI 及 OpenAI-Compatible，支持 `main_ops`、`fast_worker`、`memory_dream` 和 `pet_social` 四角色的主备路由。服务商 API Key 写入 `brain.env`，SQLite 保存凭据引用。
- **心跳和定时任务。** 资源超限与清单未完成事项在主人主会话显示去重后的系统消息，不新建会话。定时目标不可用时回退到同人格默认会话，默认会话也不可用则记录失败。「每次执行新建会话」可显式选择。界面的「停用」会保留记录，聊天工具 `delete_scheduled_task` 可按 ID 永久删除，宠物模式仅能删除 Pet 定时任务。
- **可中断的对话。** 中止运行中或等待审批的轮次时，已输出的文本和已记录结果的工具调用会留在聊天历史中，标记为 `[已中断]`。
- **Web 与 Android 控制台。** 主人可用 Master Token 或 WebAuthn Passkey 登录，受邀账号使用密码。恢复已保存的登录时显示加载骨架，验证请求超时为 10 秒，超时或连接失败可重试或返回登录。「家」提供聊天，侧栏「后台」打开体检、审批历史、原始记忆、技能、备份与设置。已配置的 ntfy 可推送审批，`/approvals/:id` 直达前台审批卡片。

## 本地开发与验证

### 环境要求
- Node.js >= 22.12 + pnpm 12.26.0
- 支持 Rust 2024 edition 的稳定版 Rust 工具链（含 `cargo`）
- Python >= 3.9 与 Office 虚拟环境（用于 DOCX、XLSX、PDF 和 ZIP 入站验收测试及聊天预览）

在 Office 虚拟环境中运行 `python -m pip install -r apps/brain/requirements-office.txt`。将 `OFFICE_PYTHON` 指向该环境的 Python，或激活该环境后运行测试。聊天预览读取当前消息的附件。ZIP 预览列出成员并读取少量文本内容，始终直接从归档读取。

### 常用命令

```bash
# 按锁文件安装依赖
pnpm install --frozen-lockfile

# 构建全部 TS 包 (shared + brain + ui)
pnpm build

# 运行 Shared、Brain、UI 与 Rust 测试
pnpm test
pnpm --filter @my-agent/ui test
cargo test --manifest-path ops-hand/Cargo.toml

# 前端 Lint
pnpm --filter @my-agent/ui lint
```

### 本地联调启动（3 个终端）

```bash
# 首次启动或修改 Shared 后，先生成两个 TS 应用使用的 Shared 构建产物
pnpm build:shared

# 1. 启动 Rust ops-hand（Windows 自动监听 127.0.0.1:18791，Linux 监听 /run/my-agent/hand.sock）
pnpm dev:hand

# 2. 启动 TS 主脑（默认端口 8787，开发默认口令 dev-master-token）
pnpm dev:brain

# 3. 启动前端控制台（默认 http://localhost:5173，已代理 /api 与 /ws）
pnpm dev:ui
```

Brain 启动时会警告短于 32 字符的 `MASTER_TOKEN`，并继续启动。部署时参照 [brain.env.example](deploy/brain.env.example) 配置至少 32 字符的 `MASTER_TOKEN`。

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
2. 从侧栏进入「后台 → 设置 → 安全与设备」，核对当前版本并点「检查更新 → 立即更新」。确认显示下载中，断网和 `sha256` 校验失败时均不应打开安装器。
3. Android 8+ 首次安装时在系统设置允许 Coco「安装未知应用」，返回后应自动进入系统安装器。也测试拒绝后点「重试」，不重复下载已校验的包。
4. 确认安装后重启，核对新版本与原登录状态，同版本不再提示。另检查竖屏登录背景连续循环、快捷入口与电脑动画、键盘时序、状态栏封顶和抽屉拖拽回弹。

## 2C4G Linux VPS 零编译部署

禁止在 VPS 本地执行 `cargo build` 或 `vite build`：

1. 使用 GitHub Actions 生成 `ops-hand` 静态 Linux musl 二进制和 TypeScript 构建包，或从有交叉编译工具链的开发机运行部署脚本，由脚本编译、同步并重启服务。见 [ci-release.yml](.github/workflows/ci-release.yml)、[deploy-sync.sh](deploy/scripts/deploy-sync.sh)。
2. 参考 [`deploy/hand.toml.example`](deploy/hand.toml.example)、[`deploy/brain.env.example`](deploy/brain.env.example)、[`deploy/Caddyfile`](deploy/Caddyfile) 与 [`deploy/systemd/`](deploy/systemd/) 配置服务。
3. `agent-backup.timer` 通过 [backup-cold.sh](deploy/scripts/backup-cold.sh) 备份允许的 `memories/`、`skills/` 和 SQLite 快照。设置 `BACKUP_GIT_REMOTE` 后推送到指定的私有 Git 仓库，设置 `BACKUP_PASSPHRASE` 后加密数据库并纳入普通租户备份。提交前的密钥审计运行独立的凭据模式规则，对运行时凭据原值只匹配至少 16 字符的完整值。命中任一规则会阻止本次备份提交及推送。见 [备份恢复手册](deploy/BACKUP-RECOVERY-RUNBOOK.md)。

手动部署 CI 产物时，从解压后的 `my-agent-ts-bundle.zip` 根目录执行以下命令，再重启 `agent-brain`。脚本将包内的 `packages/shared/package.json` 和 `packages/shared/dist/` 安装为 Brain 的本地运行时包，替换指向 `my-agent-src` 的旧软链接。Brain 的其他生产依赖沿用现有安装。

```bash
bash deploy/scripts/install-brain-shared.sh packages/shared /opt/my-agent/brain
cd /opt/my-agent/brain
node --input-type=module -e 'await import("@my-agent/shared"); console.log(import.meta.resolve("@my-agent/shared"))'
```

解析路径应为 `/opt/my-agent/brain/node_modules/@my-agent/shared/dist/index.js`。
