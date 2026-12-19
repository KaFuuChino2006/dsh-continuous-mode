# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.17] - 2026-12-18

### 修复

- 自动任务让位于会话级持续模式：当 `dsh-continuous-mode` 持有该会话时，已有自动任务收束为 `paused`（`stopReason=continuous-mode`），不再重复催办，也不再登记第二个自动任务。手动任务和独立使用的可靠性插件保持原行为。
- 自动任务在插话、完成度校验、重启恢复与停滞唤醒前继续复核原生 Goal；已完成、暂停、解除武装、被替换或失联的 Goal 不会再次触发自动续跑。

## [0.4.16] - 2026-12-15

### 修复

- 自动任务严格绑定存活且待续跑的原生 Goal，热重载时收束已唤醒过的陈旧自动任务；手动任务不受影响。

## [0.4.15] - 2026-12-15

### 新增

- 完成度校验支持 `pass` / `blocking` / `advisory` 三态结果；`advisory` 仅表示可选打磨建议，默认静默结案、不向主 agent 插话，`blocking` 仍直接 `steer` 继续修复，并兼容旧版 `{ done, reason }` 输出。
- 新增 `verifyAdvisorySilent` 配置（默认开启）与设置页「静默可选建议」开关；关闭后可恢复对建议项严格插话。

### 修复

- 热重载时释放 `/task-reliability/api` 根路由并清理残留前缀，避免重复注册失败。
- 记录静默建议事件时保留任务、原因和校验次数，但不增加自动继续轮数。
- 修复自动跟踪的任务结束（done / failed / 暂停）后，每个会话 idle 都重新登记新任务、重新催办同一 goal 的问题：自动任务记录 `goalId`，仅跟踪 `active + armed` 的 goal；同一 goal 的终态任务不再重建，稍后创建的新 goal 仍可正常跟踪。

## [0.4.14] - 2026-12-13

### 变更

- fix(host-compat): client 设置分区改等 slots 服务就绪（0.3.0 首屏顺序）
- fix(host-compat): 适配 DSH 0.3.0-rc.1（设置席位 / 常驻 root / 路由鉴权）
- chore(release): bump 12 个插件 patch 版本（icon + locale 批次）
- docs: 12 个插件补齐 icon + locale 的 README 与 CHANGELOG
- feat(icons): 插件图标改为多色方案（对齐官方 dsh-context 造型）
- docs: 6 个插件的 README 对齐当前实现
- fix(pack): files 里的 locale 用目录而非 glob，并加显示面门禁
- feat: 插件补 icon + locale，插件列表页显示图标与中文介绍
- test: 清理无效测试——空测试体改真用例 + 删 84 条源码文本镜像断言 (#537)

## [0.4.13] - 2026-12-04

### 变更

- **插件列表页改为显示多色图标与中文名称 / 中文介绍**：新增 `icon.svg` 与 `locale/{zh,en}.json`，并在 `package.json` 声明 `icon`、`exports["./locale/*.json"]` 与 `files` —— 宿主按这两者渲染插件列表的图标与本地化名称 / 介绍（此前列表里只有包名与英文描述）。图标为透明底多色实心符号，配色对齐官方 `dsh-context`（外框 + 内部彩色内容块），30px 行尺寸下仍可辨识。
- docs: 12 个插件补齐 icon + locale 的 README 与 CHANGELOG
- docs: 6 个插件的 README 对齐当前实现
- fix(pack): files 里的 locale 用目录而非 glob，并加显示面门禁
- test: 清理无效测试——空测试体改真用例 + 删 84 条源码文本镜像断言 (#537)

## [0.4.12] - 2026-11-08

### 变更
