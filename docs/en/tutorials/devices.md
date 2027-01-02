# Devices & Baseware

**Baseware** is Gludens's **cross-device integration layer**. It wraps heterogeneous desktop automation backends, camera or sensor feeds, robotics/embedded hardware bridges, simulators, and remote MCP endpoints behind a unified controller schema (`baseware.json`), while enforcing single-lease `epoch` control arbitration so hardware or UI inputs never misfire after **Reclaim Control**.

For protocol-level contracts, read [Baseware Reference](../reference/baseware.md) and [Driver Bridge Protocol](../reference/driver-bridge-protocol.md).

## Record a browser or desktop game in Gludens Lite

Choose **Gludens Lite** in the full console sidebar or append `?client=lite` to the console root URL. Keep Desktop and the server running with the same `LUDENS_HOME`. The server needs FFmpeg with libx264 and AAC encoders. Set `LUDENS_FFMPEG` to its executable path if necessary.

Select **New task**, then pick a run mode based on what you want to control.

| Run mode | When to use it | What you need |
| --- | --- | --- |
| **Open URL** | Enter a trusted HTTP or HTTPS URL. Each task opens a separate temporary session. | No extension or CUA Driver required |
| **Control browser** | Use an open page and its existing sign-in session. | Pair the extension for a single Edge tab on Windows. Install CUA Driver for an entire browser window. |
| **Desktop app** | Select an open game or another non-browser app. | CUA Driver |

1. Enter a URL or connect the desktop client to the local server and select your target window or tab. The built-in browser offers portrait and desktop sizes. The other modes follow the target's dimensions.
2. Select a vision model. Open **Model settings** to check credential status, refresh the model list, and select a supported reasoning effort and service tier. **Set as Lite default** saves these choices in the current client for new tasks. OMP manages credentials. Set a duration from one second to 24 hours.
3. Optionally enter **Play instructions** (up to 2,000 characters) to describe the actions, pace, and shortcuts to avoid. For example, “After combat, inspect the loot, then rearrange the backpack by hand to make room for new gear.” By default, the model demonstrates hands-on gameplay and can finish mid-task when time runs out.
4. Select **Start run** to let the model play. To finish early, choose **Stop and save video**.
5. Use **Task history** to replay or download the MP4 (H.264 at 15 fps, 48 kHz stereo AAC). You can also open a task to edit its instructions and select **Run again**.
6. Select **Reuse settings** beside a task to fill in a new task with its URL, model and model options, browser size, requested duration, and play instructions. Review or edit the settings, then select **Start run**. The original task and recording stay intact.

The model process reads the server's `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` settings. When no HTTP(S) proxy is specified, macOS uses enabled static HTTP(S) system proxies. If you use only PAC or SOCKS, specify an HTTP(S) proxy separately. Restart the background server after changing its environment variables.

Lite checks connectivity using the task's first model request. If the model has not responded after about 45 seconds of autonomous play or the timer expires without a successful game action, Lite marks the task as failed and shows the reason. Any saved recording remains available.

Runs with actions automatically produce two MP4s. Switch between **Full** and **Compact** above the player and download the selected version below it. You can also download either version directly from **Task history**. The full recording includes all waits and is playable as soon as it is saved. The compact recording keeps each action at normal speed, with one second before it and 1.5 seconds after it. Overlapping clips merge, and audio and video are cut together. If no actions occur or compact export fails, the full recording remains available.

The server saves videos under `<LUDENS_HOME>/lite/recordings` as `<task-id>.mp4` and `<task-id>-compact.mp4`. It saves metadata under `lite/tasks` and logs under `lite/workspaces`. Check available disk space before long runs.

New recordings show a pointer from the first mouse action. Direct jumps between targets use a brief visual transition. An orange ripple marks each press and a small ring follows a held drag. The arrow disappears on pages using `cursor: none`. Pointer lock hides the entire overlay. These effects appear only in the MP4 and leave the model's view unchanged.

