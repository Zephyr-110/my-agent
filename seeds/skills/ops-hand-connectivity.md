---
name: ops-hand-connectivity
description: ops-hand 与 agent-brain 连通排查、HMAC 指纹对齐与权限隔离基线检查
mode: ops
enabled: true
---

# ops-hand 连通与 HMAC 对齐排查

## 适用场景
- `exec_shell` / `sys.metrics` 报 `ops-hand` 不可达、连接超时或 `INVALID_TOKEN` / `HMAC signature verification failed`。
- 新部署、修改 `/etc/my-agent/brain.env` 或 `/etc/my-agent/hand.toml`、或重启服务后的基础连通复检。

## 步骤
1. **核对 systemd unit 状态**：
   - 执行 `systemctl is-active ops-hand agent-brain caddy` 与 `systemctl status ops-hand agent-brain --no-pager`。
   - 核对关键配置：`ops-hand.service` 以 `User=root`、`Group=agent-brain`、`RuntimeDirectory=my-agent`（`0750`）运行，读取 `/etc/my-agent/hand.toml`；`agent-brain.service` 以 `User=agent-brain`、`Group=agent-brain` 运行，加载 `/etc/my-agent/brain.env`，监听 `127.0.0.1:8787`。
2. **核对 Unix Domain Socket 路径与权限**：
   - 生产通信路径固定为 `/run/my-agent/hand.sock`（NDJSON 帧协议，Linux 生产不监听 TCP）。
   - 确认 `agent-brain.service` 的 `HAND_SOCKET_PATH=/run/my-agent/hand.sock` 与 `hand.toml` 的 `socket_path = "/run/my-agent/hand.sock"`、`socket_mode = 432`（`0660`）一致；目录 `/run/my-agent` 属主属组应为 `root:agent-brain 0750`，socket 为 `root:agent-brain 0660`。
3. **核对双端 HMAC 指纹对齐**：
   - 执行 `journalctl -u ops-hand -u agent-brain -n 40 --no-pager`。
   - 比对 `ops-hand` 启动日志中的 `hmac_secret_fp=<8位>` 与 `agent-brain` 启动日志中的 `handHmacFp=<8位>`（两端均对归一化后的共享密钥取 SHA-256 前 8 位）。
   - 若不一致，确认 `/etc/my-agent/brain.env` 的 `HAND_HMAC_SECRET` 与 `/etc/my-agent/hand.toml` 的 `hmac_secret` 完全一致，且双端均已 `systemctl restart ops-hand agent-brain`。
4. **权限方案 A/B 核对（含未决项）**：
   - 当前书面隔离基线采用**方案 B（严格隔离，不建公共组）**：`hand.toml` 配置 `shell_user = "agent-ops"`，`agent-ops` 不加入 `agent-brain` 组；`exec_shell` 使用 `/bin/bash --noprofile --norc -c` 且 `HOME=/home/agent-ops`，物理隔离 `/etc/my-agent/` 与 `/run/my-agent/`。
   - **未决项（待补）**：
     - 方案 A（公共组）的历史对比细则与回退条件：**待补**。
     - `/etc/my-agent/brain.env` 基线权限 `root:agent-brain 0640` 导致 `agent-brain` 保存模型服务商 Key 时 `upsertEnvFileKey` 写盘触发 `EACCES`（详见 `WORKORDER-NOTES.md` 设置页核查结论）；最终采用调整 `brain.env` 写权限还是外置密钥写入方案，需在主机上先用 `ls -l /etc/my-agent/brain.env` 复核并由主人拍板：**待补**。

## 验收点
- `curl -s http://127.0.0.1:8787/healthz` 返回 `{"ok":true,"sqlite":"ok",...}`。
- `journalctl` 中 `ops-hand` 的 `hmac_secret_fp` 与 `agent-brain` 的 `handHmacFp` 8 位十六进制完全一致。
- 通过 `exec_shell` 执行 `whoami && echo HOME=$HOME` 返回 `agent-ops` 与 `HOME=/home/agent-ops`，且连续 5 次简单命令无 `INVALID_TOKEN` 报错。

## 已知坑
- `agent-ops` 执行 `ls /run/my-agent` 或读取 `/etc/my-agent/brain.env` 收到 `Permission denied` 属于**方案 B 预期安全边界**，不要误判为服务故障；查服务健康请用 `systemctl status` 与 `http://127.0.0.1:8787/healthz`。
- 仅修改 `brain.env` 或 `hand.toml` 其中一侧、或改完只重启单边服务会导致 HMAC 验签失败并立即触发 `RuntimeEngine` 熔断（报错自带 `ops-hand secret_fp=` 与 `[brain secret_fp=...]`）。
- `hand.toml` 若未设置 `shell_user = "agent-ops"`，`ops-hand` 会以 `root` 身份跑命令并打告警日志，破坏密钥隔离。
