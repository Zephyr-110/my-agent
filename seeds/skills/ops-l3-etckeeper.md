---
name: ops-l3-etckeeper
description: L3 高危审批挂起规则、修改 /etc 前后 etckeeper 快照与回滚提交流程
mode: ops
enabled: true
---

# L3 高危审批与 etckeeper 快照流程

## 适用场景
- 执行可能触及 SSH、防火墙、网络、破坏性删除、密钥路径或 `ops-hand` 本体的运维操作。
- 修改 `/etc` 下任何系统或服务配置（如 Caddy、systemd unit 等），需要留存可一键回滚的配置快照。

## 步骤
1. **判断何时触发 L3 挂起审批**：
   - `ops-hand/src/config.rs` 与 `guard.rs` 内置拦截规则，命中以下任一模式且无有效一次性 HMAC 令牌时，自动返回 `requires_approval: true` 并挂起任务（`WAITING_APPROVAL`），创建 `L3` 审批单（`category: 'ops_shell'`）并通过 WS + `ntfy` 通知主人：
     - `sshd_config_change`（改 `/etc/ssh/sshd_config` 或 `sshd_config.d`）
     - `firewall_mutation`（`ufw` / `iptables` / `ip6tables` / `nft` / `firewall-cmd`）
     - `network_restart`（断网卡或 stop/disable/restart `sshd`/`ssh`/`networking`/`systemd-networkd`）
     - `destructive_rm_rf`（针对 `/`、`/etc`、`/var/lib/my-agent`、`/opt/my-agent` 的 `rm -rf`）
     - `disk_format_or_wipe`（`mkfs*` / `wipefs` / `fdisk` / `parted` / `dd ... of=/dev/`）
     - `chmod_root_recursive`（`chmod -R 777 /`）
     - `ops_hand_tamper`（停/改/重启 `ops-hand` 服务或二进制；只读 `systemctl status ops-hand` 与 `ls` 不触发）
     - `secret_file_access`（访问 `/etc/my-agent/`、`brain.env`、`hand.toml`）
     - `power_control`（`shutdown` / `poweroff` / `halt` / `reboot` / `init 0/6`）
     - `etckeeper_rollback`（`backup.etckeeper` 的 `op: "rollback"` 强制走 L3；`op: "commit"` 与 `op: "log"` 无需 L3）
2. **修改 `/etc` 前留基线快照**：
   - 先查看近期提交（`GET /api/ops/etckeeper/log` 或主机确认 `/etc` 干净），如存在未提交历史变更，先调用 `etckeeper_commit` 提交一份改前基线快照（例如 `message: "ops: pre-change baseline before <变更说明>"`）。
   - 向主人说明拟修改的 `/etc` 文件、改动目的与影响面。
3. **执行变更并提交改后快照**：
   - 完成 `/etc` 修改并验证配置语法（如对应服务的 check 命令）后，主动调用 `etckeeper_commit`（底层执行 `etckeeper commit '<msg>' && etckeeper vcs rev-parse HEAD`，以 `ops-hand` 自身权限在 `/etc` 目录运行）。
   - 若某步命令命中 L3，向主人清晰说明命中的规则、完整命令与风险，等待主人在审批页通过（`POST /api/approvals/:id/decide`）；通过后脑端签发 **60 秒一次性 HMAC-SHA256 令牌**（绑定 `req_id`、`action`、`params_sha256`、`exp`、`nonce`）并自动恢复断点任务继续执行。
4. **需要回滚 `/etc` 时**：
   - 经 `POST /api/ops/etckeeper/rollback`（可指定 `commit_hash`，默认 `HEAD~1`）发起 L3 审批单；主人批准后由 `etckeeper-approval-executor` 签发一次性 HMAC 令牌，调用 `ops-hand` 执行 `etckeeper vcs checkout <target> -- . && etckeeper commit 'ai: rollback /etc to <target>'`。

## 验收点
- 命中 L3 规则的命令不会直接执行，而是生成 `PENDING` 的 `L3` 审批单且任务状态转为 `WAITING_APPROVAL`；主人批准后携带一次性 HMAC 令牌放行并续跑，拒绝则把拒绝结果安全回传上下文。
- 每次 `/etc` 变更前后均可在 `GET /api/ops/etckeeper/log` 中看到对应提交哈希与清晰的提交说明。
- 回滚操作必须经过 L3 审批并生成新的回滚 commit 记录。

## 已知坑
- **令牌严格 60 秒过期且一次性**：`ops-hand` 校验 `exp`、`params_sha256`（参数防篡改）及本地 LRU `nonce`（防重放）；审批后不要篡改参数，超时需重新发起审批。
- **执行身份差异**：普通 `exec_shell` 以非特权 `agent-ops` 运行，而 `backup.etckeeper` 由 `ops-hand` 以 `shell_user = None`（`root`）执行；若通过 `exec_shell` 修改 `/etc` 文件时的提权/sudo 授权细则，仓库未登记：**待补**。
- **L3 规则过敏感（P0 8a）**：`WORKORDER-NOTES.md` 记录“L3 分类器过敏感”属后续待调优项，具体误拦命令清单与豁免规则：**待补**。
- **平台限制**：`etckeeper` 仅在 Linux 主机生效（Windows 本地开发为模拟返回）；VPS 首次启用 `etckeeper init` 与 VCS 配置细节：**待补**。
