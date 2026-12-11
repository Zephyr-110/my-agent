# 记忆与数据库备份 & 一小时重建手册（9a）

适用机器：**阿里云 HK ECS（`47.238.179.17`）**，程序目录 `/opt/my-agent`，数据目录 `/var/lib/my-agent`，配置目录 `/etc/my-agent`。  
严禁涉及腾讯云 keeper 盒子（`43.132.218.134`）。

## 1. 安全边界与零密钥自证

- **私有仓库强约束**：`BACKUP_GIT_REMOTE` 必须指向**私有** Git 仓库（例如 `git@github.com:Zephyr-110/my-agent-memory-backup.git`）。代码硬拦截公开仓库 `Zephyr-110/my-agent`。
- **绝不备份密钥**：`/etc/my-agent/brain.env`（含 `MASTER_TOKEN`、`HAND_HMAC_SECRET`、`LLM_*_API_KEY`）、`/etc/my-agent/hand.toml`、`douyin-cookie.json`、`media_tmp/` 均被 allowlist + `.gitignore` 严格排除。owner 的 `agent.db` 快照清除设备会话、普通账号记录及邀请码。可配置 `BACKUP_PASSPHRASE` 对 `db/agent.db.enc` 做 AES-256-CBC（PBKDF2 100k）加密。
- 多租户部署中 Git 备份覆盖 `users/owner/` 的记忆、技能和 SQLite。完整租户备份及首次迁移的回滚方式见 [多租户后端](../docs/personal-agent-docs/06-multi-tenant-backend.md)。
- **每次备份前自动跑 Secret Audit Gate**：扫描所有暂存文件与数据库文本列，命中任何密钥模式或运行期环境变量密钥立即中止提交、写失败状态并推送 ntfy 告警。
- **零静默失败**：备份状态落盘 `/var/lib/my-agent/backups/backup-status.json`，在控制台「主机体检」与 `GET /api/ops/backup/status` 可见最后一次成功时间；任何失败或超过 36 小时无成功记录均触发告警与非零退出码。

## 2. 盒上首次启用步骤（部署后执行一次）

1. 在 GitHub 创建一个**私有**仓库（如 `Zephyr-110/my-agent-memory-backup`），为 `agent-brain` 用户配置只针对该私有仓库的 SSH Deploy Key（需开启 Write 权限）。
2. 在 `/etc/my-agent/brain.env` 中追加：
   ```env
   BACKUP_GIT_REMOTE=git@github.com:Zephyr-110/my-agent-memory-backup.git
   BACKUP_GIT_BRANCH=main
   # 强烈建议同时开启 SQLite 快照加密（口令单独保存在密码管理器中，不入仓库）：
   BACKUP_PASSPHRASE=<强随机口令>
   ```
3. 启用每日定时任务（每日 03:45 自动执行，不中断 `agent-brain`）：
   ```bash
   sudo cp /opt/my-agent/scripts/backup-cold.sh /opt/my-agent/scripts/restore-backup.sh /opt/my-agent/scripts/
   sudo systemctl daemon-reload
   sudo systemctl enable --now agent-backup.timer
   sudo systemctl list-timers agent-backup.timer
   ```
4. 手动跑一次并检查清单与最后成功时间：
   ```bash
   sudo -u agent-brain /opt/my-agent/scripts/backup-cold.sh
   cat /var/lib/my-agent/backups/backup-status.json
   ```

## 3. 一小时内整机重建流程（实测恢复数据 < 10 秒）

1. 准备基础运行环境（Node 22 + Git + Caddy + systemd，约 10 分钟），下载最新预构建产物到 `/opt/my-agent`（零本地编译，约 2 分钟）。
2. 从密码管理器恢复 `/etc/my-agent/brain.env`（`root:agent-brain 0640`）和 `/etc/my-agent/hand.toml`（`root:root 0600`）（约 3 分钟）。
3. 从私有备份仓库重建数据目录并自动校验（通常 < 10 秒）：
   ```bash
   /opt/my-agent/scripts/restore-backup.sh \
     --source git@github.com:Zephyr-110/my-agent-memory-backup.git \
     --target /var/lib/my-agent \
     --passphrase "<BACKUP_PASSPHRASE>"
   sudo chown -R agent-brain:agent-brain /var/lib/my-agent
   ```
4. 启动服务并冒烟验收（约 2 分钟）：
   ```bash
   sudo systemctl enable --now ops-hand agent-brain caddy agent-backup.timer
   curl -s http://127.0.0.1:8787/healthz
   ```
总计重建时间远低于 1 小时目标（约 15–20 分钟，其中数据恢复与完整性校验 < 10 秒）。
