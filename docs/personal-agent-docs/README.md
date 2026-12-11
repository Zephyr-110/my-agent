# Personal Agent 全局架构与文档导航

> 自托管、Muse 风格的个人 AI 智能体：运行于 **2C4G Linux VPS**，集「全权服务器管家 + 个人助手 + X / 抖音电子宠物」于一体，采用 **TypeScript + Rust** 双语言架构，零重型中间件。

## 1. 文档清单

| 文件 | 内容说明 |
| :--- | :--- |
| `01-requirements.md` | 全局需求文档（PRD）：产品定位、双面人格分离、功能/非功能需求、2C4G 资源约束与三阶段里程碑 |
| `02-architecture-and-memory.md` | 系统架构、轻量编排状态机、多厂商模型路由、四层记忆体系与 Skills 营业机制 |
| `03-uds-protocol-and-ops-hand.md` | Rust `ops-hand` 接口文档：UDS 协议、全功能 `exec_shell`、防注入隔离、L3 拦截与 Watchdog |
| `04-api-and-websocket.md` | TS `brain` 对外接口文档：REST API、WebSocket 实时事件协议、鉴权与 ntfy 推送载荷 |
| `05-sqlite-schema.md` | SQLite 完整建表 DDL、FTS5 跨会话检索索引与状态机枚举定义 |
| `06-multi-tenant-backend.md` | 多租户迁移、回滚、邀请码、宠物配置与额度接口 |

## 2. 技术栈总览

- **前端双端 (`apps/ui`)**：TypeScript + React + Vite + Tailwind + Capacitor（静态产物托管于 Caddy，同时打包安卓 APK）。
- **后端主脑 (`apps/brain`)**：TypeScript（Bun / Node 22 + Hono + SQLite + Zod + Vercel AI SDK `ai`）。
- **系统之手 (`ops-hand`)**：Rust + Tokio 静态编译二进制，监听本地 Unix Domain Socket，自带 Watchdog 与安全安检门。
- **共享契约 (`packages/shared`)**：全局 Zod Schema，前后端与协议字段单一真相源。
- **反向代理与推送**：Caddy（绑定个人域名自动 HTTPS）+ ntfy（锁屏强推送）。

## 3. 仓库与运行目录结构

### 3.1 本地开发仓库（Monorepo）

```text
my-agent/
├── packages/shared/             # Zod Schema、通用类型、错误码
├── ops-hand/                    # [Rust] exec_shell + 安全拦截 + Watchdog
│   └── src/
│       ├── main.rs
│       ├── server.rs            # UDS 监听与 NDJSON 路由
│       ├── shell.rs             # 持久化 PTY / Bash 执行器
│       ├── guard.rs             # L3 黑名单拦截 + HMAC Token 校验 + 密钥隔离
│       └── watchdog.rs          # brain 探活自愈 + 崩溃直连 ntfy 告警
├── apps/brain/                  # [TS] Hono + SQLite + AI SDK
│   └── src/
│       ├── gateway/             # REST + WebSocket + 鉴权
│       ├── runtime/             # 状态机 Loop + Sub-agent + Heartbeat + 熔断
│       ├── approval/            # 审批网关 + HMAC 一次性令牌签发
│       ├── memory/              # SQLite + FTS5 + MD Vault + Sanitizer + Dreaming
│       ├── persona/             # Skills 加载 + 宠物人格 + 对话触发广子
│       └── adapters/            # llm / hand-client / x / douyin-cli / notify
├── apps/ui/                     # [TS] React + Vite + Capacitor(Android)
└── deploy/                      # Caddyfile + systemd 单元 + 本地打包同步脚本
```

### 3.2 VPS 运行目录（不在 VPS 上编译）

```text
/opt/my-agent/
├── bin/ops-hand                 # Rust 静态二进制
├── brain/                       # 编译/打包后的 TS 主脑与依赖
├── scripts/                     # 预置辅助脚本
└── www/                         # 前端 dist 静态文件（Caddy 托管）

/etc/my-agent/
├── brain.env                    # LLM Key、X Token、Master Token（对 exec_shell 屏蔽）
└── hand.toml                    # L3 拦截规则、Watchdog 探活配置、HMAC 公钥/密钥

/var/lib/my-agent/
├── agent.db                     # SQLite 主数据库（定时加密异地冷备）
├── memories/                    # Markdown 记忆库（每日 git commit + 私有仓库备份）
│   ├── INDEX.md
│   ├── SOUL.md / PET_SOUL.md / USER.md / HEARTBEAT.md
│   ├── daily/
│   ├── ops/ / projects/ / persona/ / profile/
├── skills/                      # 可插拔宠物/营业 Skills (*.md)
├── media_tmp/                   # 社媒配图/视频临时区（>7 天自动清理）
└── logs/

/run/my-agent/
└── hand.sock                    # Rust <-> TS 本地 Unix Domain Socket (0660)
```

## 4. 2C4G VPS 内存预算与三条红线

| 组件 | 预估常驻 RSS | 控制手段 |
| :--- | :--- | :--- |
| Linux OS + 基础服务 | 150–250MB | 最小化系统，配置 4GB Swap 兜底 |
| Caddy + ntfy | 40–60MB | 纯静态托管，不跑 Node SSR |
| Rust `ops-hand` | 10–20MB | 静态二进制常驻 |
| TS `brain` + SQLite | 100–180MB | 零 Redis/MQ/JVM，systemd `MemoryMax` 限制 |
| **常驻总计** | **~0.4–0.55GB** | 预留 **3.4GB+** 给按需 CLI/浏览器任务 |

**三条红线**：
1. 禁止在 VPS 本地执行 `cargo build` 或 `vite build`，一律本地或 CI 编译后 `rsync` 上传产物。
2. 禁止在 VPS 加载本地 Embedding / PyTorch 模型，记忆检索采用 `INDEX.md` 文件索引 + SQLite FTS5。
3. 浏览器或重型社媒 CLI 任务必须**按需拉起、用完即毁、全局串行加锁**。
