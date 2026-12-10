---
name: ops-l3-etckeeper
description: L3 高危审批挂起规则、/etc 权限边界与 etckeeper 快照/查史/回滚实测流程
mode: ops
enabled: true
---

# L3 高危审批与 etckeeper 快照流程

## 适用场景
- 执行可能触及 SSH、防火墙、网络、破坏性删除、密钥路径或 `ops-hand` 本体的运维操作。
- 需要查看 `/etc` 配置变更历史、为 `/etc` 变更留存 `etckeeper` 快照，或配合主人通过控制台/API 执行 `/etc` L3 回滚与事后验收。

## 工具面与权限边界（2026-12-10 实测确认）
- **`exec_shell` 无法写 `/etc`（设计常态）**：`exec_shell` 由 `ops-hand` 以降权用户 `agent-ops` 运行且**无 `sudo`**，直接修改 `/etc` 实测返回 `Permission denied`；`/etc` 下的持久化变更与快照操作只能经 `ops-hand` 以 `root` 执行的 `backup.*` 动作（或主人登录主机直接执行）。
- **Ops 人格工具面**：LLM 仅暴露 `etckeeper_commit`（提交 `/etc` 快照）与 `etckeeper_log`（只读查提交历史，默认 `limit=15`、上限 `50`），两者均无需 L3 审批；**不暴露**回滚工具——`/etc` 回滚发起只能由主人通过控制台或 API `POST /api/ops/etckeeper/rollback` 触发并强制走 L3 审批。
- **验收腿现状（`/etc/.git` 为 `root 700`）**：`agent-ops` 无法读取 `/etc/.git`，因此在 `exec_shell` 中执行 `git log` / `git status` 检查 `/etc` 不可用；验收 `/etc` 状态与提交记录必须使用 `etckeeper_log` 工具或查询 `ops_audit_logs`（控制台/API 侧亦可调用 `GET /api/ops/etckeeper/log`）。

## 步骤
1. **判断何时触发 L3 挂起审批**：
   - `ops-hand/src/config.rs` 与 `guard.rs` 内置拦截规则，命中以下任一模式且无有效一次性 HMAC 令牌时，自动返回 `requires_approval: true` 并挂起任务（`WAITING_APPROVAL`），创建 `L3` 审批单（`category: 'ops_shell'`）并通过 WS + `ntfy` 通知主人：
     - `sshd_config_change`（改 `/etc/ssh/sshd_config` 或 `sshd_config.d`）
     - `firewall_mutation`（`ufw` / `iptables` / `ip6tables` / `nft` / `firewall-cmd`）
     - `network_restart`（断网卡或 stop/disable/restart `sshd`/`ssh`/`networking`/`systemd-networkd`）
     - `destructive_rm_rf`（针对 `/`、`/etc`、`/var/lib/my-agent`、`/opt/my-agent` 的 `rm -rf`；**实测确认：即使目标路径不存在，规则照样命中并挂起审批**）
     - `disk_format_or_wipe`（`mkfs*` / `wipefs` / `fdisk` / `parted` / `dd ... of=/dev/`）
     - `chmod_root_recursive`（`chmod -R 777 /`）
     - `ops_hand_tamper`（停/改/重启 `ops-hand` 服务或二进制；**实测确认：只读 `systemctl status ops-hand` 与 `ls` 不触发挂起**）
     - `secret_file_access`（访问 `/etc/my-agent/`、`brain.env`、`hand.toml`）
     - `power_control`（`shutdown` / `poweroff` / `halt` / `reboot` / `init 0/6`）
     - `etckeeper_rollback`（`backup.etckeeper` 的 `op: "rollback"` 强制走 L3；`op: "commit"` 与 `op: "log"` 无需 L3）
2. **变更 `/etc` 前查历史与留基线快照**：
   - 调用只读工具 `etckeeper_log` 查看 `/etc` 近期提交记录（不要在 `exec_shell` 里尝试读 `/etc/.git`）。
   - 若主人刚在主机侧修改过 `/etc` 或存在未提交基线变更，先调用 `etckeeper_commit` 提交一份改前基线快照（例如 `message: "ops: pre-change baseline before <变更说明>"`）。
   - 向主人说明拟修改的 `/etc` 文件、改动目的与影响面；实际写入 `/etc` 需由主人以特权方式完成或经 `backup.*` 授权动作执行（`exec_shell` 的 `agent-ops` 身份无写权限）。
