# Baseware 设计理念与能力契约

Baseware 是 Gludens 的**跨设备集成与兼容层**：负责连接硬件桥接、摄像头/传感器、桌面后端、模拟器或 MCP 端点、发布统一的能力目录、仲裁设备控制权（`epoch`）、执行输入与采集，并将每一次调用与设备事实持久化为可核查的日志。至于如何感知画面、组合动作、沉淀技能或评判任务成败，则完全交由上层 Workspace 代码与 Shiori 决定。

## 共用约定，保留设备语义

Baseware 以 CUA Driver 的原生工具契约为结构蓝本，在仓库内独立维护协议定义（见 [tool-contract.ts](../../../baseware/src/tool-contract.ts) 与 [contracts.ts](../../../baseware/src/contracts.ts)）：

- **结构统一**：每项能力（`Controller`）均由 `name`、`description`、`inputSchema` 以及可选的 `outputSchema`、`annotations`、`_meta` 描述；调用入参统一为 JSON 对象，原生返回体统一遵循 MCP `CallToolResult`（含 `content`、`structuredContent`、`isError`）。
- **语义保真**：统一调用信封并不抹平硬件差异。CUA 桌面工具保留上游原名与参数结构；模拟器则声明各自的硬件能力——手柄时间表为 `pad.play`，触屏为 `touch.down / move / up`，双屏设备为 `screen.top.capture` 与 `screen.bottom.capture`。电脑鼠标不会伪装成模拟器触屏，模拟器按键也不会伪装成桌面键盘；所有坐标边界、按键枚举与时间单位均可从实时能力目录中直接查得。

```mermaid
flowchart LR
    W[Workspace 程序 / Gludens] --> C[CLI · TS/Python API · MCP]
    C --> B[Baseware：能力目录 + Viewport + 控制权仲裁 + 设备日志]
    B --> BR[内置浏览器 Adapter]
    BR --> BH[桌面端 BrowserHost UDS：browser-host.sock]
    B --> U[CUA Adapter]
    U --> N[原装 CUA Driver 子进程]
    B --> E[External Bridge Adapter]
    E --> H[模拟器原生 TCP Bridge]
```

## 三个边界

| 层级 | 核心职责 | 明确不做的事 |
| --- | --- | --- |
| **Driver** | 解析具体设备协议（TCP Bridge 或 stdio），声明真实可用能力，执行并释放底层输入，产出原始媒体字节与源序号。 | 不跨设备拼装杂糅能力，不解释目标内存或上层任务状态。 |
| **Baseware** | 聚合发布能力目录，按 JSON Schema 校验参数，管理 `epoch` 控制租约，关联调用与设备事件，通过 CLI / API / MCP 暴露一致入口。 | 不替工作区建立永久截图档案，不内置重试策略或 Agent Loop。 |
| **Workspace / Gludens** | 发现并组合能力，维护 `.ludens/timeline/` 感知历史，运行常驻感知/动作模型与 OMP 会话。 | 不绕过 Baseware 直接写模拟器控制状态。 |

## 调用与结果

能力目录由当前连接的 Driver 动态生成。执行 `baseware export`（或启动 Gludens Host）会将实时目录导出为工作区的 `baseware.json` 快照（契约见 [catalog.ts](../../../baseware/src/catalog.ts)）。

### 1. 三类调用入口

CLI、TS/Python API 与 MCP 接收完全一致的 JSON 参数对象（CLI 支持 `--args '<JSON>'` 或 `--file <path.json>`）：

```sh
# Baseware CLI 直接调用
baseware controller pad.play --args '{"inputs":[{"atMs":0,"durationMs":500,"state":{"LEFT":1}}],"wait":false}'

# 经 Gludens 统一入口调用（带 controller/ 命名空间前缀）
ludens-core controller controller/pad.status --args '{"actionId":"<returned-id>"}'
```

