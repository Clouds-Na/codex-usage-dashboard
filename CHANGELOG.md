# 更新日志

## [v2.1.0](https://github.com/Clouds-Na/codex-usage-dashboard/releases/tag/v2.1.0) · 2026-12-16

### 新增功能

- **跨会话缓存命中率**　「本机全部会话」现在分别显示今日和累计缓存命中率。悬停或用 Tab 键选中标签，即可查看命中量与总输入量。缺少明细或没有输入时显示「—」。
- **年度 Token 热力图**　按月排列 12 行，按日期排列 31 列，用五档绿色展示每日用量。可切换年份、查看活跃天数，悬停或点击日期可查看精确用量。热力图与累计统计共用起始日期。
- **浅色与深色主题**　点击右上角的日月开关，滑块、图标和页面配色同步过渡。主题偏好保存在本机，跨会话生效。按住 Shift 点击开关可恢复「跟随 Codex」。

### 升级说明

从 v2.0.0 升级会保留已入账的用量和统计起始日期，无需迁移数据库或安装新依赖。更新原先注册的本地插件源后，在 PowerShell 中运行以下命令。

```powershell
codex plugin add usage-dashboard@local-usage --json
```

确认输出版本为 `2.1.0`，然后完全退出并重新打开 Codex。

[下载源码 ZIP](https://github.com/Clouds-Na/codex-usage-dashboard/archive/refs/tags/v2.1.0.zip) · [界面预览与安装指南](https://github.com/Clouds-Na/codex-usage-dashboard/blob/v2.1.0/README.md) · [对比 v2.0.0 与 v2.1.0](https://github.com/Clouds-Na/codex-usage-dashboard/compare/v2.0.0...v2.1.0)
