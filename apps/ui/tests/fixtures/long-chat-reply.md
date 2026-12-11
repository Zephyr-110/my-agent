# 桌面聊天验收记录

本次巡检核对聊天历史、桌面布局和附件预览。记录中的表格可用于核对多列内容能否在同一气泡内阅读，代码块提供可重复的滚动范围。

## [复核步骤](/settings?section=routes)

10. 先阅读会话说明，确认标题和正文层级清晰。

11. 展开下方气泡内的截图。

    ![巡检截图](/pet-avatar.png)

12. 返回对话，继续阅读明细表和日志。

## 多列巡检明细

| 编号 | 位置 | 项目 | 实际结果 | 检查方式 | 记录 |
| --- | --- | --- | --- | --- | --- |
| 01 | 会话 | 历史列表 | 可读 | 桌面 | 正常 |
| 02 | 会话 | 新消息 | 可读 | 桌面 | 正常 |
| 03 | 会话 | 小窗口 | 可读 | 桌面 | 正常 |
| 04 | 文本 | 主标题 | 可读 | 标题 | 正常 |
| 05 | 文本 | 次标题 | 可读 | 标题 | 正常 |
| 06 | 文本 | 正文 | 可读 | 段落 | 正常 |
| 07 | 文本 | 引用 | 可读 | 段落 | 正常 |
| 08 | 列表 | 编号 | 连续 | 列表 | 正常 |
| 09 | 列表 | 图片 | 可放大 | 鼠标 | 正常 |
| 10 | 列表 | 嵌套内容 | 对齐 | 列表 | 正常 |
| 11 | 表格 | 第一行 | 可读 | 滚轮 | 正常 |
| 12 | 表格 | 中间行 | 可读 | 滚轮 | 正常 |
| 13 | 表格 | 最后一行 | 可读 | 滚轮 | 正常 |
| 14 | 表格 | 第一列 | 可读 | 横向 | 正常 |
| 15 | 表格 | 最后一列 | 可读 | 横向 | 正常 |
| 16 | 日志 | 开头 | 可读 | 滚轮 | 正常 |
| 17 | 日志 | 中段 | 可读 | 滚轮 | 正常 |
| 18 | 日志 | 末尾 | 可读 | 滚轮 | 正常 |

## 记录片段

```text
01 session selected
02 history loaded
03 heading rendered
04 body rendered
05 list opened
06 list item read
07 list image loaded
08 list image opened
09 list image closed
10 list completed
11 table opened
12 table first row
13 table middle row
14 table final row
15 log opened
16 log first line
17 log middle line
18 log final line
19 viewport restored
20 inspection completed
```

## 后续记录

按顺序复核编号列表、截图、表格和日志后，回到外层会话继续翻阅上下文。长回复结束的位置仍须能够自然过渡到下一条消息。