```python
from baseware import Client

res = Client().controller("screen.top.capture", {})
# res["result"] 为原生 CallToolResult（含内联 base64 媒体内容）；
# res["observations"][0]["contentIndex"] 指向对应内容块在 result["content"] 中的索引。
```

### 2. 返回信封（`ExecutionResult`）

TS/Python API 与 CLI 统一返回完整的 `ExecutionResult` 信封，而 MCP 接口则直接返回信封内的原生 `result`：

| 字段 | 类型与含义 |
| --- | --- |
| `id` | 本次设备调用的唯一执行 ID。 |
| `status` / `exitCode` | `"completed"`（`0`）、`"interrupted"`（`130`）或 `"failed"`（非零）。 |
| `actionId` | 当操作关联异步手柄动作（如 `pad.play / wait / status / cancel`）时，标识该动作实例。 |
| `readOnly` | 标识该次调用是否为不改变设备输入的只读查询。 |
| `timing` | `{clock, requestedAtMs, receivedAtMs}`，基于当前 Baseware 进程单调时钟。 |
| `observations` | 媒体观测元数据列表（含 `id`、`controllerId`、`mediaType`、`contentIndex`、`timing` 及可选 `sourceSequence`、`path`、`sha256`、`bytes`）。 |
| `result` | 原生 `ToolResult`（默认含完整媒体字节 `data`/`blob`，启用 `omitInlineMedia: true` 时改为引用字段 `path`/`sha256`/`bytes`，并含 `structuredContent` 与 `isError`）。 |
| `stdout` / `stderr` | 供终端阅读的简短文本摘要。 |

## 控制权独立于能力描述

- **`requiresControl` 与 `readOnlyHint` 正交**：`requiresControl` 是 Baseware 的执行门禁，而非工具 schema 的业务参数。一项能力可以既是只读查询（`readOnlyHint: true`，例如读取当前手柄合成状态 `pad.state`），同时又要求调用方持有有效控制 `epoch`（`requiresControl: true`）。未显式声明只读的 CUA 工具默认要求控制权。
- **租约持有与释放保护**：控制权由 Gludens Host 的持久连接申请并持有，单次 CLI / API / MCP 调用仅通过环境变量 `BASEWARE_EPOCH` 继承租约，绝不会因调用工具而自动夺取控制权。当租约到期、人工执行 `revoke` / `auto off` 或持有者断线时，Baseware 立即触发 Driver `release()`，包括仍在获取控制权的 Controller。获取和清理都有超时；若获取超时或清理失败，撤权后虽回到 `manual`，但会保持 `connected: false` 并拒绝后续控制租约申请。迟到的获取仅触发原 `epoch` 的补偿释放，不会恢复自动控制。
- **连接级幂等**：同一 Driver 下的多项 Controller 共享同一设备连接，`acquire(epoch)` 与 `release(epoch)` 在 Driver 层保持幂等，不会因能力拆分为多个工具而重复握手。

## 媒体、时间与日志

### 1. 有界媒体流缓冲与归档省略

- **有界媒体流缓冲（`ObservationStreamSpool`）**：面对高频 `continuous-perception` 采样调用（`omitInlineMedia: true`），Baseware 将原始媒体字节写入 `<dataDir>/stream/` 下的有界本地环形缓冲（若 Driver 已直接提供本地 `path` 则直接复用），在观测元数据中附上 `path`、`sha256` 与 `bytes`，并从跨进程 IPC 响应中剥离内联 Base64 `data`，供 Gludens 感知层按引用直接摄取原始字节与时空溯源。能力结果是否永久留档仍完全由工作区代码的 `@record` 与 `.ludens/timeline/` 决定。
- **日志载荷脱敏瘦身**：写入 Baseware 设备日志的 `execution.result` 会自动剥离二进制 `data` / `blob` 字节，仅保留 `mediaType`、`contentIndex`、字节大小以及已有的 `timeline` 或文件引用（未留档则标记 `dataOmitted: true` / `blobOmitted: true`）。

### 2. 记录模式与连续采样统计

Baseware 启动时通过 `--diagnostics normal|full`（默认 `normal`）设定日志详细度：

