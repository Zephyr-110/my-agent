---
name: ops-release-rollout
description: CI 滚动产物拉取、shared dist 必换、CDN 陈旧校验与禁止 VPS 本地编译冒充规范
mode: ops
enabled: true
---

# 产物滚动发布与验收手册

## 适用场景
- `main` 分支合入并触发 GitHub Actions 滚动构建后，在 2C4G Linux VPS（`/opt/my-agent/`）执行升级部署与上线后核验。

## 步骤
1. **拉取 CI 滚动产物（严禁 VPS 本地编译冒充）**：
   - `.github/workflows/ci-release.yml` 在每次 `push` 到 `main` 后运行 `test-ts`（`check:boundaries`、`build`、`test`、`ui lint`）与 `build-rust-linux`（`x86_64-unknown-linux-musl` 静态构建），并更新滚动 `latest` GitHub Prerelease，产出两个固定文件名资产：
     - `ops-hand-x86_64-unknown-linux-musl`
     - `my-agent-ts-bundle.zip`（内含 `apps/ui/dist`、`apps/brain/dist`、`apps/brain/package.json`、`packages/shared/dist`、`packages/shared/package.json` 和 `deploy/scripts/install-brain-shared.sh`）
   - 严禁在 2C4G VPS 上执行 `pnpm build` / `cargo build` 本地编译或拿本地编译产物冒充 CI 滚动包（防止 OOM 且确保线上版本与 CI 校验一致）。
   - 主机端拉取 `latest` Release 的具体下载命令 / 代理加速地址（如使用镜像）：**待补**。
2. **完整同步四块目录，重点确保 `shared dist` 必换**：
   - 按 `deploy/scripts/deploy-sync.sh` 目录约定，将产物落位至 `/opt/my-agent/`：
     - Rust 二进制原子替换：先写 `/opt/my-agent/bin/ops-hand.new`，再 `mv` 覆盖 `/opt/my-agent/bin/ops-hand` 并 `chmod 0755`。
     - 前端静态包：同步覆盖 `/opt/my-agent/www/`。
     - 脑端产物：同步覆盖 `/opt/my-agent/brain/dist/` 与 `/opt/my-agent/brain/package.json`。
     - **共享契约包必换**：从解压目录执行 `bash deploy/scripts/install-brain-shared.sh packages/shared /opt/my-agent/brain`。脚本将包内的 `dist/` 与 `package.json` 安装到 `/opt/my-agent/brain/node_modules/@my-agent/shared/`，替换旧目录或指向 `my-agent-src` 的软链接。
3. **重启服务与基础自检**：
   - 执行 `systemctl daemon-reload && systemctl restart ops-hand agent-brain`（如涉及 Caddy 配置变更再重载 Caddy）。
   - 执行 `curl -s http://127.0.0.1:8787/healthz` 与 `systemctl is-active ops-hand agent-brain caddy`。
4. **CDN 与前端资源陈旧校验**：
   - 核对 `/opt/my-agent/www/index.html` 引用的 `assets/index-*.js` / `index-*.css` 哈希与本次 `my-agent-ts-bundle.zip` 内 `apps/ui/dist/index.html` 一致（`deploy/Caddyfile` 从 `/opt/my-agent/www` 提供静态文件）。
   - 线上 CDN 厂商、域名、回源缓存策略、`Cache-Control` 响应头核对命令及清缓存操作步骤（仓库与 `WORKORDER-NOTES.md` 未登记）：**待补**。

## 验收点
- 确认 `latest` Release 说明中的完整 commit SHA 与关联 Actions run 的 commit SHA 一致，并用 `sha256sum` 核对两个已下载资产的 SHA-256。
- 在 `/opt/my-agent/brain` 执行 `node --input-type=module -e 'await import("@my-agent/shared"); console.log(import.meta.resolve("@my-agent/shared"))'`，确认导入成功且解析到 Brain 自己的 `node_modules/@my-agent/shared/dist/index.js`。
- `http://127.0.0.1:8787/healthz` 返回 `ok: true` 且 `sqlite: "ok"`；`ops-hand` 与 `agent-brain` 日志无启动异常。
- 对外访问域名返回的 `index.html` 与资产哈希已刷新至最新包（CDN 实测校验细则：**待补**）。

## 已知坑
- **漏换 `packages/shared/dist`**：只替换 `apps/brain/dist` 会继续加载旧版 `shared/dist`，导致新接口字段校验失败或运行时导出缺失。
- **直接覆盖运行中的 `ops-hand` 二进制**可能触发 `ETXTBSY`，必须先写 `.new` 再 `mv` 原子替换。
- **在 2C4G VPS 上跑编译**极易触发 OOM Killer 拖垮在线服务，必须坚守“零主机重编译”红线。
- **前端看着没生效**：先区分是 `/opt/my-agent/www` 未更新、浏览器缓存还是外部 CDN 陈旧缓存（CDN 清缓存流程：**待补**）。
