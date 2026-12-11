# 多租户后端

## 迁移与回滚

- 部署时先停止旧 Brain 及任何会写老数据目录的进程。保持 `AGENT_DATA_DIR` 指向原数据根目录。新 Brain 首次启动时会将旧 SQLite、记忆、技能、上传、outbox 和临时媒体迁到 `AGENT_DATA_DIR/users/owner/`。旧路径配置仍用于定位迁移源。现有主密码、Passkey 和设备会话继续归属 `owner`。
- 迁移先生成包含已提交 WAL 内容的 SQLite 快照并检查完整性，再把快照和旧目录备份到 `AGENT_DATA_DIR/legacy-mt1-backups/owner-*/`。`layout.json` 记录每项的备份文件名与原路径。备份完成后以目录重命名发布新的 owner 布局。原文件保留为迁移前副本。启动发现已发布的布局时会直接使用它，迁移报错时停止启动。
- 回滚时停止新 Brain，保留整个 `users/`，再用原配置启动旧版本。旧版本将读到迁移前的数据。原路径不可用时可按 `layout.json` 从备份恢复。恢复 SQLite 快照前先把目标位置的旧数据库及其 `-wal`、`-shm` 文件移开。切换后的聊天、上传和新账号保存在 `users/`，旧版本无法读取这些数据。
- `users/<id>/` 含该账号的 SQLite、记忆、技能和附件。停止 Brain 后移除某个普通账号目录即可删除该账号的数据，重启时会清理对应的账号记录和设备会话。账号索引和邀请码保存在 owner 的 SQLite 中。
- 现有 Git 备份继续备份 owner 的记忆、技能和 SQLite，导出时清除设备会话、普通账号记录及邀请码。需要完整备份所有账号与附件时，停止 Brain 后备份整个 `users/`。

## 新增 REST API

使用现有 `agent_session` Cookie 或 `Authorization: Bearer <session_token>`。注册和用户登录会返回 `session_token` 与 `session_id`。路由从认证凭据确定当前账号。

| 方法与路径 | 权限 | 请求与结果 |
| --- | --- | --- |
| `POST /api/auth/register` | 持邀请码 | `{username, password, invite_code}` |
| `POST /api/auth/user/login` | 普通账号 | `{username, password}` |
| `GET /api/auth/me` | 已登录 | 返回 `authenticated`、`session_id` 和 `role`（`owner` 或 `user`） |
| `POST /api/admin/invites` | owner | 可选 `{expires_at}`，时间戳单位为毫秒。返回一次性 `code` 和过期时间 |
| `GET /api/admin/users` | owner | 返回账号 `id`、`username` 和 `quota`（与账号额度接口字段相同） |
| `PUT /api/admin/users/:username/quota` | owner | `{monthly_token_limit}`，设为 0 可暂停模型调用 |
| `GET /api/account/quota` | 已登录 | 返回当前 UTC 月份、`limit`、`used_tokens` |
| `GET /api/pet/templates` | 已登录 | 返回性格模板 ID、名称和描述 |
| `GET /api/pet/profile` | 已登录 | 返回当前猫的名字、性格和 `configured`（是否保存过档案） |
| `PUT /api/pet/profile` | 已登录 | `{name, template_id}` 或 `{name, custom_personality}` |
| `GET /api/pet/scheduled-tasks` | 已登录 | 列出本账号的宠物定时任务 |
| `POST /api/pet/scheduled-tasks` | 已登录 | 新建宠物定时任务 |
| `PATCH /api/pet/scheduled-tasks/:id` | 已登录 | 更新本账号的宠物定时任务 |
| `DELETE /api/pet/scheduled-tasks/:id` | 已登录 | 停用本账号的宠物定时任务 |

用户名长度为 3–64，由字母、数字、下划线和连字符组成，不区分大小写。密码长度为 8–256。邀请码可无过期时间，注册成功后失效。

定时任务的新建请求包含 `title`、`prompt`、`schedule_kind`，可选 `enabled`。支持 `daily_at`（`hour`、可选 `minute`）、`every_n_hours`（`hours`）以及 `once`（`run_at` 或 `delay_minutes`）。普通账号的每日宠物任务有当日聊天时可生成私人日记，社交草稿和发布功能归 owner。

管理员需为普通账号配置 `pet_social` 模型路由。根据提供商回传的 usage 按 UTC 月份统计用量。启用的账号（包括 owner）在 API 中以 `Number.MAX_SAFE_INTEGER` 表示不限额。管理员可将普通账号的 `monthly_token_limit` 设为 0 暂停模型调用，或设为任意正整数恢复调用。暂停期间，聊天请求返回 HTTP 429 和 `MONTHLY_TOKEN_LIMIT_EXCEEDED`。