- **`normal` 模式**：完整记录所有含副作用的设备输入、动作起止（`action_start / action_end`）、控制权变更、主动失败以及首次采样故障；对明确声明只读的成功查询及带有 `trace.recordingPurpose = "continuous-perception"` 的常驻采样调用链，省略逐次 `command / execution` 明细，改为每 **5 秒**输出一条 `device_sampling_stats` 汇总（按 Controller 与 `recordingId / epoch` 统计次数、失败数与耗时）。
- **`full` 模式**：在独立的 `diagnostics/` 分段中额外保留每一次只读查询与连续采样的完整调用记录。
- **故障区间合并**：连续采样首次出错时立即写入 `device_sampling_error`，后续同类错误累加计数；待观察到采样恢复成功且历经至少一个完整 5 秒统计周期无同类错误（或服务正常停止）时，闭合该故障区间。

### 3. 独立事实源（`eventSources`）

每个 Baseware 服务实例在 `--data-dir`（工作区下默认为 `logs/baseware/`）独立维护 `source.json`、`events/` 与 `diagnostics/`（默认按 1 小时或 256 MiB 切段），每条事件以 `origin.eventId = "<serviceId>:<seq>"` 唯一标识。Gludens 运行日志不再复制 Baseware 事件正文，而是在 `manifest.json` 的 `eventSources` 中登记数据源路径、`recordingId` 与序号观察窗口，由读取端按需归并（见 [日志与调用链](logging.md#文件与事件身份)）。

## Driver 包与启动描述

Baseware 支持通过 `--driver <id> --driver-package <spec>` 加载外部驱动包；模拟器驱动只从外部包加载，当前仅 `cua` 桌面适配器与运行态注入的 `browser`（`builtin:browser`）适配器保留内置注册。

### 1. 包地址与缓存机制

`<spec>` 支持三类格式：

1. **npm 包**：如 `@scope/pkg@1.2.0`，由 Bun 安装至全局 `$LUDENS_HOME/cache/drivers/`（未设置 `LUDENS_HOME` 时为 `~/.ludens/cache/drivers/`）；缓存独立于源码仓库与工作区；
2. **GitHub 仓库**：如 `github:org/repo#commit-sha`、完整 GitHub HTTPS URL 或 `git@github.com:org/repo.git#rev`。SSH 地址保留 SSH 传输；缓存按传输方式、仓库与 revision 区分。完成检出与依赖安装后按 `package.json` 的 `exports` 解析入口；
3. **本地目录或入口文件**：`file:/absolute/path` 或 `file:relative/path`；Baseware CLI 的相对路径从当前目录解析，Gludens 工作区配置中的相对路径从工作区根目录解析。

为保证实验可重现，生产与评测中应固定精确的 npm 版本号或 Git commit SHA。

加载器记录实际解析的包来源，供 catalog 的 `drivers[].source`、Baseware `service_start.driverSource` 与 Gludens `manifest.drivers[].source` 使用：GitHub 记录 `requestedRevision`、`transport` 与实际检出的 `resolvedCommit`；npm 记录 `packageName` 与实际安装的 `resolvedVersion`；本地 `file:` 记录入口路径与 `entrySha256`。文件哈希仅覆盖导入的入口文件，不覆盖其依赖。来源信息由加载器生成，外部包不能自行覆盖；`provider.version` 仍表示设备或协议版本，不作为包版本。

### 2. `DriverRegistration` 与 `DriverManifest` 契约

外部驱动包需导出 `DriverRegistration`（作为 `default` 导出，或命名导出 `registration` / `driver`）：

| 字段 / 方法 | 约束与职责 |
| --- | --- |
| `id` | 必填字符串，匹配 `^[A-Za-z0-9][A-Za-z0-9_-]*$`，必须与 `--driver` 参数一致。 |
| `version` / `fallbackVersion` | 可选版本字符串；运行目录依次取 Provider 握手实际版本、声明版本、内置 fallback，最后为 `"unknown"`。 |
| `transport` | `"bridge"`（默认，TCP 行协议）或 `"stdio"`（子进程标准输入输出）。 |
| `defaultPort` | 可选整数（`1..65535`）；`bridge` 驱动必须由 `ludens.json.port` 或 `defaultPort` 提供合法端口。 |
| `needsGame` | 可选布尔值，标识 Bridge 就绪前是否需要启动并加载目标后端（如模拟器场景通过 `ludens.json.game`）；可手动准备设备，或由启动器使用 `ludens.json.game` 启动。 |
| `launchHint` | 设备准备与手动启动提示文本（在控制台与 CLI 帮助中展示）。 |
| `launchCommand` / `launchEnv` | 可选后端启动命令数组（不含游戏路径，由启动器追加）与环境变量映射（`LUDENS_BRIDGE_PORT` 由实际端口覆盖）。 |
| `load({ port, command, clock })` | 异步工厂函数，连接设备并返回 `{ capabilities: { controllers }, onDisconnect, close }`，可另带 `version`；具体类型见 [registry.ts](../../../baseware/src/drivers/registry.ts)。 |

模拟器侧 TCP 协议实现规范见 [Driver Bridge 协议](driver-bridge-protocol.md)。

## Driver 发现：验证，不背书

仓库不维护中心化的第三方驱动白名单。用户可通过以下命令检验任意驱动包的静态注册声明是否合规：

```sh
baseware driver discover --package 'github:org/repo#rev'
```

- **验证范围**：`discover` 会下载并安装依赖、导入包入口模块、校验 `DriverRegistration` 字段合法性并输出 JSON 格式的 `DriverManifest`；若字段缺失或类型非法则以非零状态码退出。
- **安全边界**：虽然发现阶段**不会调用 `load()`**，但包安装脚本与模块顶层代码仍会在本机执行。`discover`、`ludens workspace init` 与 `ludens workspace up` 均不是安全沙箱，请仅加载可信来源的驱动包。

## 上游契约与升级

[baseware/contracts/cua-driver/](../../../baseware/contracts/cua-driver/) 目录固定保存了上游 CUA Driver 的版本、来源哈希、许可证与工具快照。该快照用于离线审计原子能力与运行 `python3 baseware/scripts/sync-cua-contract.py --check` 回归测试，运行期不会用快照裁剪上游新增的平台工具。由于 MCP SDK 默认 schema 解析会裁剪未知嵌套字段，Baseware 在协议边界校验结构后原样保留原始字段，并通过 MCP 往返测试保障保真度。

## 内置浏览器驱动（`builtin:browser`）与通用 `Viewport` 能力

当 **Gludens 桌面端（`ludens-app`）** 运行时，`ludens-server` 在运行期自动探测本地 `BrowserHost` 并动态注入内置 **`browser`**（`builtin:browser`）驱动与 **`builtin-browser`** 受控节点。与传统 DOM 脚本自动化不同，`builtin:browser` 严格保持 Baseware 纯视觉与输入设备边界——同时暴露游戏级视觉采集/输入控制器与跨设备通用的 `Viewport` 能力。

### 1. `builtin:browser` 控制器与 `release(epoch)` 自动抬键保障

| 控制器 | `requiresControl` | `readOnlyHint` | 契约与语义 |
| --- | --- | --- | --- |
| `screen.capture` | `false` | `true` | 抓取最新 Screencast 帧或即时抓帧（`image/jpeg` / `image/png`），返回 MCP `CallToolResult` 图像块、`structuredContent: { width, height, seq, url, title, pointerLocked }` 与 `Observation`，直接进入 `ObservationStreamSpool` 供 30 Hz `perception.py` 消费。 |
| `page.state` | `false` | `true` | 返回导航与视口元数据（`url`、`title`、`loading`、`canGoBack`、`canGoForward`、宽高、`pointerLocked`）；绝不执行 DOM 或页面 JS 内存求值。 |
| `page.open` / `page.reload` / `page.back` / `page.forward` | `true` | `false` | 控制工作区独立 `WebContentsView` 的页面导航（`page.open` 内置安全 URL 守卫，阻止跳转 `ludens-app:`、`ludens-media:`、`file:` 协议）。 |
| `viewport.resize` | `true` | `false` | 在自适应模式下用 `{ width, height }` 调整视口。固定尺寸模式会保持工作区选择并返回当前尺寸。 |
| `keyboard.down` / `keyboard.up` / `keyboard.press` / `keyboard.type` | `true` | `false` | 底层键盘事件派发（`{ key, code?, text?, modifiers?, durationMs? }`），由 `BrowserHost` 维护按键按下状态表。 |
| `mouse.move` / `mouse.moveRelative` / `mouse.down` / `mouse.up` / `mouse.click` / `mouse.wheel` | `true` | `false` | 绝对坐标指针、按键、滚轮派发，以及专为 Three.js / WebGL Pointer Lock 3D 视角设计的 **`mouse.moveRelative`（`{ dx, dy, buttons?, modifiers? }`）**。 |
| `input.play` | `true` | `false` | 执行毫秒级排程的 `BrowserInputStep[]` 批量输入序列（`atMs`、`durationMs`、`keys`、`mouseButton`、`x`/`y`、`dx`/`dy`、`wheelX`/`wheelY`），支持协作取消（`cancel`）。 |

如需连续拖动，在起点设置 `mouseButton` 和 `durationMs`，按递增的 `atMs` 依次传入仅含位置的移动步骤。最后一个移动步骤应早于松手时间。浏览器会在当前位置松手。

- **幂等 `acquire(epoch)` / `release(epoch)` 自动抬键**：同一 `builtin:browser` Provider 下的所有控制器共享单一连接租约。发生撤权（`auto off` / `revoke`）、计时器到期或持有者断联时，`release(epoch)` 会立即中止在途 `input.play` 序列并向 `BrowserHost` 发送 `session.releaseAll`，抬起全部按住的键盘按键与鼠标键，确保绝不卡键。
- **跨重载保留页面会话**：`close()` 仅断开 UDS 客户端连接而不会销毁 `BrowserHost` 中的持久会话（`sessionId = workspaceId`），因此重启或重载 Baseware 不会丢失当前打开的游戏或网页状态。

#### Lite 浏览器手势

Lite 创建的独立工作区用 `.ludens/lite-browser` 标记。该模式只向模型开放 `game_action`、`game_type`、`observe` 和 `wait`。普通工作区继续使用原有的工具集。

`game_action` 的 `steps` 是 1 至 16 条短指令，每条一个字符串。使用截图像素坐标和毫秒。整批输入最多 20 秒，统一展开、校验后通过 `input.play` 实际执行。只合并无需中途判断的动作。换页、弹窗或保存时应分批操作。

| 操作 | 指令（方括号表示可省略） |
|---|---|
| 点击、移动、长按 | `c x y [次数 [时长]]`、`m x y [时长]`、`h x y [时长]` |
| 拖动、滑动 | `d x y x2 y2 [时长]`、`s x y x2 y2 [时长]` |
| 路径 | `p 时长 [smooth] x y x2 y2 ...`，加入 `smooth` 可圆滑处理转角 |
| 绕圈 | `o 圆心X 圆心Y 半径 圈数 cw或ccw [每圈时长 [向外拉动像素 [起点]]]`。默认每圈 1200 毫秒，拉动 0 像素，起点可用 `bottom`（默认）、`left`、`top`、`right` |
| 按键、等待 | `k 键名 [时长]`、`w 时长`。文本框聚焦后用 `game_type` 输入至多 128 个 UTF-16 代码单元 |

例如，在 390 × 844 的画面中选色，顺时针绕两圈，然后等进度区域变化并稳定。

```json
{"steps":["c 70 649","o 195 295 124 2 cw 1500 14"],"watch":{"region":[25,690,340,50],"timeoutMs":1200}}
```

每批结束后自动采样。默认比较相邻画面，短暂等待画面稳定，等待预算约 400 毫秒。可用 `watch.region` 指定 [左、上、宽、高]，`timeoutMs` 范围 100 至 3000。指定区域需相对操作前有变化，连续两帧稳定才返回 `screen: changed`。超时返回最新画面和 `timeout`，不会自动重试。视觉变化只能辅助判断，仍需核对游戏进度。

绕圈、拖动、路径可成为 `candidates`。只有看到预期反馈才在下一批 `confirm`。例如，若 G1 对应刚才的绕圈，且手柄仍可用，可以换色并逆时针绕三圈。

```json
{"confirm":["G1"],"steps":["c 42 650","G1 3 ccw"]}
```

`G1` 复用完整手势，只有绕圈允许覆盖圈数和方向。若手柄暂时消失，可在确认的同一批切换到下一步，等新画面的 `ready` 列出该编号再复用。每次执行前检查网址、尺寸、画面和目标。可以用 `discard` 列出要移除的编号。复用后未检测到变化、指定区域等待失败或执行出错时，移除本批复用的模板。每个 Lite 任务仅在内存中保留最多 16 个模板，每次最多提示 5 个。日志可保留记录，新任务不会载入。

未指定 `watch` 时，含长按、拖动、滑动、路径或绕圈且总时长至少 2.8 秒的批次可提前约 3 秒返回预览。下一次操作会等待松手并重新校验。预览过期、场景或目标明显变化时返回 `NOT executed` 和最新图。若要确认本批效果，请调用不带参数的 `observe` 获取结束画面。

### 2. 通用 `Viewport` 能力与三态右侧工作台

Baseware 通过 `DriverProvider` 上的可选 `capabilities.viewport`（`ViewportProvider`）接口统一抽象可交互设备视口（协议契约见 [viewport.ts](../../../protocol/src/viewport.ts)）：

- **核心 RPC**：`BasewareCore` 处理 `viewport.describe`、`viewport.action`、`viewport.input` 与 `viewport.subscribe`（按指定 `machine` 或当前主控节点路由）。
- **严格 `Manual` 控制门禁**：`viewport.describe` 将 `controlMode` 投影为 `"offline"`（未连接）、`"manual"` 或 `"auto"`。`viewport.action` 与 `viewport.input` **严格要求 `mode === "manual"`**，在智能体控制（`Auto Run`）期间拒绝人工透传操作，防止人工输入与 Shiori 的活跃 `epoch` 租约冲突。
- **三态右侧工作台（`DeviceStageKind`）**：挂载节点暴露 `stageKind`（`"browser" | "computer" | "observe"`）与 `hasViewport`，控制台可拖拽调宽的右侧工作台据此统一呈现三种形态：
  1. **`browser`**：完整 `<DeviceViewport />`，包含地址栏、前进/后退/刷新、分辨率、控制权胶囊与一键**收回控制权**；
  2. **`computer`**：无地址栏的一等公民主机视口形态（面向 CUA / 远程受控主机，未提供实时视口流时平滑回退至 `observe`）；
  3. **`observe`**：传统硬件、传感器或模拟器目标的经典采样观测面板（`ObservationPanel`）。

### 3. 零端口本地 `BrowserHost` UDS 与 `/viewport` 二进制 WebSocket 串流

- **零端口本地 `BrowserHost`（`@ludens/desktop`）**：Electron 主进程在本地 Unix Domain Socket 监听 `BrowserHost`（`<LUDENS_HOME>/run/browser-host.sock`，Windows 下使用 Named Pipe `\\.\pipe\ludens-browser-<sha256_12>`，路径触及 96 字节 BSD `sun_path` 上限时回退 `/tmp/ludens-browser-<uid>-<sha256_12>.sock`，并原子写入 `browser-host.json` 供运行态发现；详见 [browser-host-paths.ts](../../../protocol/src/browser-host-paths.ts)）。它维护按工作区隔离的 `WebContentsView` 实例池（`sessionId = workspaceId`、`persist:ludens-browser-<sessionId>`、`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`、`backgroundThrottling: false` 与后台保活），通过 UDS 收发 NDJSON 格式的 `BrowserHostEnvelope` / `BrowserHostWireMessage`。
- **双模渲染与 `/viewport` HMAC 二进制 WebSocket**：
  - 在 **Electron 本地模式（`electron-local` 且 `nativeHostId` 匹配本机）** 下，`<DeviceViewport />` 经 `window.ludens.viewport`（`attach` / `updateBounds` / `detach`）直接贴合原生 `WebContentsView`，获得 0ms WebGL 渲染与原生音频；主窗口弹出 Modal 遮挡时自动降级为最新静态帧占位。
  - 面向 **Web 控制台、手机端与远端客户端**，`ludens-server` 暴露复用 `/media` 同套 HMAC capability ticket 鉴权的 `GET /viewport` WebSocket，将画面打包为紧凑二进制帧（`encodeViewportFrame` / `decodeViewportFrame`：**20 字节包头**含魔数 `0x4c`、版本 `0x01`、格式 `jpeg|webp|png`、`pointerLocked` 标志、`width`、`height`、`timestampMs`、`seq`，紧接裸图像字节），并采用单槽丢旧帧（drop-oldest）背压策略，绝不阻塞 30 Hz 感知采样与 JSON-RPC。

## 受控节点池、多传输协议与多设备并发挂载

Baseware 将全局驱动库（`~/.ludens/drivers.json`，契约见 [drivers.ts](../../../protocol/src/drivers.ts)）、工作区控制面（`<workspace>/ludens.json`）与被控制节点池（`~/.ludens/machines.json`，契约见 [machines.ts](../../../protocol/src/machines.ts)）解耦；未显式声明 `machines` 的工作区直连配置会自动综合为只读预览的 `workspace-default`（运行期对应 `primary` 挂载）。

1. **驱动全局注册 vs 工作区使用正交分离**：
   - `~/.ludens/drivers.json` 保存经静态探查校验通过的外部驱动清单；未入库的本地 `file:` / 缓存驱动也会在概览快照（`drivers`）中以 `registrationStatus: "unregistered"` 自动呈现。
2. **五类传输协议（Transport）**：
   - `stdio`：本机子进程标准流管道（如内置 `local-desktop` CUA）；
   - `bridge`：本机或局域网 TCP JSON-line 桥接（`host:port`）；
   - `ssh`：远程 SSH 标准流隧道（`ssh -o BatchMode=yes ... [user@]host <command>`）；
   - `http` / `sse`：Streamable HTTP 或 Server-Sent Events MCP 端点。
3. **多设备并发挂载与精确路由**：
   - 工作区通过 `machines.allowed` 声明允许访问的受控节点池，通过 `machines.active` 指定默认主控节点。
   - 运行期可通过 `ludens-core machine list | use <id> | connect <id...> | disconnect <id>`（或控制台「设备（Devices）」视图（`?view=baseware`））在不重启 Host 与 Baseware 的前提下动态切换主控节点或并发挂载多台设备。
   - 并发挂载多台设备时，未带前缀的调用（如 `controller/screen.capture`）自动路由至当前主控节点；带节点前缀的调用（如 `controller/<machineId>/screen.capture` 或 `ludens_tools.call("controller/screen.capture", machine="<machineId>")`）精确路由至目标节点。
4. **断联自愈同步与 3 次重连失败自动暂停**：
   - 当受控设备断联后重新启动时，Baseware 后台自愈循环会自动重连并广播 `baseware_reconnected` 事件。
   - 当自主运行（`mode: "auto"`）期间主控设备发生断联，Gludens Host 会依次记录 `device_disconnected` 并执行最多 3 次自动重连尝试（`device_reconnect_attempt`）；若仍失败，则记录 `device_reconnect_failed` 与 `device_paused`，并自动暂停回 手动待命（`manual`）模式。
