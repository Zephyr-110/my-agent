# UI 工程纪律（`apps/ui/UI_RULES.md`）

本文档为 `apps/ui` 长期可执行的前端开发与评审硬约束，所有后续 UI 改动（含人工与 Agent 提交）默认遵守。

---

## 1. 文件规模与模块拆分上限

1. **新建组件文件**：单个 `.tsx` 组件 **≤ 350 行**。超过上限必须在同一提交内按职责拆分子组件或抽出纯逻辑模块。
2. **新建 `lib/` 纯逻辑模块**：单个 `apps/ui/src/lib/*.ts` **≤ 250 行**，且严禁反向引入 `components/`（由 `pnpm check:boundaries` 规则 R3 强制守卫）。
3. **新拆子组件目录归属**：新拆分的领域子组件按业务域落位，不再继续堆砌在 `components/` 根目录：
   - `apps/ui/src/components/chat/` — 对话消息流、输入区、附件、工具步骤等
   - `apps/ui/src/components/pet/` — 抠抠社媒营业台、草稿审核、宠物外观预览等
   - `apps/ui/src/components/ops/` — 酷酷生活区、主机健康、快照回滚、命令审计等
   - `apps/ui/src/components/settings/` — 模型凭证、角色路由、外观设置、安全与设备等
   - 跨领域通用原语（按钮、页头、Markdown、弹窗等）可留置 `components/` 根或后续收口至 `components/common/`。
4. **禁止反向依赖根壳**：除入口 `src/main.tsx` 外，任何 `apps/ui/src/**` 文件禁止导入 `App.tsx`（由 `pnpm check:boundaries` 规则 R2 强制守卫）。

---

## 2. 样式与动效硬约束

1. **禁止向 `src/index.css` 新增业务专用类**：
   - `apps/ui/src/index.css` **只允许调整主题 token、修复既有样式 bug 或清理重复规则**。
   - 禁止在 `index.css` 中新增特定业务页面/卡片专用 `.xxx-*` 类名；局部布局与组件样式直接使用 Tailwind 工具类与主题变量。
2. **动效语言冻结 — 禁止组件内新写时长/曲线字面量**：
   - 严禁在组件 `.tsx` 中新写 `transition-duration`、`cubic-bezier(...)` 或自定义 `@keyframes` 字面量（仅允许沿用既有冻结动效，如状态背景 `360ms ease` 交叉淡入与全局 `.btn-*` / `.bubble-enter` 类）。
   - 禁止引入 `scrollIntoView` 或 `behavior: 'smooth'`（聊天锚定与页内跳转保持瞬时定位）。
3. **语义色只用变量，禁止硬编码 Hex**：
   - 状态、风险、警示、强调与表面语义色**一律使用 CSS 变量**（`var(--primary)`、`var(--danger)`、`var(--warning)`、`var(--success)`、`var(--thinking)`、`var(--sleeping)`、`var(--bg-*)`、`var(--text-*)`、`var(--border*)` 等），禁止在业务组件中硬编码十六进制色值（如 `#ef4444`、`#22d3ee`、`#ffffff`）。
   - 宠物主题 `:root, [data-theme='pet']` 与运维主题 `[data-theme='ops']` 严格通过 CSS 变量皮肤隔离，禁止按人格复制两份同类组件。
4. **双人格信息分流（抠抠 / 酷酷）**：
   - 凡涉及待审计数、状态提醒与业务文案，运维侧（酷酷：`ops_shell` / `L3`）与宠物侧（抠抠：`social_promo` / `social_reply` / `L2` 及草稿）必须各自成行、各自措辞、各自色阶，禁止把两侧混报成一个总数；非 L3/运维场景禁止使用「高危」字样与 `danger` 红色警示。

---

## 3. 超标文件存量豁免名单（只许减，不许无节制膨胀）

以下历史文件在纪律落地时已超过 350 行，纳入存量豁免名单。对名单内文件执行**只许减、单次提交净增 ≤ +30 行**硬规则；若某需求改动超出 `+30` 行，必须先按第 1 节目录规范抽出子组件或 `lib/` 纯函数后再接线。

| 豁免文件 | 登记基线行数 | 治理目标 |
| --- | ---: | --- |
| `apps/ui/src/components/ChatView.tsx` | 2108 | 按消息流 / Composer / 会话抽屉逐步拆入 `components/chat/` |
| `apps/ui/src/components/SettingsView.tsx` | 1589 | 按模型凭证 / 路由 / 外观 / 安全逐步拆入 `components/settings/` |
| `apps/ui/src/index.css` | 1087 | 冻结业务类新增，仅调 token 与修 bug / 去重 |
| `apps/ui/src/App.tsx` | 1084 | 仅做顶层壳与路由装配，业务逻辑下沉 `lib/` |
| `apps/ui/src/components/VaultPetView.tsx` | 963 | 拆分记忆列表 / 文档抽屉 / 备份恢复子组件 |
| `apps/ui/src/components/PetView.tsx` | 835 | 按社媒营业 / 草稿审核 / 外观入口拆入 `components/pet/` |
| `apps/ui/src/components/OpsView.tsx` | 797 | 按健康卡片 / 快照回滚 / 审计时间线拆入 `components/ops/` |
| `apps/ui/src/components/StateBackgroundPlayer.tsx` | 575 | 维持人格解耦，不再叠加业务逻辑 |
| `apps/ui/src/components/ApprovalsView.tsx` | 497 | 拆分 L3 命令卡与 L2 社媒预览卡 |

> 豁免名单随拆分达标（降至 ≤ 350 行）逐步移除，禁止向豁免名单新增条目。

---

## 4. 提交前可执行自检清单

每次修改 `apps/ui` 提交前须确认：

```bash
pnpm check:boundaries
pnpm --filter @my-agent/ui typecheck
pnpm --filter @my-agent/ui lint
pnpm --filter @my-agent/ui test
pnpm --filter @my-agent/ui build
```

1. 核查本次提交中豁免名单内任意文件的 `git diff --numstat` 净增行数是否 `≤ +30`。
2. 核查新建组件 `≤ 350` 行、新建 `lib/*.ts` `≤ 250` 行、是否落位至对应领域子目录。
3. 核查 `git diff -- apps/ui/src/components` 无新增硬编码语义 hex、无新写 `transition-duration` / `cubic-bezier` 字面量、无 `scrollIntoView` / `behavior: 'smooth'`。