3. **变更后提交快照与处理 L3 审批**：
   - `/etc` 变更完成并验证相关服务语法后，调用 `etckeeper_commit`（底层以 `ops-hand` `root` 身份在 `/etc` 执行 `etckeeper commit '<msg>' && etckeeper vcs rev-parse HEAD`），随后用 `etckeeper_log` 确认新提交落盘。
   - 若某步命令命中 L3，向主人清晰说明命中的规则、完整命令与风险，等待主人在审批页批复（`POST /api/approvals/:id/decide`）：
     - **批准**：脑端签发 **60 秒一次性 HMAC-SHA256 令牌**（绑定 `req_id`、`action`、`params_sha256`、`exp`、`nonce`）并自动恢复断点任务继续执行。
     - **拒绝（实测确认）**：目标命令不会执行，任务携带拒绝结果安全恢复续跑并向主人汇报。
4. **需要回滚 `/etc` 时**：
   - 回滚只能由主人经控制台或 API `POST /api/ops/etckeeper/rollback`（可指定目标 `commit_hash`，默认 `HEAD~1`）发起 L3 审批单；Ops 人格没有发起回滚的工具。
   - 主人批准后，由 `etckeeper-approval-executor` 签发一次性 HMAC 令牌，调用 `ops-hand` 执行 `etckeeper vcs checkout <target> -- . && etckeeper commit 'ai: rollback /etc to <target>'`。
   - **回滚语义（实测确认）**：回滚提交文案格式为 `ai: rollback /etc to <完整哈希>`，是在目标提交之上**新增一笔提交**（而非 `git reset`）；回滚完成后，`etckeeper_log`（由新到旧）的顺序为：**回滚提交 → 变更提交 → 目标提交**。

## 验收点
- 命中 L3 规则的命令不会直接执行，而是生成 `PENDING` 的 `L3` 审批单且任务转为 `WAITING_APPROVAL`：`destructive_rm_rf` 对不存在的路径照样挂起；批准后携带一次性 HMAC 令牌放行并续跑；拒绝后命令不执行、任务带拒绝结果续跑；只读 `systemctl status ops-hand` 不挂起。
- `/etc` 变更与回滚记录可通过 `etckeeper_log` 工具或 `ops_audit_logs` 核验（含提交哈希、时间与说明），不依赖 `agent-ops` shell 读取 `/etc/.git`。
- `/etc` 回滚必须经控制台/API 发起并通过 L3 审批，完成后在 `etckeeper_log` 中呈现 `回滚提交（ai: rollback /etc to <完整哈希>）→ 变更提交 → 目标提交` 的新增提交顺序。

## 已知坑
- **令牌严格 60 秒过期且一次性**：`ops-hand` 校验 `exp`、`params_sha256`（参数防篡改）及本地 LRU `nonce`（防重放）；审批后不要篡改参数，超时需重新发起审批。
- **`params_sha256` 存在两个口径（设计行为，勿误判篡改）**：建单时按 `params` 本体计算（例如回滚路由 `POST /api/ops/etckeeper/rollback` 调用 `computeParamsSha256(params)`）；审批决定后落库保存的是执行器经 `extractOpsParams(finalPayload)` 按最终执行载荷重算的哈希（与签发给 `ops-hand` 的令牌绑定口径一致）。建单值与决定后落库值不同是既定设计，**不是**参数篡改异常。
- **`agent-ops` 身份差与 `/etc/.git` 700 权限**：`exec_shell` 以无 `sudo` 的 `agent-ops` 执行，既不能写 `/etc` 也无法读取 `root 700` 的 `/etc/.git`（`git log` 在 shell 中不可用）；这是最小权限隔离常态，`/etc` 查史与快照统一走 `etckeeper_log` / `etckeeper_commit` 或 `ops_audit_logs`。
- **生产盒 `etckeeper` 基线与平台限制**：`etckeeper` 仅在 Linux 主机生效（Windows 本地开发为模拟返回）；生产 VPS 已于 **2026-12-10** 完成 `etckeeper init`（初始提交 `c206a9eb0aebc5ed718d659ad199b672a06c1540`），其 `/etc/.git` 为 `root 700`，验收同样受上述权限约束。
- **L3 规则过敏感（P0 8a）**：`WORKORDER-NOTES.md` 记录“L3 分类器过敏感”属后续待调优项，具体误拦命令清单与豁免规则：**待补**。
