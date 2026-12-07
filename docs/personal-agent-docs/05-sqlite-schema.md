# SQLite 核心数据模型与状态机（`agent.db`）

## 1. 数据库初始化配置

每次打开 SQLite 连接强制执行以下 PRAGMA，确保 2C4G 高并发异步读写不锁库：

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
```

---

## 2. 核心表结构 DDL

### 2.1 会话与消息（含 FTS5 跨会话检索）

```sql
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('main', 'subagent', 'pet', 'heartbeat')),
  title       TEXT NOT NULL,
  summary     TEXT,                    -- L2 压缩后的历史摘要
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE messages (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  role        TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content     TEXT NOT NULL,
  tool_calls  TEXT,                    -- JSON: 工具调用记录
  is_compacted INTEGER NOT NULL DEFAULT 0, -- 1 表示已归档进 session.summary
  created_at  INTEGER NOT NULL
);

CREATE INDEX idx_messages_session_time ON messages(session_id, created_at);

-- 全文检索虚拟表：支持主脑按需跨会话查询历史对话
CREATE VIRTUAL TABLE messages_fts USING fts5(
  message_id UNINDEXED,
  session_id UNINDEXED,
  content,
  tokenize = 'unicode61'
);
```

### 2.2 任务状态机（可挂起 / 断点恢复）

```sql
CREATE TABLE tasks (
  id               TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  parent_task_id   TEXT,               -- 派生该 Sub-agent 的父任务
  mode             TEXT NOT NULL CHECK (mode IN ('ops', 'assistant', 'pet_social', 'dream')),
  goal             TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (
    status IN ('PENDING', 'RUNNING', 'WAITING_APPROVAL', 'COMPLETED', 'FAILED', 'ABORTED')
  ),
  step_count       INTEGER NOT NULL DEFAULT 0,
  max_steps        INTEGER NOT NULL DEFAULT 15,
  last_error_sig   TEXT,               -- 最近一次报错签名（用于同错熔断）
  same_error_count INTEGER NOT NULL DEFAULT 0,
  checkpoint_json  TEXT,               -- 挂起时的上下文与待执行工具快照
  result_summary   TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE INDEX idx_tasks_status ON tasks(status, updated_at);
```

### 2.3 审批队列（L3 高危命令 / 广子草稿 / 重要互动）

```sql
CREATE TABLE approvals (
  id              TEXT PRIMARY KEY,
  task_id         TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  category        TEXT NOT NULL CHECK (category IN ('ops_shell', 'social_promo', 'social_reply', 'other')),
  risk_level      TEXT NOT NULL CHECK (risk_level IN ('L2', 'L3')),
  title           TEXT NOT NULL,
  payload_json    TEXT NOT NULL,       -- 待批准的命令参数或发帖草稿
  params_sha256   TEXT,                -- 绑定给 Rust 验签的参数哈希
  status          TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'EDITED', 'REJECTED', 'EXPIRED')),
  decision_note   TEXT,
  created_at      INTEGER NOT NULL,
  decided_at      INTEGER
);

CREATE INDEX idx_approvals_pending ON approvals(status, created_at);
```

### 2.4 脱敏素材池与社媒发帖记录

```sql
CREATE TABLE pet_snippets (
  id          TEXT PRIMARY KEY,
  source_ref  TEXT,                    -- 来源任务或日记日期
  content     TEXT NOT NULL,           -- 经 Sanitizer 脱敏后的生活切片
  is_used     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE social_posts (
  id           TEXT PRIMARY KEY,
  platform     TEXT NOT NULL CHECK (platform IN ('x', 'douyin')),
  post_type    TEXT NOT NULL CHECK (post_type IN ('daily', 'promo', 'reply')),
  external_id  TEXT,                   -- 平台返回的帖子 ID
  content      TEXT NOT NULL,
  media_paths  TEXT,                   -- JSON 数组（关联 media_tmp 清理）
  status       TEXT NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'FAILED')),
  published_at INTEGER,
  created_at   INTEGER NOT NULL
);
```

### 2.5 Shell 命令审计流水与模型配置

```sql
CREATE TABLE ops_audit_logs (
  id           TEXT PRIMARY KEY,
  task_id      TEXT,
  approval_id  TEXT,
  command      TEXT NOT NULL,
  exit_code    INTEGER,
  output_tail  TEXT,                   -- 截断后的输出摘要
  duration_ms  INTEGER,
  created_at   INTEGER NOT NULL
);

CREATE TABLE llm_providers (
  id           TEXT PRIMARY KEY,       -- 如 'anthropic_main', 'deepseek_compat'
  protocol     TEXT NOT NULL CHECK (protocol IN ('anthropic', 'google', 'openai', 'openai-compatible')),
  base_url     TEXT,
  env_key_name TEXT NOT NULL,          -- 指向 brain.env 中的 Key 名称，不直接明文落库
  updated_at   INTEGER NOT NULL
);

CREATE TABLE llm_role_routes (
  role             TEXT PRIMARY KEY CHECK (role IN ('main_ops', 'fast_worker', 'memory_dream', 'pet_social')),
  provider_id      TEXT NOT NULL REFERENCES llm_providers(id),
  model_id         TEXT NOT NULL,
  fallback_prov_id TEXT REFERENCES llm_providers(id),
  fallback_model   TEXT,
  temperature      REAL,
  max_tokens       INTEGER,
  provider_opts    TEXT,               -- JSON: 如 Prompt Caching 开关
  updated_at       INTEGER NOT NULL
);
```
