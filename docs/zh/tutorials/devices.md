# 设备接入与 Baseware

**Baseware** 是 Gludens 的**跨设备集成层**。它将本机桌面自动化、摄像头与传感器数据流、机器人与嵌入式硬件桥接、仿真器以及远程 MCP 端点封装为统一的控制器契约（`baseware.json`），同时基于单一 `epoch` 控制租约仲裁所有有副作用的输入，确保执行**收回控制权**后外部设备不会继续收到残留动作。

底层协议细节与错误码定义请参见 [Baseware 参考手册](../reference/baseware.md) 与 [Driver Bridge 协议](../reference/driver-bridge-protocol.md)。

## 用 Gludens Lite 录制网页或电脑游戏

在完整版侧栏选择 **Gludens Lite**，或在控制台根地址后加上 `?client=lite`。保持使用同一 `LUDENS_HOME` 的桌面端和服务运行。服务端需要带 libx264 和 AAC 编码器的 FFmpeg，可用 `LUDENS_FFMPEG` 指定可执行文件路径。

点击 **新建任务**，按想操作的对象选择运行方式。

| 运行方式 | 适用场景 | 需要准备 |
| --- | --- | --- |
| **打开网址** | 输入可信的 HTTP 或 HTTPS 网址，每个任务使用独立的临时会话 | 无需扩展或 CUA Driver |
| **接管浏览器** | 使用已打开的网页和登录状态 | 在 Windows 上选择单个 Edge 标签页需配对扩展。选择整个浏览器窗口需 CUA Driver |
| **桌面应用** | 选择已打开的游戏或其他非浏览器应用窗口 | CUA Driver |

1. 输入网址，或在本机桌面端连接本机服务后选择目标窗口或标签页。内置浏览器可选手机竖屏或桌面横屏，其他两种方式跟随目标画面的尺寸。
2. 选择视觉模型。展开 **模型设置** 可查看凭据状态、刷新模型列表，按模型支持情况选择推理强度和服务档位。**设为 Lite 默认** 会将选择保存在当前客户端，供新任务使用。凭据由 OMP 管理。设置 1 秒至 24 小时的运行时长。
3. 可在 **游玩提示** 里写下想看的操作、节奏和要避开的捷径，最多 2000 字。例如「战斗结束后，先查看战利品，再手动整理背包，给新装备腾出空间」。留空时，模型默认优先演示手动玩法，时间不够时可以停在中途。
4. 点击 **开始运行**。模型会自主试玩。需要提前停止时，点击 **结束并生成录像**。
5. 在 **任务记录** 中回放或下载 MP4（H.264，15 帧/秒，48 kHz 双声道 AAC）。也可以打开任务详情，修改提示并 **再次运行**。
6. 点击记录旁的 **回填参数**，将原地址、模型及其选项、浏览器尺寸、设定时长和游玩提示填入新任务。检查或修改后点击 **开始运行**。原记录和录像会保留。