Built-in browser recordings capture music and effects played by the task page. Microphone input and audio from other apps are excluded. Silent intervals keep their original duration in the full recording. The full recording player shows “No sound detected” if the entire run was silent.

### Control one Edge tab in the background on Windows

If you plan to switch to a fullscreen game, choose **Control browser** and select a single **Edge tab**. A covered browser window may ignore CUA input. The extension controls the selected page directly without CUA Driver. Pair once and the extension reconnects automatically after Edge or Gludens restarts.

1. Under **Control browser** in Lite, expand the Edge extension guide and select **Open extensions**. If the page does not open, enter `edge://extensions` in Edge's address bar.
2. Select **Open folder and copy path** in Lite. In Edge, enable **Developer mode**, choose **Load unpacked**, paste the path and select the folder. If you loaded an earlier version, reload Gludens Lite there and approve the new tabs permission. [Microsoft’s installation guide](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/part1-simple-extension?tabs=v3) shows the controls.
3. Select **Copy one-time code** in Lite. It expires in five minutes. Paste it only into the Gludens Lite extension.
4. Open the extension from Edge’s toolbar, paste the code and select **Pair Gludens**.

**For each run**, open the intended HTTP or HTTPS page in a regular Edge tab. In Lite, select **Refresh windows**, then choose the **Edge tab** by site and title. If you see **Edge offline**, check that Edge is running, select **Reconnect now** in the extension and refresh the list. Start the task and wait for the preview before switching to your fullscreen game.

The extension uses the tabs permission to show eligible page titles and hostnames in Lite on your computer. The list excludes InPrivate tabs. During a task, the extension attaches the debugger, captures images and sends input only on the selected tab. Lite sends those images to your selected model and records a silent video locally, so close sensitive content first. The task stays on its original tab when you switch tabs. Lite does not activate Edge or fall back to desktop input. The debugger detaches when the task ends and the pairing remains available.

**To revoke access**, select **Unpair** and confirm in Lite, or select **Unpair** in the extension. If the two apps are disconnected, clear the pairing on the other side as well.

Keep the tab open and its viewport size unchanged. Closing it, resizing the viewport, navigating to another origin (scheme, host or port), or disconnecting the debugger interrupts the task. Sleeping tabs, protected video and games that require focus can still stop rendering or ignore input.

### Control an entire browser window or desktop app with CUA

