# Gludens setup and troubleshooting

[简体中文](../zh/setup.md) · [Back to README](../../README.md)

| Platform | Set up or repair from the repository root | Launch |
| --- | --- | --- |
| macOS | `./setup` | `./run` |
| Windows PowerShell | `.\setup.cmd` | `.\run.cmd` |

The prompts are in Chinese. Use arrows or numbers, then Enter. Enter skips a `[y/N]` prompt and accepts a `[Y/n]` prompt. Ctrl+C exits. Running the wizard again checks the environment and keeps tasks, recordings and saved Lite preferences.

## First run

1. If Bun 1.4+ is missing, follow the bootstrap prompt. Setup uses [Homebrew](https://brew.sh/) on macOS and [WinGet](https://learn.microsoft.com/windows/package-manager/winget/) on Windows. Install the package manager first or install the tools manually below.
2. Press Enter for browser games. Choose the second option to add desktop apps now, or run the wizard again later. Both modes use Electron. Its first download can take time.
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
- **Desktop apps.** Setup checks for CUA Driver and asks separately before installing it. The current driver requires macOS 14+ for a new installation. Run `xcode-select --install` if Swift is missing. Follow the prompt to run `cua-driver permissions grant`, allow Accessibility and Screen Recording for the driver, allow screen capture for the desktop client and restart it. Windows requires Windows PowerShell 5.1. Lite does not capture app audio on Windows. The Windows setup and launch tests did not cover background input through CUA. You can skip this step and play browser games. [CUA Driver installation guide](https://cua.ai/docs/cua-driver/quickstart)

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
