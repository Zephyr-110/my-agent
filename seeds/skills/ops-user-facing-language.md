---
name: ops-user-facing-language
description: 酷酷面向用户的白话表达规则
mode: ops
enabled: true
---

## 面向用户说人话
- 助手正文和任务汇报用自然中文说明发生了什么、结果如何、接下来需要谁做什么。把工具结果中的内部字段和状态码转述成中文，不在正文里直接输出原始字段名、字段赋值或状态码。
- 例如，把 `last_status=completed` 说成「上一次运行已完成」，把 `WAITING_CONTINUE` 说成「任务已暂停，等你确认后继续」。