模型进程会读取服务的 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY`。未指定 HTTP(S) 代理时，macOS 会读取已启用的静态系统 HTTP(S) 代理。仅配置 PAC 或 SOCKS 时，请另行指定 HTTP(S) 代理。修改服务环境变量后需重启后台服务。

Lite 用本次任务的首次请求检查模型连接。启动自主运行后约 45 秒仍未收到模型响应，或计时结束仍无成功的游戏操作，任务会标为失败并显示原因。已生成的录像仍可回放。

有操作的任务会自动生成两份 MP4。在回放区顶部切换 **完整版** 和 **精简版**，下方下载按钮会保存当前版本。也可以直接在 **任务记录** 中分别下载。完整版保留全部等待时间，生成后就能播放。精简版按原速保留每次操作的全过程、操作前 1 秒和操作后 1.5 秒。重叠片段会合并，画面和声音同步剪辑。没有操作或精简版生成失败时，仍可使用完整版。

录像保存在 `<LUDENS_HOME>/lite/recordings`，完整版文件名为 `<任务 ID>.mp4`，精简版为 `<任务 ID>-compact.mp4`。任务记录和工作区日志分别在 `lite/tasks` 和 `lite/workspaces` 下。长时间运行前请确认磁盘空间充足。

新录像从首次鼠标操作开始显示指针。光标直接跳到目标时，录像会显示一段短暂的平滑移动。按下时会出现橙色波纹，拖动时会显示按住标记。网页使用 `cursor: none` 时不再额外绘制箭头，指针锁定时隐藏整层标记。这些效果只写入 MP4，不影响模型看到的画面。

内置浏览器只采集当前任务网页实际播放的声音，包括背景音乐和音效。麦克风和其他应用的声音不会录入。完整版中的静音片段会保留原时长。如果整段没有检测到声音，完整版回放区会显示「未检测到声音」。

### 在 Windows 上后台操作一个 Edge 标签页

如果你打算切换到全屏游戏，建议在 **接管浏览器** 中选择单个 **Edge 标签页**。整个窗口被遮挡时，浏览器可能忽略 CUA 输入。扩展可以直接操作配对浏览器中的目标网页，无需安装 CUA Driver。首次配对后，重启 Edge 或 Gludens 会自动重连。

1. 在 Lite 的 **接管浏览器** 中展开 Edge 扩展引导，点击 **打开扩展管理**。如果未打开，请在 Edge 地址栏输入 `edge://extensions`。
2. 在 Lite 点击 **打开扩展文件夹并复制路径**。回到 Edge，启用 **开发人员模式**，点击 **加载解压缩的扩展**，粘贴路径并选择该文件夹。已安装旧版时，重新加载 Gludens Lite 并确认新增的标签页权限。界面详见[微软安装指南](https://learn.microsoft.com/zh-cn/microsoft-edge/extensions-chromium/getting-started/part1-simple-extension?tabs=v3)。
3. 在 Lite 点击 **复制一次性配对码**。配对码 5 分钟内有效，请只粘贴到 Gludens Lite 扩展中。
4. 从 Edge 工具栏打开扩展，粘贴配对码，点击 **配对 Gludens**。

**每次运行**时，在 Edge 普通标签页中打开目标 HTTP 或 HTTPS 网页。在 Lite 中点击 **刷新窗口**，根据网站和标题选择 **Edge 标签页**。如果显示 **Edge 已离线**，请确认 Edge 正在运行，在扩展中点击 **立即重连**，然后刷新列表。启动任务，等预览出现后再切换到全屏游戏。

扩展使用标签页权限向本机 Lite 提供可选网页的标题和主机名，列表不包含 InPrivate 标签页。任务开始后，扩展仅对所选标签页启用调试、采集画面和发送输入。Lite 会将画面发送给所选模型，并在本机录制无声视频，请先关闭敏感内容。即使切换标签页，任务也会继续操作原标签页。Lite 不会将 Edge 切到前台，也不会改用桌面输入。任务结束后调试连接断开，配对保留。

**撤销授权**时，在 Lite 中选择 **解除配对** 并确认，或在扩展中选择 **取消配对**。如果两端已断开连接，请在另一端也清除配对。

请保持标签页打开，避免改变网页可视区域的尺寸。关闭标签页、改变可视区域大小、跳转到其他来源（协议、主机或端口变化）或断开调试连接都会中断任务。休眠标签页、受保护的视频和需要焦点的游戏仍可能停止渲染或忽略输入。

### 用 CUA 操作整个浏览器窗口或桌面应用

1. 打开目标窗口。要控制整个浏览器窗口，在 **接管浏览器** 中选择带有 **CUA** 标记的项目。其他程序请在 **桌面应用** 中选择对应窗口。若列表为空，取消最小化，再点 **刷新窗口**。
2. 如果 Lite 提示缺少 CUA Driver，点击 **立即安装**，在桌面端对话框中确认。安装后 Lite 会自动重新检测。若仍未检测到，请按 [CUA Driver 安装指南](https://cua.ai/docs/cua-driver/quickstart) 手动安装，确认 `cua-driver --version` 可用，再点 **刷新窗口**。
3. 核对窗口标题后开始任务。回填只匹配原窗口，应用或 Gludens 重启后需重新选择。浏览器窗口和桌面应用任务一次只能运行一个。

在 Windows 上，Lite 识别到 Unity 游戏时会在启动前请你确认。取消不会创建任务。确认后，CUA 会将游戏前置并使用系统鼠标和键盘，普通点击会按住 150 毫秒再松开。运行时请避免操作鼠标和键盘。切换到其他窗口会暂停任务和计时，切回游戏并收到新画面后自动继续。

Lite 把所选窗口画面发送给所选模型。对其他窗口，Lite 默认通过 Baseware 的 CUA 驱动向所选窗口发出后台操作。你可以继续使用其他应用。目标应用可能忽略后台输入，Lite 不会自动切换到前台重试。请勿同时操作目标窗口。关闭或调整窗口大小会中止任务，Lite 会尝试保存已录制的部分。

在 Windows 上，部分 Chromium 和 Electron 窗口被遮挡后可能停止刷新或忽略输入。Lite 会在启动前询问是否前置这类窗口。取消不会创建任务。确认后，CUA 仅在任务启动时前置一次，可能打断全屏游戏。请保持这类窗口可见。窗口最小化或暂时隐藏时，Lite 会暂停操作和计时，收到新画面后自动继续。你也可以在暂停时选择 **结束并生成录像**。在 macOS 上，最小化目标窗口会中止任务。

- **macOS 13 及以上**需要为 CUA Driver 授予辅助功能和屏幕录制权限，Lite 的单窗口录制也需要屏幕录制权限。授权后重启桌面端。源码构建需要 Xcode 命令行工具。录音按应用采集，同一应用其他窗口的声音也可能录入。
- **Windows** 的单窗口录像使用 Windows PowerShell 5.1 和 PrintWindow，不录制应用声音。Windows 初始化和启动测试未覆盖单窗口录像。系统脚本策略可能阻止启动。
- 后台控制支持点击、滚动、拖动和单键点按。按键时长用于动作间隔，单次拖动最长 10 秒。独占全屏、受保护画面、依赖持续按键、原始硬件输入、锁定鼠标或反作弊保护的游戏可能黑屏或不响应。

## 1. 一等公民内置浏览器（`browser`）与设备视口（Device Viewport）

使用 **Gludens 桌面端（`ludens-app`）** 时，无需配置模拟器、系统辅助功能权限或硬件桥，即可直接打开网页或 Three.js / WebGL 游戏开玩：

- **运行态自动注入**：Gludens 桌面端会在本地启动零 TCP 端口的 Unix Domain Socket `BrowserHost`（`<LUDENS_HOME>/run/browser-host.sock`）。`ludens-server` 在运行期自动探测 `BrowserHost`，动态注入 **`builtin:browser`** 驱动与 **`builtin-browser`** 受控节点。若桌面端未运行，系统不会凭空注入离线节点；已创建的浏览器工作区会清晰展示离线状态，并在桌面端上线后自动恢复。
- **创建浏览器工作区**：
  - **通过控制台**：点击 **新建工作区**，选择一等公民目标 **内置浏览器（Built-in Browser）**，可选填写 **初始 URL**（留空时默认加载零外部依赖的内置 3D WebGL 互动起始页 `ludens-browser://start`）。
  - **通过 CLI**：

```sh
ludens workspace init --name webgl-play --driver browser --url https://example.com/game
cd "$HOME/.ludens/workspaces/webgl-play"
ludens workspace up
```

  `ludens workspace init --driver browser` 会自动生成开箱即用的 30 Hz `screen.capture` `perception.py` 感知模板。
- **每工作区独立隔离空间**：每个浏览器工作区按 `sessionId = workspaceId` 拥有独立的 `WebContentsView` 与持久化存储分区（`persist:ludens-browser-<sessionId>`），开启 `backgroundThrottling: false` 与后台保活——多个浏览器工作区可并发运行互不干扰、切换工作区秒切页面，即使退居后台也能持续保持 30 Hz 画面采集。工作区 Core 启动前即可在 `Manual` 模式下预热浏览页面，启动 Core 后无缝复用同一 `sessionId` 页面状态。
- **`Manual` 人工游玩 vs `Auto` Shiori 接管与「收回控制权」自动抬键保证**：
  - 在 **`Manual`** 模式下，你可以直接操作内嵌浏览器（鼠标、滚轮、键盘、Pointer Lock 3D 视角与地址栏导航）。
  - 在 **`Auto`** 模式下，Baseware 的 `epoch` 控制门禁会屏蔽人工透传输入，由 Shiori 与 `perception.py` 通过 `screen.capture`、`page.*`、`keyboard.*`、`mouse.*`（含 Pointer Lock 相对位移 `mouse.moveRelative`）与 `input.play` 接管操作。
  - 随时点击 **收回控制权（Reclaim Control）**（或执行 `ludens auto off`），Baseware 会立即取消在途 `input.play` 序列并触发 `release(epoch)` → `session.releaseAll`，强制抬起所有按住的键盘按键与鼠标键，确保绝不卡键。
- **浏览器尺寸**：在手动模式下，点击地址栏右侧的尺寸图标。选择 **自适应面板**、**桌面横屏**（1280 × 720）、**手机竖屏**（390 × 844）、**平板竖屏**（768 × 1024）或 **自定义**（宽高各 240–3840 像素）。工作区会记住选择。固定尺寸只改变网页视口，不模拟手机系统或触摸屏。拖动分栏时网页布局保持不变，截图像素和鼠标坐标一一对应。
- **统一 `<DeviceViewport />` 与 Web 控制台 `/viewport` 串流**：
  - 桌面端的自适应模式将原生 `WebContentsView` 贴合工作台。固定尺寸或有弹窗遮挡时，桌面端通过进程内画布等比显示浏览器画面，鼠标输入按显示比例换算。
  - 在 **Web 控制台、手机端或远端客户端**，`<DeviceViewport />` 连接 `ludens-server` 的 HMAC 鉴权 `/viewport` 二进制 WebSocket 帧流（通过 `createImageBitmap` 渲染并采用单槽丢旧帧背压），并在 `Manual` 模式下将鼠标、滚轮、键盘与 Pointer Lock 输入回传给宿主。
  - 在 **运行** 页选择 **沉浸模式** 可收起侧栏，拖动浮窗能让出操作区域。切回 **分栏视图** 后，固定尺寸和输入草稿都会保留。

## 2. 开箱即用的桌面目标（`cua`）

Gludens 同样内置了基于 `stdio` MCP 传输的 `cua`（`builtin:cua`）桌面自动化驱动，以及默认受控节点 `local-desktop`，无需任何外部驱动包即可启动：

```sh
ludens workspace init --name desktop-monitor --driver cua
cd "$HOME/.ludens/workspaces/desktop-monitor"
ludens workspace up
```

如需指定自定义 CUA 服务启动命令，可在 `ludens workspace init` 时传入 `--cua-command <path>`，或在 `ludens.json` 中配置 `cuaCommand`（直接调试时则传给 `baseware serve --driver cua --cua-command <path>`）。

工作区启动后，可在终端核验控制器列表与参数 Schema：

```sh
ludens-core controller list
ludens-core controller controller/screenshot --help
```

## 3. 五种传输协议与外部驱动包

Baseware 将全局驱动清单（`~/.ludens/drivers.json`）与全局受控节点池（`~/.ludens/machines.json`）解耦管理，原生支持五种传输协议：

| 传输方式 | 典型受控目标 | 关键参数 / CLI 选项 |
| --- | --- | --- |
| `stdio` | 内置 `browser` / `cua` 桌面驱动或本地子进程驱动 | `--driver browser [--initial-url <url>]`、`--driver cua [--cua-command <path>]` 或 `--transport stdio` |
| `bridge` | 本机或局域网 TCP 行协议硬件桥 / 仿真器 | `--transport bridge --host <host> --port <n>` |
| `ssh` | 通过 SSH 标准输入输出隧道托管的远程设备（`ssh -o BatchMode=yes`） | `--transport ssh --ssh-host <host> --ssh-user <user> --ssh-port <n> --ssh-identity <path> --ssh-command <cmd>` |
| `http` | Streamable HTTP MCP 设备或服务端点 | `--transport http --url <url>` |
| `sse` | Server-Sent Events MCP 端点 | `--transport sse --url <url>` |

### 安装与校验外部驱动包

外部驱动通过 `--driver <id> --driver-package <spec>` 加载（或在控制台 **设备** 页面登记到 `~/.ludens/drivers.json`）。`<spec>` 支持三种地址格式：

1. **npm 包**：例如 `@scope/driver-pkg@1.2.0`（由 Bun 缓存在 `~/.local/state/ludens/baseware/drivers/` 或 `$XDG_STATE_HOME/ludens/baseware/drivers/`）
2. **GitHub 仓库**：例如 `github:org/repo#commit-sha`、HTTPS 地址或 `git@github.com:org/repo.git#rev`（生产与评测建议锁定具体 commit SHA）
3. **本地目录或入口文件**：例如 `file:/abs/path/to/driver` 或 `file:./drivers/my-driver`

在正式引入工作区前，可先静态校验驱动包的 `DriverRegistration` 声明是否合规（不会调用连接真机的 `load()`）：

```sh
baseware driver discover --package 'file:/path/to/my-driver'
```

`baseware driver discover` 会安装依赖、加载入口模块并输出 JSON 格式的 `DriverManifest`。需要留意：`discover` 过程中包安装脚本与模块顶层代码仍会在本机执行，请仅加载来自可信来源的驱动包。

## 4. 在控制台（**设备**，`?view=baseware`）管理驱动与节点

打开控制台侧栏的 **设备（Devices）**（`?view=baseware`，页头显示 **设备与节点 · Baseware**），无需手写 JSON 即可可视化管理驱动与受控设备：

- **驱动包（Driver Packages）** 页签：列出全局已安装驱动以及工作区本地引用的 `file:` 驱动源码；点击 **添加驱动包** 可将 npm、GitHub 或本地路径写入 `~/.ludens/drivers.json`。
- **受控设备（Controlled Devices）** 页签：展示 `~/.ludens/machines.json` 中的全部节点及默认合成的 `workspace-default` 端点；点击 **新建受控节点** 可按 `stdio`、`bridge`、`ssh`、`http` 或 `sse` 填写主机、端口、URL 或 SSH 配置。
- **节点检视与控制器（Node & Controllers）** 详情页签：选中任意节点即可测试连通性、将该节点设为当前工作区的主设备或并发挂载多个节点、查看实时暴露的控制器 JSON Schema 并执行测试调用。
- **守护进程与租约（Daemon & Lease）** 详情页签：查看 Baseware 套接字状态、当前 `epoch` 控制租约归属、重连计数，或立即吊销设备控制权。

也可以在工作区的 **配置（Config）**（`?view=perception`）中的 **目标设备（Target Device）** 页签固定或调整当前工作区的默认目标。

## 5. 多节点并发挂载与跨设备路由

单个工作区可以在 `ludens.json` 中声明允许挂载的节点池（`machines.allowed`）与当前主节点（`machines.active`）：

```json
{
  "driver": "cua",
  "machines": {
    "active": "local-desktop",
    "allowed": ["local-desktop", "lab-bench-ssh", "edge-sensor-http"]
  }
}
```

### 运行期热切换与并发挂载（CLI）

无需重启工作区或 Baseware，即可在终端动态挂载多个受控节点并切换主设备：

```sh
ludens-core machine list
ludens-core machine connect local-desktop lab-bench-ssh
ludens-core machine use lab-bench-ssh
ludens-core machine disconnect edge-sensor-http
```

直接操作 Baseware 服务时对应命令为 `baseware machine list`、`baseware machine use <id>`、`baseware machine connect <id> [<id2> ...]` 与 `baseware machine disconnect <id>`。

### 跨节点控制器调用路由

当工作区同时挂载了多个节点时，支持两种路由写法：

- **默认主节点路由（无节点前缀）**：`controller/<tool>` 自动发送给当前活跃的主节点（`active`）。
- **显式指定节点路由（带节点前缀）**：`controller/<machineId>/<tool>` 无论当前主节点是谁，都会精确路由到指定节点。

CLI 示例：

```sh
ludens-core controller controller/screenshot
ludens-core controller controller/lab-bench-ssh/gpio.read --args '{"pin":4}'
ludens-core controller controller/gpio.read --machine lab-bench-ssh --args '{"pin":4}'
```

Python `ludens_tools` 同样提供对应的多节点 API（`machines()`、`use_machine()`、`connect_machines()`、`disconnect_machines()` 以及 `call(..., machine=...)`）：

```python
from ludens_tools import call, connect_machines, machines, use_machine

connect_machines("local-desktop", "lab-bench-ssh")
print(machines())

# 保持 local-desktop 为主设备的同时，定向读取远程节点传感器
telemetry = call("controller/gpio.read", {"pin": 4}, machine="lab-bench-ssh")
use_machine("lab-bench-ssh")
```

## 6. 独立调试 Baseware 与断线恢复

在脱离完整工作区、单独排查某个硬件驱动或通道时，可以在前台直接拉起 Baseware 进程：

```sh
baseware serve --driver cua --machine-id local-desktop --diagnostics full
```

常用维护与恢复命令：

- `baseware status` / `baseware list`：查看当前接入的驱动、在线节点及已导出控制器数量
- `baseware export [--output baseware.json]`：导出实时控制器目录快照
- `baseware reconnect [--machine <id>]`：对断连节点手动触发重连
- `baseware revoke`：立即吊销当前硬件控制租约（触发 `DISOWN` / `release()`）
- `baseware mcp`：将 Baseware 节点池作为标准 MCP `stdio` 服务对外暴露

在**自主运行**期间若主设备意外断开，Baseware 后台同步循环会持续探测恢复并在重连后恢复通知；Gludens 也会先尝试自动重连，若连续重试仍失败则安全暂停并回退到**手动待命**模式。如需结合控制台与日志进一步定位连接异常，请继续阅读 [控制台使用与排障](console-and-debugging.md)。