1. Open the target window. In **Control browser**, choose an entry marked **CUA** to control the entire window. For other programs, choose **Desktop app** and select the window. If the list is empty, restore the window and select **Refresh windows**.
2. If Lite cannot find CUA Driver, select **Install now** and confirm in the desktop dialog. Lite checks for the driver again after installation. If it still cannot find the driver, follow the [CUA Driver installation guide](https://cua.ai/docs/cua-driver/quickstart), check `cua-driver --version` and select **Refresh windows**.
3. Check the window title before starting. Reusing settings matches only the original window. Select it again after restarting the app or Gludens. Browser window and desktop app tasks share a limit of one active task at a time.

On Windows, Lite asks for confirmation when it recognizes a Unity game. Cancel to stop before creating a task. If you confirm, CUA brings the game to the front and uses the system mouse and keyboard. Ordinary clicks hold the button for 150 ms. Avoid using the mouse or keyboard during play. Switching away pauses the task and its timer. Switch back to the game to resume automatically once a fresh frame arrives.

Lite sends images of the selected window to the chosen model. By default, Baseware’s CUA driver sends background input to other windows. You can use other apps during the run. Some apps ignore background events. Lite never retries with foreground control. Avoid interacting with the target window. Closing or resizing it interrupts the task. Lite tries to save any video already recorded.

On Windows, some Chromium and Electron windows may stop updating or ignore input when covered. Lite asks before starting these tasks. Cancel to leave the task uncreated, or confirm to let CUA bring the window to the front once at startup. This may interrupt a fullscreen game. Keep these windows visible. If Windows minimizes or temporarily hides the window, Lite pauses input and the countdown. Both resume automatically when a fresh frame arrives. You can also stop the task and save the recording while paused. On macOS, minimizing the selected window interrupts the task.

- **macOS 13 or later** requires Accessibility and Screen Recording access for CUA Driver. Lite also needs Screen Recording for its single-window recorder. Restart the desktop client after granting access. Building from source requires Xcode Command Line Tools. Audio capture covers the application and may include its other windows.
- **Windows** uses Windows PowerShell 5.1 and PrintWindow for single-window recording. Lite records video without app audio. The Windows setup and launch tests did not cover single-window recording. System script policies may block startup.
- Background input supports clicks, scrolling, drags and single key taps. Key durations set the interval between actions. Each drag can last up to 10 seconds. Exclusive fullscreen, protected content, sustained key presses, raw hardware input, pointer lock or anti-cheat protection can cause black frames or unresponsive controls.

## 1. First-Class Built-in Browser (`browser`) & Device Viewport

When running **Gludens Desktop (`ludens-app`)**, you can play Three.js / WebGL games and web targets immediately with zero simulator, CUA permission, or hardware-bridge setup:

- **Runtime Auto-Injection**: Gludens Desktop starts a local zero-TCP-port `BrowserHost` over Unix Domain Socket (`<LUDENS_HOME>/run/browser-host.sock`). `ludens-server` probes `BrowserHost` at runtime and automatically injects the **`builtin:browser`** driver and **`builtin-browser`** controlled node into the Console and workspace launcher. When the Desktop App is not running, `builtin-browser` is not spuriously injected; existing browser workspaces show an offline status and resume automatically once Desktop is started again.
- **Creating a Browser Workspace**:
  - **In Console**: Click **New Workspace**, select the first-class **Built-in Browser** target, and optionally enter an **Initial URL** (leaving it blank loads the built-in zero-dependency 3D WebGL interactive starter page `ludens-browser://start`).
  - **Via CLI**:

```sh
ludens workspace init --name webgl-play --driver browser --url https://example.com/game
cd "$HOME/.ludens/workspaces/webgl-play"
ludens workspace up
```

  `ludens workspace init --driver browser` generates a ready-to-run 30 Hz `screen.capture` `perception.py` template out of the box.
- **Per-Workspace Isolated Spaces**: Each browser workspace owns an isolated `WebContentsView` keyed by `sessionId = workspaceId` with dedicated persistent storage (`persist:ludens-browser-<sessionId>`), `backgroundThrottling: false`, and background keepalive—so multiple browser workspaces run concurrently without cross-talk, switching workspaces flips pages instantly, and 30 Hz capture continues even when a workspace is in the background. You can also browse and warm up the page in `Manual` mode before starting the workspace Core; the same `sessionId` is seamlessly handed over when Core starts.
- **`Manual` Play vs `Auto` Takeover & `Reclaim Control` Key-Release Guarantee**:
  - In **`Manual`** mode, you interact directly with the embedded browser (mouse, wheel, keyboard, Pointer Lock 3D camera, and address bar).
  - In **`Auto`** mode, Baseware's `epoch` control gate blocks human passthrough input while Shiori and `perception.py` drive the page via `screen.capture`, `page.*`, `keyboard.*`, `mouse.*` (including `mouse.moveRelative` for Pointer Lock), and `input.play`.
  - Clicking **Reclaim Control** (or running `ludens auto off`) immediately cancels any in-flight `input.play` sequence and triggers `release(epoch)` → `session.releaseAll`, releasing every held key and mouse button so no input ever stays stuck.
- **Browser size** is available next to the address bar in Manual mode. Choose **Fit panel**, **Desktop** (1280 × 720), **Phone · portrait** (390 × 844), **Tablet · portrait** (768 × 1024), or **Custom** (240–3840 pixels per side). Each workspace remembers its choice. Fixed sizes set the page viewport without emulating a mobile OS or touch input. Dragging the divider preserves the page layout, and screenshot pixels map directly to mouse coordinates.
- **Unified `<DeviceViewport />` & Web Console `/viewport` Streaming**:
  - In **Fit panel**, Gludens Desktop attaches the native `WebContentsView` to the workbench. For fixed sizes and overlapping dialogs it uses an in-process canvas, scales the image proportionally, and maps pointer positions back to the browser.
  - In **Web Console, mobile browsers, or remote clients**, `<DeviceViewport />` connects to `ludens-server`'s HMAC-authenticated `/viewport` binary WebSocket stream (rendering frames via `createImageBitmap` with drop-oldest backpressure) and forwards `Manual` mouse, wheel, keyboard, and Pointer Lock input back to the host.
  - **Immersive mode** collapses the sidebar. Drag the floating pod away from the controls you need. Returning to **Split View** keeps both the fixed size and your draft.

## 2. Built-in Desktop Target (`cua`)

Gludens also ships with the built-in `cua` (`builtin:cua`) desktop automation driver and a default `local-desktop` machine entry over `stdio` MCP transport. It works out of the box with zero external driver package:

```sh
ludens workspace init --name desktop-monitor --driver cua
cd "$HOME/.ludens/workspaces/desktop-monitor"
ludens workspace up
```

If you want `cua` to launch a custom server command, pass `--cua-command <path>` to `ludens workspace init` or set `cuaCommand` in `ludens.json` (or `--cua-command <path>` when running `baseware serve --driver cua` directly).

To test the built-in desktop target from a terminal while running:

```sh
ludens-core controller list
ludens-core controller controller/screenshot --help
```

## 3. Five Transports & Driver Packages

Baseware separates driver manifests (`~/.ludens/drivers.json`) from controlled machine definitions (`~/.ludens/machines.json`), supporting five transport protocols across local and remote nodes:

| Transport | Typical Target | Key Parameters / CLI Flags |
| --- | --- | --- |
| `stdio` | Built-in `browser` / `cua` desktop drivers or local subprocess driver | `--driver browser [--initial-url <url>]`, `--driver cua [--cua-command <path>]`, or `--transport stdio` |
| `bridge` | Local or LAN TCP line-protocol device / simulator / hardware bridge | `--transport bridge --host <host> --port <n>` |
| `ssh` | Remote host exposed over SSH stdio tunnel (`ssh -o BatchMode=yes`) | `--transport ssh --ssh-host <host> --ssh-user <user> --ssh-port <n> --ssh-identity <path> --ssh-command <cmd>` |
| `http` | Streamable HTTP MCP device or service endpoint | `--transport http --url <url>` |
| `sse` | Server-Sent Events MCP endpoint | `--transport sse --url <url>` |

### Installing & Discovering External Driver Packages

External drivers are loaded via `--driver <id> --driver-package <spec>` (or stored in `~/.ludens/drivers.json` via Console **Devices**). `<spec>` supports three formats:

1. **npm package**: e.g. `@scope/driver-pkg@1.2.0` (cached under `~/.local/state/ludens/baseware/drivers/` or `$XDG_STATE_HOME/ludens/baseware/drivers/`)
2. **GitHub repository**: e.g. `github:org/repo#commit-sha`, HTTPS URL, or `git@github.com:org/repo.git#rev` (pin exact commit SHAs for reproducible runs)
3. **Local directory or entry module**: e.g. `file:/abs/path/to/driver` or `file:./drivers/my-driver`

Before wiring an external driver into a workspace, validate its exported `DriverRegistration` manifest without connecting to hardware:

```sh
baseware driver discover --package 'file:/path/to/my-driver'
```

`baseware driver discover` installs dependencies and imports the package entry to emit the validated `DriverManifest` JSON, without calling `load()`. Because package installation scripts and module top-level code still execute locally during discovery, only inspect and load driver packages from trusted sources.

## 4. Managing Drivers & Nodes in Console (`Devices`, `?view=baseware`)

Open **Devices** (`?view=baseware`, titled **Devices & Nodes · Baseware**) in the Console sidebar to configure drivers and machines visually without hand-editing JSON:

- **Driver Packages tab**: Lists installed and workspace-local driver packages alongside their resolved sources. Click **Add Driver** to register an external npm, GitHub, or `file:` driver into `~/.ludens/drivers.json`.
- **Controlled Devices tab**: Lists all nodes in `~/.ludens/machines.json` plus any synthesized `workspace-default` endpoint. Click **New Machine** to add a `stdio`, `bridge`, `ssh`, `http`, or `sse` node and save its host, port, URL, or SSH parameters.
- **Node & Controllers drawer tab**: Select any node to test connectivity, activate the primary node or mount multiple nodes concurrently in the active workspace, inspect live controller schemas, and run quick test calls.
- **Daemon & Lease drawer tab**: Inspect Baseware socket status, current `epoch` control lease state, reconnect history, or revoke active device control immediately.

You can also pin the active target device for a workspace in Console **Config** (`?view=perception`) under **Target Device**.

## 5. Multi-Machine Mounting & Tool Routing

A workspace can authorize a pool of controlled machines (`machines.allowed`) and designate one primary machine (`machines.active`) in `ludens.json`. For example:

```json
{
  "driver": "cua",
  "machines": {
    "active": "local-desktop",
    "allowed": ["local-desktop", "lab-bench-ssh", "edge-sensor-http"]
  }
}
```

### Runtime Switching & Mounting via CLI

Switch the primary machine or mount/unmount nodes live without restarting Baseware or your workspace:

```sh
ludens-core machine list
ludens-core machine connect local-desktop lab-bench-ssh
ludens-core machine use lab-bench-ssh
ludens-core machine disconnect edge-sensor-http
```

Equivalent direct `baseware` commands are `baseware machine list`, `baseware machine use <id>`, `baseware machine connect <id> [<id2> ...]`, and `baseware machine disconnect <id>`.

### Routing Controller Calls Across Machines

When multiple machines are mounted concurrently:

- **Primary route (unprefixed)**: `controller/<tool>` routes to the currently active primary machine.
- **Explicit node route (prefixed)**: `controller/<machineId>/<tool>` targets a specific mounted node regardless of which node is primary.

CLI examples:

```sh
ludens-core controller controller/screenshot
ludens-core controller controller/lab-bench-ssh/gpio.read --args '{"pin":4}'
ludens-core controller controller/gpio.read --machine lab-bench-ssh --args '{"pin":4}'
```

Python `ludens_tools` offers matching multi-machine helpers (`machines()`, `use_machine()`, `connect_machines()`, `disconnect_machines()`, and `call(..., machine=...)`):

```python
from ludens_tools import call, connect_machines, machines, use_machine

connect_machines("local-desktop", "lab-bench-ssh")
print(machines())

# Route explicitly to a secondary node while keeping local-desktop primary
telemetry = call("controller/gpio.read", {"pin": 4}, machine="lab-bench-ssh")
use_machine("lab-bench-ssh")
```

## 6. Standalone Baseware CLI & Resilience

When debugging a single hardware adapter outside a workspace, run `baseware` directly in the foreground:

```sh
baseware serve --driver cua --machine-id local-desktop --diagnostics full
```

Useful `baseware` diagnostic and recovery commands:

- `baseware status` / `baseware list`: Inspect connected drivers, mounted nodes, and exported controller count
- `baseware export [--output baseware.json]`: Export the live capability catalog snapshot
- `baseware reconnect [--machine <id>]`: Force a driver reconnect on a dropped node
- `baseware revoke`: Immediately revoke any active hardware control lease (`DISOWN` / `release()`)
- `baseware mcp`: Expose Baseware's controller pool as a standard MCP stdio server

During an active **Auto Run**, if the primary device drops cleanly or crashes, Baseware's background resync loop detects recovery and **Gludens** attempts automatic reconnection before pausing and returning to **Manual Standby** if all reconnect attempts fail. To inspect driver logs or troubleshoot socket disconnects, continue to [Console Operations & Debugging](console-and-debugging.md).
