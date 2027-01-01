# dsh-continuous-mode

**中文优先** · [English summary](#english-summary)

DeepSeek Harness 的 GPT 风格「持续模式 / 持续质量模式」插件。它把**模型入口、推理强度与持续开关**整合进同一个原生模型菜单：平时是普通的推理强度滑杆和一个独立的 `∞` 按钮；点下 `∞`，按钮融进轨道，轨道才展开成可以来回拖动的星云水晶管。

持续模式默认只由你手动开启，也可以按需打开「允许 AI 自主选择」。开启后由 **AI 自己判断任务是否值得持续投入，并亲自撰写原生 Goal**；普通闲聊、澄清和轻度追问不会被逐句变成目标。执行阶段会提高当前会话的推理强度并联动原生智能体团队协作；工作完成后，必须经过**全新上下文的独立 reviewer 盲审**。reviewer 可在只读沙盒里检查真实产物、日志并运行不写入文件的验证；需要写入的构建或测试不会被偷偷执行，而是明确报告为验证边界。它把具体缺陷与可选的改进、创新建议分开交付；只有实质缺陷阻止通过。

![持续模式开关的四种状态](preview.png)

## 安装

要求 DeepSeek Harness `0.4.0-alpha.1` 或更新版本。旧版 DSH Desktop `0.3.0-rc.4` 请继续使用 `v1.13.2`。插件没有第三方运行时依赖，也没有安装脚本。

`v1.15.0` 已在实际安装并运行的 Windows 版 DSH Desktop `0.4.1-alpha.2` 上复验：模型菜单中的星云水晶管、强度拖动和「暂停」按钮正常显示，宿主加载与状态路由无回归。npm 当前 `latest` / `next` 标签指向 `0.4.0-rc.2`，它也落在同一兼容范围内；`0.4.1-alpha.2` 是该阶段的后续预览线。宿主加载、隔离启动与状态路由继续沿用 `0.4.0-alpha.1` 起验证过的契约。界面仍使用 DSH 原生模型菜单插槽，不依赖旧版固定菜单位置。

```sh
dsh plugin add github:KaFuuChino2006/dsh-continuous-mode
```

也可以从 [GitHub Releases](https://github.com/KaFuuChino2006/dsh-continuous-mode/releases) 下载带版本号的 `dsh-continuous-mode-<版本>.tgz`，例如 [v1.15.0](https://github.com/KaFuuChino2006/dsh-continuous-mode/releases/download/v1.15.0/dsh-continuous-mode-1.15.0.tgz)。安装后刷新或重新打开 DSH 桌面端，在输入框的模型菜单中使用；插件设置位于 **设置 → 插件 → dsh-continuous-mode**。

## 更新

插件不会自行覆盖本机文件。已经安装的用户更新到最新 `main`：

```sh
dsh plugin --profile desktop update dsh-continuous-mode
```

Web / CLI 用户把 `desktop` 换成实际使用的 profile 名称，例如 `web`。更新完成后完全退出并重新打开 DSH（Web / CLI 重启对应的 `dsh web` 进程）。只安装主插件即可获得本次界面简化；随 Release 附带的 `dsh-task-reliability-<版本>.tgz` 是配套可靠性补丁的独立打包，不参与主插件的自动更新。

如果 GitHub 源的旧版本没有随 `update` 前进，可以先卸载再重新安装：

```sh
dsh plugin --profile desktop remove dsh-continuous-mode
dsh plugin --profile desktop add github:KaFuuChino2006/dsh-continuous-mode
```

也可以在 [Releases](https://github.com/KaFuuChino2006/dsh-continuous-mode/releases) 下载指定版本的 `dsh-continuous-mode-<版本>.tgz` 后，用 `dsh plugin --profile desktop add <本地 tgz 路径或下载地址>` 安装。更新后打开模型菜单并开启持续模式：旧版下方的阶段、耗时、审查与配套诊断面板已移除，开启状态下只显示「暂停」或「继续」按钮。

## 界面与操作

- **普通状态（未持续）**：菜单显示普通的推理强度滑杆，包含最低档 `Off`（中文界面为「关闭思考」）以及右侧独立的圆形 `∞` 按钮。滑杆有离散强度刻度，可以实时左右拖动，松手吸附并应用档位；方向键、Home、End 也可操作。未点 `∞` 之前，不会出现星云玻璃管。
- **点击 `∞` 开启持续**：按钮融进轨道，轨道展开成深紫水晶管，白色 `∞` 拇指滑到最右端。玻璃管使用与宣传片同源的实时 Canvas 场景：两群星尘反向漂移并闪烁，间有柔光云团、十字星芒和一束缓慢扫过的高光。
- **从玻璃管退出**：按住右端 `∞` 拇指向左拖。拖动时旋钮即时跟手；越过持续阈值后，星云与玻璃立即隐去，实时预览普通蓝色强度滑杆，松手才应用预览的普通档位并恢复独立 `∞` 按钮。拖回最右端则恢复水晶管并保持持续；键盘在持续态按左方向键也能退出到最高普通档。
- **实时与回滚**：指针移动只改变预览，松手才提交。指针取消或捕获意外丢失时只回滚，不提交。开启或关闭期间重复点击、旧握手响应、跨会话轮询都会被忽略。
- **原生模型菜单整合**：插件会折叠原生重复的「推理等级」行，关闭菜单后恢复原界面；输入框仍显示当前模型与状态标识。

## 持续模式的工作方式

### 1. 默认仅手动开启，AI 自主启用需要你授权

默认情况下，只有你能在模型菜单点击 `∞` 或在输入框拖动开启。到 **设置 → 插件 → dsh-continuous-mode** 打开 **「允许 AI 自主选择」**（配置项 `autoEnable`，默认关闭，修改即时生效）后，AI 才会在复杂任务中出现 `continuous_mode_enable` 工具，并能用自己撰写的成果目标一次性开启持续模式、创建原生 Goal。

- 简单问答、翻译、润色、小改、一次性查询不会自动开启。
- 你手动 OFF 后，当前会话会记下停用偏好，AI 不能在该会话再次自动开启；手动重新打开会清除这项偏好。
- 阻塞、用户中止、外部暂停、替换或删除 Goal 都按停止处理；一轮工作自然完成不算拒绝，下次遇到新的复杂任务仍可按需开启。

### 2. 目标由 AI 自己设定和维护

- 手动打开后先进入「等待 AI 理解任务并设定目标」，不会把你之后的每一句话直接转换成 Goal。
- AI 判断是实质任务时自行撰写目标并调用 `create_goal`；闲聊、澄清、轻度追问只正常回答，开关保持待机。
- 只有 AI 主动调用 `update_goal` 编辑目标才算真正调整；原生自动轮次不会重建或覆盖目标。
- 提醒：模型若在持续开启前已经调用过原生 `create_goal`，原生层可能提示该 Goal 已存在；插件会接管现有 Goal，不会替代你修改目标。

### 3. 深度工作阶段

执行阶段把当前会话的推理强度提升到该模型支持的最高档（例如 `max`），不修改全局默认；同时联动 DSH 原生 **智能体团队协作**。系统要求 AI 先建立验收标准，再追根因、覆盖边界、实际修改并立即验证；「能运行」只是检查点，不是完成理由。

### 4. 全新独立盲审：真实复验，也提供改进与创新建议

工作 Goal 完成后，插件不再让同一个 AI 自己给自己打满分，也不会再启动旧式的「同会话复查 Goal」。正确流程是：

1. 插件通过 DSH 原生 Agent 工厂创建一个**全新上下文**的 reviewer，继承主会话的模型与预设，并给它一个全新的只读临时目录。发布前就在 reviewer 会话里写入合法的 `subagent/descriptor`（v3、`one-shot`）、`sandbox/mode = read-only` 与 `approval/policy = never`；任何登记或策略写入失败都直接关闭，不降级成可写或等待审批的会话。父会话同时登记 `subagent/catalog`，并把 reviewer 标题固定为「独立质量复核」，所以 DSH 的「子智能体」面板能列出并正常打开它。
2. reviewer 保留读取、检索、看图与受限的 `pwsh` / `bash` 只读检查能力；它不能写入原始工作区、临时目录或构建缓存，也不能申请提权。直接编辑文件、桌面控制、委派、修改 Goal 或团队状态仍被禁用，审批请求会按 `never` 确定性拒绝。真实产物、日志和非修改性检查仍是有效证据；需要写入文件的构建、测试或安装会明确记为只读策略下的验证限制。
3. reviewer 返回结构化 JSON：`verdict`、`summary`、`issues`、`evidence`，以及独立的 `improvements` 和 `innovations`。改进建议描述用户可见的打磨机会；创新提案描述贴合原目标的新能力、交互或做法，并说明观察依据、收益、落地方式与成本/风险。建议即使存在也不会把 `pass` 变成 `revise`，没有好点子时允许留空。
4. 只有 `pass`、`evidence` 非空、`issues` 为空并且这一轮 reviewer 正常完成，才算通过；只在较早输出里写过 PASS、随后报错或被取消的轮次不算。
5. `pass` 且期间没有新的用户反馈时，持续模式关闭并恢复原推理档位与团队状态；插件会立即把 reviewer 的最终裁决、关键证据和可选建议交还主 Agent，让它在原对话中写出面向用户的最终报告，而不是让界面停在「等待独立复核」。这些建议只是报告素材，不会开启整改 Goal、继续修改或追加复核轮次，也不会写入磁盘账本。
6. `revise` 会由插件创建一个独立的原生「复核整改」Goal，把阻塞问题和证据交给执行阶段修复；同份报告里的可选建议会明确标注为「不是未通过理由」，由执行 Agent 权衡顺手落实或说明取舍，不得为了清空建议而扩大范围。整改完成后必须由**新的** reviewer 重新盲审。
7. `blocked`、无效裁决、reviewer 不可用、创建 reviewer 失败或超时、工具策略/沙箱策略记录失败，以及整改次数/时长预算耗尽，全部按 fail-closed 安全关闭，不会偷偷回退到旧式同会话自审或未隔离执行。终止时主 Agent 同样会收到结果或失败原因并向用户说明未解决项；你主动取消、暂停或在复核中关闭开关则只停止，不额外插话。
8. 盲审请求返回无效裁决、提前结束或超时时，重试会复用同一个已登记、已有固定标题的 reviewer 会话，不重复新建子会话；最终通过或失败后释放它，并归档该 reviewer、删除只读临时目录，避免列表与日志无限累积。
9. 盲审期间你发来的新反馈不会丢：它会被保存并强制转入整改，避免 reviewer 基于旧版本误放行。
10. 插件不支持原生盲审所需能力时会拒绝开启；旧版持久化记录也会自动强制升级到盲审模式。重启后如果发现已落盘的整改意图缺少草稿，则安全关闭，而不是重审旧成果。

### 5. 停止、恢复与隐私

- **手动停止优先**：关闭开关、用户暂停/中止、阻塞、模型报错、Token 上限或异常轮次都会停止后续自动轮次。原生暂停可能终止当前正在运行的轮次。
- **推理强度恢复**：关闭或最终通过时恢复开启前的档位，包括原来的 `Off` /「关闭思考」。模型本身已是最高档或没有更高档时保持不动。
- **团队协作归属**：开启持续模式时会把当前根会话的团队协作打开。若原本就是开启状态，关闭后保持开启；只有协作是插件代为打开时才在关闭时恢复为关闭。进行中被手动关掉会被重新开启并记录归属；恢复失败会持久化待恢复记录，稍后重试；重启时尚未加载的会话也会在之后懒加载时补做恢复。
- **一个暂停按钮**：持续模式开启时，模型菜单只保留一个「暂停」按钮；暂停后按钮变为「继续」，点击即可重新唤醒同一个原生 Goal。关闭持续模式后按钮隐藏，不在界面上显示其他诊断信息或额外操作。
- **状态接口保持完整**：界面保持简洁，但 `status` 接口仍返回阶段、整改轮次、独立审查结论、证据、失败次数、`improvements`、`innovations`，并附带只读的任务可靠性联动诊断（按 15 秒缓存）。reviewer 的完整草稿、原始输出与建议列表只留在当前进程内存中；临时验证目录用完即清理。
- **本地状态最小化**：状态保存在 `$DSH_HOME/continuous-mode/state.json`，只保存会话 ID、Goal ID、阶段、自动开启标记、归属与恢复元数据、摘要与必要的原推理档位等，不保存完整对话、原始目标正文或 reviewer 草稿。整改/复核草稿只留在内存中。

## 视觉与交互细节

- 普通滑杆使用蓝灰填充和离散小圆点表示推理强度；持续态的星云水晶管与普通滑杆是两套清晰状态，不会在没有点击 `∞` 时显示玻璃管。
- Canvas 星云场景按设备像素比高清重绘，至少以 2× 内部分辨率渲染：六段紫色玻璃体渐变、宽幅内打光、9 团双向漂移柔光云、58 颗反向流动并闪烁的星尘（含远近层次与 5 颗十字星芒）、缓慢横扫的液态高光和连续的顶部镜面细线/底部体积暗部。
- 整幅场景是无缝的单一胶囊，不依赖 CSS 模糊、混合模式或亮度滤镜，不会出现内部暗色竖缝；低动态偏好（`prefers-reduced-motion`）时停在稳定的一帧。
- 切换有按钮消融、轨道展开和拇指轻微弹性吸附；真正拖动时取消弹性过渡，旋钮即时跟手。浅色、深色模式以及 `prefers-reduced-motion` 都有对应样式。

## 文件

- `index.js` — 服务端：状态账本、原生 Goal 接管、按需自动启用、推理强度提升/恢复、Agent Teams 联动/恢复、失败即关闭的隔离复验盲审门、沙箱策略钉定、证据与可选改进/创新校验、整改重试退避与安全恢复。
- `client.js` — 浏览器端：原生模型菜单内的一体化强度滑杆、`∞` 开启按钮、Canvas 星云水晶管、实时拖动预览与菜单重复行折叠。
- `cordis.patch.yml` — DSH bundle 补丁。
- `preview.png` — 普通档、刚开启、持续工作、独立打磨四种状态预览。
- `test/` — 盲审门契约回归测试（含只读临时目录、策略钉定、子会话登记与固定标题、失败复用同一 reviewer、结束归档清理、建议不阻塞与终局结果直送主 Agent）、客户端样式回归测试、完成度结论解析、任务可靠性 Goal 守卫、持续模式归属与自动跟踪幂等性回归测试、发布清单兼容性检查；当前共 53 项。`package.json` 中的版本为 `1.15.0`。
- `contrib/dsh-task-reliability/` — 配套任务可靠性插件 `dsh-task-reliability@0.4.17` 的 MIT 源码与本地补丁：自动任务严格跟随一个存活的原生 Goal；在插话、完成度校验、重启恢复、停滞唤醒前都会复核 Goal，已完成则结案，已暂停、解除武装、被替换或失联则停止任务且不唤醒，热重载也会收束已唤醒过的陈旧活动任务。**当持续模式拥有当前会话时，可靠性插件的自动跟踪会主动让路**：已有自动任务收束为 `paused`（`stopReason=continuous-mode`），不再重复插话，也不再登记第二个自动任务；手动任务和独立使用不受影响。完成度校验区分 `pass` / `blocking` / `advisory`，只有阻塞项通过 `agent.steer(...)` 直接插话，可选打磨建议默认静默结案（可在设置关闭「静默可选建议」恢复严格提示）；自动跟踪按 `goalId` 幂等，并修复插件热重载时 `/task-reliability/api` 重复注册。可用 `npm pack ./contrib/dsh-task-reliability` 打包后在 DSH 中安装。

## 开发检查

```sh
node --check index.js
node --test test/*.test.mjs
```

## English summary

**English** · A Chinese-first, GPT-style persistent quality mode for DeepSeek Harness. Version 1.15.0 supports DSH Desktop 0.4.0-alpha.1 and later; use 1.13.2 on 0.3.0-rc.4. The released build was rechecked on the installed, running Windows 0.4.1-alpha.2: the model-menu starfield tube, strength drag and Pause button render correctly, with host loading and the state route intact. npm's current latest / next tag, 0.4.0-rc.2, is in the same compatibility range. Host loading, isolated startup and the state route were first verified on 0.4.0-alpha.1, and the native model, Goal, Agent Teams, reviewer registration and history-archive contracts were rechecked against that release. The model menu keeps a normal draggable reasoning-strength slider and a separate `∞` button; only clicking `∞` turns it into the animated starfield crystal tube. Persistent mode is manual by default, with an opt-in **AI autonomy** setting. The AI authors its own native goal for substantive work instead of converting every message into one, raises the session's reasoning effort, and links native Agent Teams. Completion must pass a fresh-context native reviewer with non-empty evidence. Each reviewer is registered in the parent catalog with a version-3 `one-shot` descriptor, a fixed title, `read-only` sandbox mode, and approvals pinned to `never` before its first turn. It can inspect artifacts and run non-mutating checks against the original workspace; checks requiring writes are reported as limitations instead of bypassing confinement. Failed attempts reuse the same registered reviewer, and terminal or timed-out runs release it, archive it, and remove its scratch directory. Its report separates blocking `issues` from non-blocking, evidence-grounded `improvements` and `innovations` with benefit, approach, and cost/risk. Advisory ideas never turn PASS into rework; revisions create bounded rework goals and require a new review. Every terminal review outcome is sent back to the parent agent so it can deliver a user-facing final report or explain the unresolved failure; a user-initiated cancellation stays silent. Missing reviewer capability or confinement policy, sandbox failures, malformed verdicts, timeouts, or restrictions fail closed. State stores recovery metadata, not full chat or reviewer drafts; scratch directories are removed after review.

```sh
dsh plugin add github:KaFuuChino2006/dsh-continuous-mode
```

Prebuilt tarball: [latest release](https://github.com/KaFuuChino2006/dsh-continuous-mode/releases/latest/download/dsh-continuous-mode.tgz). License: MIT.
