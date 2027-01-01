# <picture><source media="(prefers-color-scheme: dark)" srcset="client/public/brand/ludens-mark-dark.svg"><img src="client/public/brand/ludens-mark-light.svg" width="28" height="28" alt=""></picture> Gludens · AI game playtesting and recording

**English** · [简体中文](README.zh.md) · [Website](https://bakabird.github.io/Gludens/?lang=en)

https://github.com/user-attachments/assets/a48d735f-293e-4f26-b1b1-43b2d6f4a8e3

*45-second demo · Watch Gludens Lite play [Backpack Hero](https://thejaspel.itch.io/backpack-hero) and compare the full 10:30 recording with the 5:16 compact cut.*

Enter a game URL or pick an application window, choose a model and a time limit, and tell the agent what to try. Each run with recorded actions produces two MP4s. **Full** keeps the entire session. **Compact** cuts idle time between actions while keeping each move and the game's immediate response.

Use the default branch, `dev`, for Lite and the full desktop client. We manually sync `main` with [Arkevo-Lab/Ludens](https://github.com/Arkevo-Lab/Ludens) and bring upstream changes into `dev` after adapting and testing them.

## What this fork changes

| Improvement | How it works |
| --- | --- |
| Task-based playtesting | Create a task, configure the model and duration, and watch the live preview on one screen. Save model preferences or reuse a previous task’s settings to try a different model or prompt. |
| Portrait and landscape play | In the built-in browser, choose a phone viewport (390 × 844) or a desktop viewport (1280 × 720). Frames and input share the same coordinates. Drags keep the button pressed until the pointer reaches its destination. |
| Background control | On Windows, pair the Edge extension to control a single tab. Lite uses CUA for entire browser windows and other apps. |
| Less waiting between actions | Short commands cover clicks, drags, circles, scrolling and keystrokes. Each batch returns a fresh frame. Lite checks for changes in the target region locally, and the agent can plan its next move from a preview during longer actions. |
| Reusable gestures | Once the agent confirms a gesture worked, it can reuse it within the same task. For example, it can keep the center and radius of a circular motion while changing the direction and number of turns. |
| Recording and recovery | Lite records synchronized game audio and video with pointer motion, click feedback and drag indicators. It allows bounded retries after transient model connection resets. If capture fails while the encoder is still healthy, Lite tries to save the footage recorded so far. |

## Run your first playtest

Run the setup wizard once from the repository root. Use the launcher on subsequent runs.

| Platform | Set up or repair | Launch |
| --- | --- | --- |
| macOS | `./setup` | `./run` |
| Windows PowerShell | `.\setup.cmd` | `.\run.cmd` |

In a [GitHub Actions run on Windows Server 2025](https://github.com/bakabird/Gludens/actions/runs/52968590330), `setup.cmd` completed browser mode setup and verified MP4 encoding and decoding. `run.cmd` launched Lite, the full desktop client and the web console successfully.

Browser games are selected by default. Choose the second option to add desktop apps. The wizard lists missing tools, asks before installing them, helps you configure a vision model and checks MP4 recording. You can skip the live model test. See the [setup, troubleshooting and custom model guide](docs/en/setup.md) for details.

The wizard can open **Gludens Lite** when it finishes. In the launcher, press Enter or choose `1` for Lite, `2` for the full desktop client, `3` for the web console or `q` to quit.

1. Select **New task**. Choose **Built-in browser** to enter a URL, **Browser window** to use an open page, or **Desktop app** to control another program.
2. Pick a model and set a duration from one second to 24 hours. **Model settings** lets you adjust reasoning effort and service tier where supported.
3. Optionally add **Play instructions**, then select **Start run**. By default, the agent favors manual gameplay over shortcuts.
4. Open **Task history** to watch or download recordings. **Reuse settings** fills in a new task without changing the original run or its recordings.

Try these **Play instructions** for [Backpack Hero](https://thejaspel.itch.io/backpack-hero).

> Drag a weapon and a shield into the backpack. Watch what the enemy plans to do next and try both attacking and blocking. After you win, pick one piece of loot. If it doesn't fit, rearrange the items by hand to make room.

## One playtest, two MP4s

| Version | What it keeps | Filename |
| --- | --- | --- |
| Full | The entire session at original speed, including model thinking time and in-game waits | `<task-id>.mp4` |
| Compact | One second before each action, the entire action and 1.5 seconds afterward. Overlapping clips merge, audio and video are cut together, and actions play at original speed | `<task-id>-compact.mp4` |

Both versions use H.264 at 15 fps with a 48 kHz stereo AAC track. If there are no actions or the compact export fails, the completed full recording remains available.

The desktop client launched with `./run` saves recordings in `~/.gludens-dev/lite/recordings/` by default. Set `LUDENS_HOME` to use `<LUDENS_HOME>/lite/recordings/` instead.

### Results from six browser games

These runs produced **33 min 30 sec** of full recordings and **16 min 39 sec** of compact recordings. Durations are rounded to the nearest second. The amount removed depends on how far apart the actions are.

| Game | Full | Compact | Gameplay captured |
| --- | ---: | ---: | --- |
| [Sort the Court!](https://graebor.itch.io/sort-the-court) | 05:00 | 01:47 | Visitor requests, different decisions, resource changes and daily summaries |
| [Backpack Hero](https://thejaspel.itch.io/backpack-hero) | 10:30 | 05:16 | Moving equipment, turn-based combat, backpack expansion and loot selection |
| [The Final Earth 2](https://flori9.itch.io/the-final-earth-2) | 07:00 | 03:59 | Construction, production, worker assignments and resident needs |
| [TRACE](https://colorbomb.itch.io/trace) | 04:00 | 01:51 | Changing viewpoints, collecting items and trying puzzle locks |
| [Duplicators](https://competor.itch.io/duplicators) | 03:30 | 01:35 | Duplicating characters, pushing blocks and unlocking gates |
| [Deepest Sword](https://cosmicadventuresquad.itch.io/deepest-sword) | 03:30 | 02:12 | Adjusting sword swings, climbing with the blade and confronting the dragon |

## Capture scope and platform limits

- **Built-in browser** tasks use isolated sessions. Lite captures the target page and its audio only. It does not record the microphone or the entire desktop.
- **Browser window** lets you select an entire window. On Windows you can also [pair the Edge extension](docs/en/tutorials/devices.md#control-one-edge-tab-in-the-background-on-windows) to select a single tab without CUA Driver.
- Entire browser windows and **Desktop app** tasks require CUA Driver. If the driver is missing, choose **Install now** and confirm. Only one window or tab task can run at a time. Keep the window open at its original size. Some games ignore background input.
- **macOS 13+** requires Screen Recording and Accessibility permissions. Video is limited to the selected window. Audio capture covers the app, so other windows of the same app may be audible.
- **Windows** records browser windows, Edge tabs and desktop apps without sound. The launch tests above did not cover background input or single-window recording.

The selected model receives images of the target. Choose a trusted game page or window and keep personal information out of view. See the [playtesting and recording guide](docs/en/tutorials/devices.md#record-a-browser-or-desktop-game-in-gludens-lite) for setup details.

[MIT License](LICENSE)
