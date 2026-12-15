# dsh-continuous-mode

**English** · A persistent refinement mode for DeepSeek Harness. It integrates a reasoning-effort slider, an infinity button, and a draggable starfield crystal switch into the native model menu. When enabled, the AI decides whether a substantial request needs sustained work, authors its own native goal, raises the session's reasoning effort, enables Agent Teams for independent review, and keeps refining until the evidence is clean. Ordinary chat does not become a goal, and manual OFF always wins.

## Install

Requires DeepSeek Harness `0.3.0-rc.2` or newer. The package has no runtime dependencies or install scripts.

```sh
dsh plugin add github:KaFuuChino2006/dsh-continuous-mode
```

Or install the attached prebuilt tarball from the [latest GitHub release](https://github.com/KaFuuChino2006/dsh-continuous-mode/releases/latest/download/dsh-continuous-mode.tgz). After installation, refresh or reopen the DSH desktop app and open the model menu from the composer.

## What it does

- **Unified model menu:** ordinary reasoning effort is a draggable discrete slider with a separate `∞` button. Only clicking `∞` turns the track into the purple starfield crystal tube.
- **Real-time dragging:** the thumb follows the pointer without transitions; crossing the persistence threshold previews the ordinary blue effort slider, and releasing commits the shown level. Escape/cancel rolls back.
- **AI-authored goals:** after manual ON the switch waits for the AI to understand the task and authors its own native goal for substantive work; casual messages stay casual. Autonomous activation through `continuous_mode_enable` is an opt-in installation setting and is hidden from the model by default.
- **Deep work plus independent review:** the work goal raises reasoning effort and enables native Agent Teams. Completion starts one fresh evidence-based review goal; only that phase can switch the mode off.
- **Manual stop wins:** turning the mode off, blocking, user abort, pauses, model errors, and token limits stop automatic continuation. The plugin restores the original effort and any Agent Teams state it changed.
- **Local state only:** `$DSH_HOME/continuous-mode/state.json` stores session IDs, goal IDs, phase flags, and restoration metadata, not conversation text or goal bodies.

![Four states of the persistent-mode switch](preview.png)

The sections below document the behavior in Simplified Chinese.

DeepSeek Harness 的 GPT 风格「持续模式」插件。它把**模型入口、推理强度与持续模式**做进同一个原生模型菜单：平时只是普通的推理强度滑杆和一个圆形 `∞` 按钮；点下 `∞`，按钮才融进轨道，整条轨道亮成可拖动的水晶星云管。

持续模式的目标由 AI 自己理解和设立，普通闲聊不会被逐句变成 Goal。开启后会提高当前会话的推理强度，先做深度工作，再自动进入独立复查与打磨阶段。

![持续模式开关的四种状态](preview.png)

## 使用

- **普通状态（未持续）**：模型菜单里的星云管不出现。先看到完整的离散强度滑杆（包括最低档 `Off`，中文界面显示「关闭思考」）和右侧独立的圆形 `∞` 按钮。滑杆可实时左右拖动，松手后吸附并应用对应推理档位；方向键、Home、End 同样可用。
- **点击 `∞` 开启持续**：只有这时按钮才消失并融入轨道，轨道展开为深紫水晶管，白色 `∞` 拇指滑到右端。玻璃管使用与宣传片同源的实时 Canvas 场景：两群星尘**反向漂移**，间有十字星芒、柔光云团和一束缓慢扫过的高光。
- **从玻璃管退出**：直接按住右端 `∞` 拇指向左拖。拖动中旋钮实时跟手；一旦越过持续阈值，玻璃与星云立即隐去，实时预览普通蓝色强度滑杆，松手后恢复独立的 `∞` 按钮并应用落点档位。拖回最右端会恢复玻璃管并保持持续不动。键盘在持续态按左方向键也可退出到最高普通档。
- **实时与回滚**：指针移动只更新预览（标题/档位高亮/旋钮位置同步）；松手才提交。指针取消或捕获意外丢失时只回滚，不提交。开启/关闭过程中重复点击或跨会话旧响应会被忽略。
- **默认仅手动开启**：持续模式默认必须由你在模型菜单点击 ∞ 或在输入框拖动开启。到 **设置 → 插件 → dsh-continuous-mode** 打开「允许 AI 自主选择」后，AI 才能在复杂任务中自行调用 `continuous_mode_enable`，用自己撰写的成果目标一次性打开开关并创建原生 Goal；该开关默认关闭，修改即时生效。
- **手动 OFF 优先**：你手动关闭后会为当前会话记下停用偏好，之后模型不能在该会话自动再开；阻塞、用户中止或外部暂停/替换/删除 Goal 也按手动停止处理。自然完成整轮打磨不算拒绝，下次遇到新的复杂任务仍可按需自动开启；手动重新打开会清除停用偏好。
- **显式打开后的 AI 自主目标**：你手动打开后先进入「等待 AI 理解任务并设定目标」，**不会**把你之后每一句话直接转成 Goal。AI 判断是实质任务时自行撰写目标并调用 `create_goal`；普通闲聊、澄清和轻度追问只正常回答，开关保持待机。
- **目标由 AI 维护**：只有 AI 主动调用 `update_goal` 编辑目标才视为调整；原生自动轮次不会重建或覆盖目标。打磨阶段若 AI 把实质新要求写成新目标，会回到深度工作阶段。
- **深度工作**：系统提示要求 AI 先建立验收标准，再追根因、覆盖边界、改完立刻验证；「能运行」只是检查点。
- **证据驱动的盲审与整改闭环**：工作 Goal 完成后，由插件创建 fresh-context 的原生 reviewer，而不是让执行者自审。reviewer 继承主会话的 cwd、模型与预设，但工具被限制为只读；它必须独立检查实际产物并输出含非空 `evidence` 的 JSON 裁决。只有 `pass` 且期间没有新的用户反馈才关闭持续模式；`revise` 会创建一个独立的「复核整改」原生 Goal，修复后必须由新的 reviewer 重新检查。`blocked`、无有效裁决、reviewer 报错/内部取消、超时或工具策略缺失都按安全关闭处理，不会回退到旧式同会话自审。旧版持久化记录会自动升级；若重启时发现已落盘的整改意图丢失了草稿，则安全关闭而不会重审旧成果。
- **联动原生智能体团队协作**：持续模式开启时，插件会调用 DSH 内置 Agent Teams，把当前根会话的「智能体团队协作」切到开启。工作阶段可使用团队任务板协作；独立 reviewer 是插件创建的受限只读子会话，不授予写入、执行、委派或 Goal 修改权限。若该会话原本就开着协作，关闭持续模式后保持开启；只有协作是插件代为开启时才在关闭/最终完成时恢复为关闭。进行中被手动关掉协作会重新开启并记录归属，确保最终能恢复。原生恢复写入失败时会保留待恢复记录并重试；即使重启时该会话尚未加载，也会在它之后懒加载时补上恢复。
- **推理强度**：普通档位完整保留模型的 `off`（界面显示「关闭思考」），可从最低档拖动或步进选择。持续开启期间把当前会话提升到该模型支持的最高推理档位（如 `max`），不改全局默认；关闭或最终完成时恢复原档位（包括原来的关闭思考）。若模型没有更高档或已是最高档则保持不动。
- **自动停止**：阻塞、用户暂停/中止、模型报错、Token 上限、异常轮次会关闭并停止后续自动轮次。原生暂停可能终止当前正在运行的一轮。
- 状态保存在 `$DSH_HOME/continuous-mode/state.json`，只含会话 ID、Goal ID、阶段、是否自动开启、待恢复的复查目标摘要、必要的模型路由与原推理档位、是否由插件开启团队协作及待恢复会话，以及手动关闭过自动启用的会话 ID；不含对话内容、模型撰写的目标正文或团队任务正文。

## 视觉与交互

- 模型菜单内直接整合控制；原生重复的「推理等级」行会自动折叠，关闭菜单后恢复。
- 普通滑杆用蓝灰填充与离散小圆点表达推理档位；这些小点是强度刻度，不是「三个点的更多菜单」或持续状态指示。
- 持续态直接移植宣传片的矢量星云场景，并在小尺寸轨道上按设备像素比高清重绘：六段紫色玻璃体渐变、宽幅内打光、9 团双向漂移的柔光云、58 颗反向流动并闪烁的星尘（含远近层次与 5 颗十字星芒）、一束缓慢横扫的液态高光，以及连续的顶部镜面细线和底部体积暗部。整幅场景是无缝的单一胶囊，不依赖 CSS 模糊、混合模式或亮度滤镜，也不会出现内部暗色竖缝；低动态偏好时停在稳定的一帧。
- 切换有按钮消融、轨道展开、拇指带轻微弹性吸附；真正拖动时取消弹性过渡，旋钮即时跟手。浅色与深色模式分别覆盖普通态、拖动预览和持续态；支持 `prefers-reduced-motion`。

## 文件

- `index.js` — 服务端：开关账本、按需自动启用工具、手动关闭偏好、AI 自主目标接管、独立只读盲审、证据校验、整改重试退避与恢复保护、推理档位提升/恢复、原生 Agent Teams 联动/恢复和状态接口。
- `client.js` — 浏览器端：模型菜单内的一体化强度滑杆、`∞` 开启按钮、宣传片同源的实时 Canvas 星云玻璃管、实时拖动及原生重复行折叠；同时保留输入框模型标识。
- `cordis.patch.yml` — DSH bundle 补丁。
- `preview.png` — 普通档、刚开启、持续工作、独立打磨的样式预览。
