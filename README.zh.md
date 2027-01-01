# <picture><source media="(prefers-color-scheme: dark)" srcset="client/public/brand/ludens-mark-dark.svg"><img src="client/public/brand/ludens-mark-light.svg" width="28" height="28" alt=""></picture> Gludens · AI 游戏试玩与录像

[English](README.md) · **简体中文** · [官网](https://bakabird.github.io/Gludens/?lang=zh)

https://github.com/user-attachments/assets/2eb278e1-bff8-44ce-8181-a23a5c0242cc

*45 秒演示 · 看 Gludens Lite 试玩 [Backpack Hero](https://thejaspel.itch.io/backpack-hero)，对比 10 分 30 秒的完整录像和 5 分 16 秒的精简版。*

输入游戏网址或选择一个应用窗口，指定模型、时长和玩法，AI 就会自主试玩。每次有操作的试玩结束后，Lite 会生成两份 MP4。**完整版**保留全过程，**精简版**剪掉操作之间的等待，保留每一步和游戏反馈。

默认分支 `dev` 提供新增的 Lite 客户端，也保留完整桌面端。`main` 仅用于手动同步上游 [Arkevo-Lab/Ludens](https://github.com/Arkevo-Lab/Ludens)。上游更新经过适配和测试后再合入 `dev`。

## 这个分支改进了什么

| 改进 | 使用体验 |
| --- | --- |
| 任务式试玩 | 在同一页新建任务、设置模型和时长、查看实时画面。可以保存模型偏好，也可以从历史记录回填参数，换个模型或提示再玩一遍。 |
| 横竖屏适配 | 内置浏览器可选手机竖屏（390 × 844）或桌面横屏（1280 × 720）。画面和输入使用同一套坐标，拖动时保持按下，到终点再松开。 |
| 后台操作 | 在 Windows 上，可配对 Edge 扩展来操作单个标签页。选择整个浏览器窗口或其他应用窗口时，Lite 通过 CUA 发送操作。 |
| 减少操作间的等待 | 模型用短指令完成点击、拖动、绕圈、滚动和按键。每批操作后自动返回画面，本地检测目标区域的变化。长动作执行期间，模型可以根据预览规划下一步。 |
| 复用成功手势 | 模型确认操作有效后，可以在本次任务中复用。例如，重复绕圈时可以沿用上次的圆心和半径，只改变圈数和方向。 |
| 录制与故障处理 | 同步录制游戏画面和声音，标出光标移动、点击和拖动。模型连接短暂重置时允许有限重试。采集异常时，若编码器仍可用，Lite 会尝试保存已录部分。 |

## 开始第一次试玩

在仓库根目录运行一次初始化向导。之后直接用启动菜单。

| 平台 | 首次配置或修复 | 日常启动 |
| --- | --- | --- |
| macOS | `./setup` | `./run` |
| Windows PowerShell | `.\setup.cmd` | `.\run.cmd` |

[Windows Server 2025 上的 GitHub Actions 测试](https://github.com/bakabird/Gludens/actions/runs/52968590330)已通过。`setup.cmd` 完成了浏览器模式的初始化和 MP4 编解码检查，`run.cmd` 成功启动了 Lite、完整桌面端和 Web 控制台。

默认选择浏览器游戏。需要操作应用窗口时再选“浏览器游戏 + 电脑应用”。向导会列出缺失工具，经确认后安装，引导你配置视觉模型并验证 MP4 录像。真实模型测试可跳过。遇到下载或授权问题，请看[安装、排错与自定义模型指南](docs/zh/setup.md)。

向导结束时可以直接打开 **Gludens Lite**。在日常启动菜单中，回车或输入 `1` 启动 Lite，`2` 打开完整桌面端，`3` 打开 Web 控制台，`q` 退出菜单。

1. 点击 **新建任务**。有网址时，选 **内置浏览器**。想使用已打开的网页，选 **浏览器窗口**。操作其他程序时，选 **电脑应用**。
2. 选择运行模型，设置自主运行时长（1 秒至 24 小时）。在 **模型设置** 中可以调整模型支持的推理强度和服务档位。
3. 填写可选的 **游玩提示**，点击 **开始运行**。留空时，模型默认优先展示手动玩法。
4. 在 **任务记录** 中回放或下载录像。点击 **回填参数** 可以新建相同配置的任务，保留原记录和录像。

试玩 [Backpack Hero](https://thejaspel.itch.io/backpack-hero) 时，可以试试这段**游玩提示**。

> 先把武器和盾牌拖进背包。战斗时观察敌人的下一步行动，尝试攻击和防御。获胜后挑一件战利品，如果背包放不下，就手动调整物品的位置。

## 一次试玩，两份 MP4

| 版本 | 保留的内容 | 文件名 |
| --- | --- | --- |
| 完整版 | 从开始到结束的原速画面，包括模型思考和游戏等待时间 | `<任务 ID>.mp4` |
| 精简版 | 每次操作前 1 秒、操作全过程和结束后 1.5 秒。重叠片段自动合并，音画同步剪辑，动作保持原速 | `<任务 ID>-compact.mp4` |

两版均为 H.264、15 帧/秒，音轨为 48 kHz 双声道 AAC。没有操作或精简版导出失败时，仍可使用已生成的完整版。

通过 `./run` 启动桌面端时，录像默认保存在 `~/.gludens-dev/lite/recordings/`。指定 `LUDENS_HOME` 后，路径为 `<LUDENS_HOME>/lite/recordings/`。

### 六款网页游戏实测

同一批试玩的完整录像共 **33 分 30 秒**，精简后共 **16 分 39 秒**。下表时长按秒取整，实际剪掉多少取决于操作间隔。

| 游戏 | 完整版 | 精简版 | 录到的玩法 |
| --- | ---: | ---: | --- |
| [Sort the Court!](https://graebor.itch.io/sort-the-court) | 05:00 | 01:47 | 接待访客、做出不同选择、观察资源和跨日结算 |
| [Backpack Hero](https://thejaspel.itch.io/backpack-hero) | 10:30 | 05:16 | 拖放装备、回合战斗、扩充背包和挑选战利品 |
| [The Final Earth 2](https://flori9.itch.io/the-final-earth-2) | 07:00 | 03:59 | 建设、生产、分配工人和查看居民需求 |
| [TRACE](https://colorbomb.itch.io/trace) | 04:00 | 01:51 | 切换视角、收集道具和尝试解锁机关 |
| [Duplicators](https://competor.itch.io/duplicators) | 03:30 | 01:35 | 复制角色、推箱和开门 |
| [Deepest Sword](https://cosmicadventuresquad.itch.io/deepest-sword) | 03:30 | 02:12 | 调整挥剑角度、借力攀爬和挑战巨龙 |

## 录制范围与平台限制

- **内置浏览器**为每个任务创建独立会话，只录制目标页面及其声音，不采集麦克风或整台桌面。
- **浏览器窗口**支持选择整个窗口。在 Windows 上还可以[配对 Edge 扩展](docs/zh/tutorials/devices.md#在-windows-上后台操作一个-edge-标签页)，直接选择单个标签页，无需安装 CUA Driver。
- 操作整个浏览器窗口或**电脑应用**需要 CUA Driver。若缺少驱动，点击 **立即安装** 并确认。一次只能运行一个窗口或标签页任务。保持目标窗口打开且大小不变。部分游戏会忽略后台输入。
- **macOS 13+** 需要屏幕录制和辅助功能权限。画面只取所选窗口，声音按应用采集，同一应用的其他窗口也可能被录入。
- **Windows** 的浏览器窗口、Edge 标签页和电脑应用仅录制画面，不采集声音。上述启动测试未覆盖后台操作和单窗口录像。

目标画面会发送给所选模型。请选择可信的游戏页面或窗口，避免显示个人信息。更多设置见[试玩与录像指南](docs/zh/tutorials/devices.md#用-gludens-lite-录制网页或电脑游戏)。

[MIT 许可证](LICENSE)
