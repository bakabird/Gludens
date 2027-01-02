# Gludens setup and troubleshooting

[简体中文](../zh/setup.md) · [Back to README](../../README.md)

| Platform | Set up or repair from the repository root | Launch |
| --- | --- | --- |
| macOS | `./setup` | `./run` |
| Windows PowerShell | `.\setup.cmd` | `.\run.cmd` |

Use arrows or numbers, then Enter. Enter skips a `[y/N]` prompt and accepts a `[Y/n]` prompt. Ctrl+C exits. Running the wizard again checks the environment and keeps tasks, recordings and saved Lite preferences.

The launchers follow the system language until you choose a language. Append `--lang en` or `--lang zh` to either command to save a preference. Press **L** in the setup or launch menu to switch between English and Chinese. You can also use the language button in Lite or **Settings → General → Language** in the full desktop app or local web console. These choices share one preference per OS user in `~/.gludens/locale`. Reopen the menu or refocus the client to pick up changes. Remote sessions keep their preference in the browser.

## First run

1. If Bun 1.4+ is missing, follow the bootstrap prompt. Setup uses [Homebrew](https://brew.sh/) on macOS and [WinGet](https://learn.microsoft.com/windows/package-manager/winget/) on Windows. Install the package manager first or install the tools manually below.
2. Press Enter for browser games. Choose the second option to install CUA Driver for whole browser windows and desktop apps, or install it later in Lite. Both setup options use Electron. Its first download can take time.
3. Review the missing tools and confirm installation. Setup then installs project dependencies from the lockfiles. If a new tool still appears missing, open a new terminal and check for older versions earlier on PATH.
4. Reuse an existing vision model or sign in with a built-in provider using an account or API key. The terminal hides key input and OMP manages credentials. Choose “稍后配置” to configure later. You can open Lite but will need a model to play. A saved Lite preference takes priority over the desktop default.
5. The optional connection test sends a built-in image and short prompt only after confirmation. This can use quota. Skipping checks local configuration only. If the request fails, check the proxy, model access and quota. Setup does not automatically repeat the inference request.
6. Setup encodes and decodes a temporary H.264 video with silent AAC audio. It captures neither the desktop nor the microphone. You can launch Lite immediately afterwards.

## Manual installation and recovery

Run only the commands for missing tools. Use [Bun](https://bun.sh/docs/installation) 1.4+ and Node.js 22.13+. Skip Python installation if Python 3.12+ is already available.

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

**Project commands for both platforms**

```sh
uv python install 3.12
bun install --frozen-lockfile
uv sync --project core/python --frozen --inexact
```

- **Interrupted Electron download.** Check your connection and proxy, then retry the Bun command above. If the package is present but the binary is missing, run `node desktop/node_modules/electron/install.js` or `node node_modules/electron/install.js` for a root installation. Check for `ELECTRON_SKIP_BINARY_DOWNLOAD`. [Electron installation guide](https://www.electronjs.org/docs/latest/tutorial/installation)
- **Python dependencies.** Run `uv python list` to check versions and retry the sync. [uv installation guide](https://docs.astral.sh/uv/getting-started/installation/)
- **Recording.** Check `ffmpeg -encoders` for `libx264` and `aac`. If you set `LUDENS_FFMPEG`, check that executable. Relaunch setup and the client from a new terminal after changing environment variables.
- **Control browser** and **Desktop app**. To control a whole window, select it in Lite. If CUA Driver is missing, select **Install now** and confirm. Lite downloads and verifies the installer scripts, then checks for the driver after installation. You can also [install CUA Driver manually](https://cua.ai/docs/cua-driver/quickstart). On macOS, new driver installations require 14+. Run `xcode-select --install` if Swift is missing. Run `cua-driver permissions grant`, grant Accessibility and Screen Recording to the driver, allow screen capture for the desktop client and restart it. Windows requires Windows PowerShell 5.1.
- **Without CUA Driver.** Select **Open URL** to use the built-in browser. To use an existing Edge tab on Windows, select **Control browser** and [pair the Edge extension](tutorials/devices.md#control-one-edge-tab-in-the-background-on-windows). On Windows, only the built-in browser records sound.

## Custom model providers

The wizard configures built-in providers only. To use a vision model compatible with Chat Completions, add a separate provider to `models.yml` in the default OMP user directory, `~/.omp/agent/` on macOS or `%USERPROFILE%\.omp\agent\` on Windows. Merge the example into the existing `providers` mapping. Replace the URL and model ID and keep existing providers intact.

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

Set `MY_VISION_API_KEY` in the same user directory’s `.env` file. It stores plain text. Restrict access to your account and keep keys out of the repository. Send game images only to trusted providers. Restart Lite and select the new model there. Custom providers and overridden built-in names are hidden in the wizard.
