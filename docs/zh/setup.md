# Gludens 初始化与排错

[English](../en/setup.md) · [返回 README](../../README.zh.md)

| 平台 | 在仓库根目录初始化或修复 | 日常启动 |
| --- | --- | --- |
| macOS | `./setup` | `./run` |
| Windows PowerShell | `.\setup.cmd` | `.\run.cmd` |

使用方向键或数字选择，按回车确认。遇到 `[y/N]` 时直接回车会跳过，`[Y/n]` 时回车会同意。按 Ctrl+C 退出。再次运行会重新检测环境，保留已有任务、录像和 Lite 模型偏好。

首次运行默认跟随系统语言。也可在启动或初始化命令后加 `--lang zh` 或 `--lang en` 并保存选择。 在初始化或启动菜单按 **L** 切换中英文。也可以点击 Lite 顶栏的语言按钮，或在完整版和本机 Web 控制台的 **设置 → 常规 → 语言** 中切换。同一系统用户的选择保存在 `~/.gludens/locale`，重新打开菜单或切回客户端窗口即可同步。远程连接的语言偏好仅保存在浏览器中。

## 首次配置

1. 若缺少 Bun 1.4+，先按提示安装。macOS 使用 [Homebrew](https://brew.sh/)，Windows 使用 [WinGet](https://learn.microsoft.com/windows/package-manager/winget/)。缺少包管理器时请先按对应指南安装，或手动安装下列工具。
2. 默认回车选择浏览器游戏。第二项可为整个浏览器窗口和桌面应用安装 CUA Driver，也可以稍后在 Lite 中补装。两种安装选项都使用 Electron，首次下载可能较慢。
3. 核对缺失工具列表并确认安装。向导随后按锁文件安装项目依赖。一个工具装好后若仍找不到，请重新打开终端，检查 PATH 中是否有更旧的版本排在前面。
4. 复用已有视觉模型，或通过内置服务商登录、输入 API Key。密钥输入时不回显，由 OMP 管理。选择“稍后配置”可以先打开客户端，试玩前仍需配置模型。Lite 中手动保存的模型优先于桌面端默认值。
5. 可选的连接测试只在确认后向所选模型发送内置小图和简短提示，可能消耗额度。跳过时仅确认本地配置。失败时请检查网络代理、模型权限和额度。向导不会自动重复推理请求。
6. 录像检查使用临时生成的画面和静音轨，编码并解码 H.264 和 AAC，不采集桌面或麦克风。结束后可以直接启动 Lite。

## 手动安装与恢复

以下命令只需执行缺失的部分。[Bun](https://bun.sh/docs/installation) 需要 1.4+，Node.js 需要 22.13+。已有 Python 3.12+ 时跳过 Python 安装。

**macOS**

```sh
brew install oven-sh/bun/bun
brew install node uv ffmpeg
```

**Windows PowerShell**

```powershell
winget install --id Oven-sh.Bun --exact --source winget
winget install --id OpenJS.NodeJS.LTS --exact --source winget
winget install --id astral-sh.uv --exact --source winget
winget install --id Gyan.FFmpeg --exact --source winget
```

**两个平台共用的项目命令**

```sh
uv python install 3.12
bun install --frozen-lockfile
uv sync --project core/python --frozen --inexact
```

- **Electron 下载中断**。检查网络和代理，重试上面的 Bun 命令。若 Electron 包已存在但缺少可执行文件，可运行 `node desktop/node_modules/electron/install.js`。如果包位于根目录，使用 `node node_modules/electron/install.js`。检查是否设置了 `ELECTRON_SKIP_BINARY_DOWNLOAD`。[Electron 安装指南](https://www.electronjs.org/docs/latest/tutorial/installation)
- **Python 依赖失败**。用 `uv python list` 查看版本，再重试同步。[uv 安装指南](https://docs.astral.sh/uv/getting-started/installation/)
- **录像失败**。用 `ffmpeg -encoders` 检查是否包含 `libx264` 和 `aac`。若设置了 `LUDENS_FFMPEG`，请检查其指向的可执行文件。更改环境变量后要从新终端重新启动向导和客户端。
- **接管浏览器** 和 **桌面应用**。在 Lite 中选择要操作的整个窗口。若缺少 CUA Driver，点击 **立即安装** 并确认。Lite 会下载并校验安装脚本，安装后自动重新检测。也可按 [CUA Driver 安装指南](https://cua.ai/docs/cua-driver/quickstart) 手动安装。macOS 新安装当前驱动需要 14+，缺少 Swift 时运行 `xcode-select --install`。运行 `cua-driver permissions grant`，为驱动开启辅助功能和屏幕录制，允许桌面端录制屏幕后重启。Windows 需要 Windows PowerShell 5.1。
- **无需 CUA Driver 的用法**。选择 **打开网址** 即可使用内置浏览器。在 Windows 上使用已打开的 Edge 标签页时，选择 **接管浏览器** 并[配对 Edge 扩展](tutorials/devices.md#在-windows-上后台操作一个-edge-标签页)。Windows 上只有内置浏览器录制声音。

## 自定义模型服务

向导只配置内置服务商。若使用兼容 Chat Completions 的视觉模型，可在 OMP 默认用户目录 `~/.omp/agent/`（Windows 为 `%USERPROFILE%\.omp\agent\`）的 `models.yml` 中添加独立服务商。将下例合并到已有的 `providers` 中，替换示例地址和模型 ID，避免覆盖已有服务商。

```yaml
providers:
  my-vision:
    baseUrl: https://example.invalid/v1
    api: openai-completions
    apiKey: MY_VISION_API_KEY
    models:
      - id: your-vision-model
        name: My vision model
        input: [text, image]
```

在同一用户目录的 `.env` 中设置 `MY_VISION_API_KEY`。该文件是明文，请仅允许本人访问，勿将密钥放进项目仓库。只向可信服务发送游戏画面。重启后在 Lite 中选择新模型。自定义服务及被覆盖的同名内置服务不会出现在向导中。
