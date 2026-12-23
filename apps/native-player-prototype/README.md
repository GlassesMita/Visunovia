# Visunovia 原生播放器 · Windows x64

在编辑器选择「文件 → 导出 Windows 原生试玩版…」，指定工程外的新目录。第 7 版模板只接受 VNPN/4。VNPN/1、VNPN/2、VNPN/3 和 Electron 游戏请从源工程重新导出。新包要和当次生成的播放器一起分发，玩家解压后双击 `Visunovia.Native.exe`。

从第 6 版升级时，在仓库根目录执行 `npm run player:build:native` 重建模板。第 7 版修正了剧情延时、回标题、角色换位和读档行为，导出器会拒绝旧模板。已发行的游戏仍可使用原配播放器。

重命名节点后，可在工程根目录的 `manifest.json` 中加入 `{"saveAliases":{"start":{"oldLine":"newLine"}}}`。读取 `start` 场景的旧存档时，当前节点和调用栈中的返回节点都先尝试原 ID，找不到时再查一次映射。每个旧 ID 都应直接指向现存节点。原生导出会检查目标，读档定位失败会保留当前进度。

安装 Player 依赖和 .NET 10 SDK 后，运行 `npm run player:test:parity` 即可用同一组场景核对 JS 和 C# 的角色、变量、延时、脚本命令、换场与回标题行为。

| 导出方式 | 适用情况 |
| --- | --- |
| 公开免口令（默认） | 离线启动，无需账户、设备注册或系统 .NET。整套文件可以复制。 |
| 绑定接收方（可选） | 制作者选择收件人公钥，玩家在原 Windows 账户离线运行。 |
| 启动口令（可选） | 输入单独约定的启动口令。与公开版使用相同的签名、分片和 AOT 脚本验证。 |
| 明文试玩版 | 仅无脚本工程可用，不用于正式发行。 |

## 分卷发行

默认按**压缩后的实际载荷**分卷，目标为 128 MiB。主题和其余内容各达到 8 MiB 时，导出器会将主题分离到 `Theme.Part*.vnpkg`。较小项目按总量分卷，未超过目标只生成 `game.vnpkg`。主包包含签名索引和部分或全部数据。较大项目可能有如下结构，另外保留许可文件及按需选装的 SDL3。

```text
Visunovia.Native.exe
game.vnpkg
Script.Host/
    VNScriptHost.exe
Game.Data/
    Assets.Part0001.vnpkg
    Assets.Part0002.vnpkg
    Theme.Part0001.vnpkg
```

- [分卷规划](../player-desktop/lib/nativeVolumes.cjs)在实际压缩结束后计算切点。优先选目标附近的完整资产边界，过大的资产可以跨卷。切点限制在围绕平均位置的窗口内，避免过小的尾卷。每个分包的物理字节数都不同，包括主包。目标容量只计算数据，不包含主包的签名索引或分卷的 24 字节卷头。
- `--volume-kib` 允许指定 16384 到 1048576 KiB，最多 1024 个外部卷。使用 `--single` 禁用分卷。目录名默认 `Game.Data`，可用 `--data-dir Studio.Content` 改成其他 PascalCase.Name 名称。目录名随索引签名，发布后请保留。
- [挂载程序](NativePackage.Volumes.cs)先验证主包，再递归枚举所有外部 `.vnpkg`，按签名目录中的卷标识和长度建立统一索引。外部卷允许改名或移入子目录。拒绝缺卷、多余卷、异版卷、重复卷、链接和超过 16 层的子目录。长度不变的载荷损坏在首次读取受影响分片时被拒绝。
- 每次只读需要的分片。跨卷直接填充同一密文缓冲区。不会在磁盘拼回整包，也不会启动时扫描全部素材内容。当前没有增量补丁或同名覆盖。
- 主题卷包括 `Theme/Stage.json` 中的编译后样式、布局和交互开关，以及 PNG 和字体。它与主包共用本次发行的签名索引。缺卷或混用不同发行的卷会阻止启动。改主题后要重新导出整套文件。`--single` 仍会将主题与剧情放入同一文件。

### 分卷与加密的参考

本机《PUKEY GODDESS SHOT TRICK》1.0.2.3104 的安装目录同时包含 Pak 和 IoStore。只读取了文件属性和容器公开元数据，没有启动游戏、解包或读取资产。

| 文件 | 字节数 | 元数据所示 |
| --- | ---: | --- |
| 主包 `.pak` | 592,471,391 | Pak 版本 12，索引没有设置加密标志 |
| 主容器 `.utoc` 与 `.ucas` | 849,459 与 390,163,568 | 目录版本 8，启用压缩和索引，未设置容器加密或签名标志 |
| 全局容器 `global.utoc` 与 `global.ucas` | 842 与 3,485,872 | 目录版本 8，未设置压缩、索引、加密或签名标志 |

Epic 的 [IoStore 标志](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Core/EIoContainerFlags) 将索引、压缩、加密和签名分别记录。[项目设置](https://dev.epicgames.com/documentation/unreal-engine/project-section-of-the-unreal-engine-project-settings)也区分 Pak 索引加密与资产加密。以上观察不能证明每个资源的保护状态，也无法据此断定该游戏采用了特定加密算法。

VNPN/4 将索引和数据在逻辑上分开。小型游戏把两者保存在一个文件中，减少分发文件数。使用 129 MiB 测试素材跨过默认阈值时，两份文件分别为 64,295,880 和 71,019,096 字节。[分卷回归测试](../../tests/native-device-recipient/layers.cjs)还覆盖了缺卷、重复、跨发行错配与损坏拒绝。

## 窗口、主题与 SDL3

所有原生游戏默认注册同一个 Win32 窗口类 `VisunoviaWndClass`，标题栏随作品变化。编辑器导出设置的「窗口类名」留空即可。需要独立标识时填写自定义值，命令行使用 `--window-class Studio.Game`。名称最多 255 个 UTF-16 单元，不接受以 `#` 开头、首尾空白或控制字符。该值跟随游戏包，在创建主窗口前读取。测试日志中的 `Window class=` 由 `GetClassNameW` 实际读回。

默认由 Direct2D 软件渲染到 32 位 DIB，Win32 呈现。构建模板时可以加 `-WithSdl3` 获取并校验 [SDL3 3.4.22 Windows x64 发布包](https://github.com/libsdl-org/SDL/releases/tag/release-3.4.22)。已缓存的 SDL3 可在后续构建中复用。编辑器勾选「使用 SDL3 呈现画面」或指定 `--sdl3` 才会向游戏目录复制 `SDL3.dll` 和 `licenses/SDL3/LICENSE.txt`，共 2.744 MiB。参见 [SDL 许可](https://www.libsdl.org/license.php)。

```powershell
powershell.exe -NoProfile -File apps/native-player-prototype/build.ps1 -UseLocalSdk -WithSdl3
node scripts/make-sample-project.cjs build/sdl-sample
npm run player:export:native -- build/sdl-sample --sdl3 --check
npm run player:export:native -- build/sdl-sample -o build/my-sdl-demo --sdl3 --zip
```

[SDL3 呈现器](SdlPresenter.cs)通过 [SDL_CreateWindowWithProperties](https://wiki.libsdl.org/SDL3/SDL_CreateWindowWithProperties) 接入现有 HWND。键鼠、全屏、DPI 和消息循环由 Win32 处理。Direct2D 和 DirectWrite 绘制的同一帧通过 BGRA 纹理交给 SDL_Renderer。初始化或呈现失败时会切回 Win32。排查问题时可设置环境变量 `VISUNOVIA_RENDERER=win32` 临时禁用 SDL3。

### 支持的项目主题

[导出器](../player-desktop/lib/nativeTheme.cjs)读取以下工程文件，将可支持的样式、图片和字体写入明文目录或加密包。[原生播放器](NativeTheme.cs)使用 Direct2D 和 DirectWrite 绘制，不启动浏览器。

- `UI/Theme/theme.css` 支持根级舞台变量、旧版对话框变量、强调色、字号、圆角、透明度和常用颜色格式。使用 `--vn-stage-skin-*` 指定 PNG，支持内嵌 data URL 和相对于 `UI/` 的本地路径。支持的 32 项图片包括舞台、姓名与所属标签、地点、提示图标、快捷栏、弹窗、历史记录和装饰图。
- `@font-face` 中被舞台字体列表引用的第一份有效 `UI/Fonts/*.ttf` 或 `.otf` 随游戏打包，使用 DirectWrite 私有字体集合，无需安装。字体不可用时依次尝试系统字体和 Microsoft YaHei UI。导出前请确认项目字体、美术和其他素材的分发许可。
- `UI/Theme/layout.json` 使用 Core 的布局规范。支持标题、副标题、对齐、位置、菜单配色、开始、读取、退出，以及结局标题和返回按钮。展开式菜单另支持设置和关于。画廊暂未接入。不会执行网页脚本或下载外部 URL。
- 单份 CSS 上限 8 MiB，布局上限 1 MiB，字体上限 64 MiB。单张皮肤图上限 8 MiB、宽高各不超过 8192、总像素不超过 16×1024²。皮肤图合计上限 32 MiB、32×1024² 像素。缺失或无法识别的可选资源会回退，导出时会提示异常资源。

### CSS 舞台布局与 C# 交互

更新后先重新构建原生模板，确认模板的 `themeSchema` 为 1。导出确认和命令行 `--check` 会列出皮肤数、字体来源、菜单类型和交互开关。只含颜色变量的工程也会显示「项目主题」，请同时检查皮肤数量。

[样式编译器](../player-desktop/lib/nativeThemeStyles.cjs)将根级变量和受支持的顶层规则换算到 1280×720 逻辑画布。窗口缩放时由播放器等比缩放。支持 `px`、`%`、`em`、`vw/vh`、`cqw/cqh`、`var`、`calc`、`min`、`max`、`clamp` 以及同组属性的 `!important`。目前不支持通用 DOM、完整的 CSS 级联、媒体查询、任意滤镜和关键帧动画。

| 选择器 | 可调整内容 |
| --- | --- |
| `.vn-character-layer`、`.vn-background`、`.vn-character-layer::after` | 裁剪框、背景框、暗角边距和边框 |
| `.vn-character`、`.vn-pos-left` 等五个站位、`.vn-character[data-speaking="dimmed"]` | 相对舞台定位、尺寸、百分比平移、透明度和亮度 |
| `.vn-location`、`.vn-location::before`、`.vn-namebox`、`.vn-namebox[data-role]::before` | 地点牌与姓名牌的尺寸、锚点、旋转和文字，挂件和所属牌坐标相对父牌计算 |
| `.vn-dialogue-window::before`、`.vn-dialogue-text`、`.vn-dialogue-text::after` | 底板、正文和推进图标的位置与尺寸，字号、行高、字距、字重和颜色 |
| `.vn-quick-menu`、`.vn-quick-button`、`.vn-choices`、`.vn-choice` | 快捷栏位置、徽章尺寸、间距、选项宽度范围和字号，点击区域跟随布局 |
| `.vn-history-screen` 及其 `.vn-history-entry`、`.vn-history-avatar`、`.vn-history-speaker` | 遮罩颜色、最小行高、头像尺寸、文字颜色与大小 |
| `.vn-title-name`、`.vn-title-meta`、`.vn-slot` | 标题与版本文字的颜色和字号，存档槽的文字色和底色 |

在项目的 `UI/Theme/theme.css` 中设置独立站位和字号。左右、中央和两端的选择器分别为 `.vn-pos-left`、`.vn-pos-right`、`.vn-pos-center`、`.vn-pos-farleft`、`.vn-pos-farright`。

```css
:root { --vn-native-script: enabled; }
.vn-stage { --u: min(calc(100cqw / 3000), calc(100cqh / 1350)); }
.vn-pos-left { left: calc(50% - 500 * var(--u)); transform: translateX(-50%); }
.vn-dialogue-text { font-size: calc(45 * var(--u)); letter-spacing: -0.04em; line-height: 1.42; }
```

脚本交互默认关闭。启用后，已由剧情节点引用的 VNScript 可在 `OnEvent` 中读取最近一次菜单操作并更新颜色。

```csharp
var action = Game.GetVariable<string>("ui.action");
Game.SetVariable("ui.text", action == "history" ? "#fddcb4" : "#ebcaa2");
Game.SetVariable("ui.location-color", "#fbdab3");
```

- 颜色键为 `ui.text`、`ui.name-text`、`ui.location-color`、`ui.choice-text`、`ui.dialogue-accent`。支持 `#RRGGBB` 或 `#RRGGBBAA`。颜色随剧情变量存档和恢复，无效值回退到主题。具体显示取决于对应控件是否绘制了该颜色。
- `ui.action` 只读，取值为 `menu`、`history`、`settings`、`hide`、`show`、`auto`、`auto-off`、`skip`、`skip-off`、`save` 或空串。多次操作保留最近一次，在下一个脚本事件消费，读档和重新开始时清空。打开菜单本身不会推进剧情或同步触发脚本。
- 交互通过现有 AOT 脚本宿主的进程管道完成，不开 HTTP 端口。主题包不包含可执行 DLL。没有脚本的项目可以单独使用 CSS。

### 带边框的剧情舞台

同时提供 `dialogue` 和 `vignette` 时启用[居中舞台](Presentation.Dialogue.cs)。以 1280×720 为例，背景和角色裁剪在居中的 1024×576 区域内。说话角色置前，其余角色压暗。旁白隐藏姓名和所属牌。地点牌与上方挂件共用旋转支点，地点清空时整组隐藏。逐字显示按字素切分，换行位置在显示过程中保持不变。首次点击可显示完整台词。

再提供 `btn-log` 即启用[展开式菜单](Presentation.Menu.cs)。悬停展开右上角快捷栏，移出收起，单击可固定。缺少配套图片时使用文字和色块。使用旧模板或只有 17 张图的旧包时，请先更新模板，再从源工程导出，补齐快捷栏和历史记录图片。

- **H 或向上滚动**打开[历史记录](Presentation.History.cs)。滚轮、方向键或 Page Up / Page Down 翻阅，带语音的台词可重播。最多保留本轮 200 条。读档从恢复的台词重新记录。
- **A** 切换自动播放。**K** 确认后快进，仍会执行事件和脚本，遇到选择或等待确认时停止。**Tab** 隐藏界面，点击或按键恢复。
- **右键或 M** 打开游戏菜单，可存读档、返回标题或进入设置。可分别调节主音量、背景音乐、音效、语音、每字间隔和自动播放间隔。确认保存到存档目录的 `preferences.json`，取消或 Esc 撤销本次调整。

## NativeAOT 脚本

Windows 原生发行只支持 NativeAOT。无 C# 节点时省略脚本宿主。制作端使用受限编译策略及 [Roslyn 生成器](../script-host/VNScriptAotHost/RegistryGenerator/RegistryGenerator.cs)生成静态调用入口，将节点引用的 VNScript 编入 [Script.Host/VNScriptHost.exe](../script-host/VNScriptAotHost/Program.cs)。中间程序集留在构建临时目录，正常结束或失败后清理。成品无 CoreCLR、JIT、脚本 DLL 或动态编译接口。编辑器与 Electron 的开发工具仍可使用 .NET 编译器。

脚本引用在导出时映射为包内编号，保留场景与节点 ID 以兼容存档。检查器参数和脚本 ID 仍用于调用。变量支持基础值和 JSON 树。动态加载、运行时代码生成、依赖任意反射的序列化等功能受 [NativeAOT 限制](https://learn.microsoft.com/en-us/dotnet/core/deploying/native-aot/#limitations-of-native-aot-deployment)。改脚本要重新导出。编译失败时终止，不会退回旧后端。

### Windows 播放器的模块边界

[Visunovia.Native](NativePlayer.csproj) 负责窗口、输入、呈现、音频、存档落盘和进程管理。以下三个项目由 NativeAOT 静态合入播放器，游戏目录无需附带对应的 DLL。

- [Visunovia.Playback](Visunovia.Playback/Story.cs) 驱动剧情与存档状态，通过 [IStageView](Visunovia.Playback/StageView.cs) 向呈现层提供只读立绘、发言者、台词和选项。
- [Visunovia.Playback.Contracts](Visunovia.Playback.Contracts/ScriptInvocation.cs) 定义脚本调用快照和只读动作集合。剧情和通信项目都只引用这份共享约定，二者互不依赖。存档仍按第 1 版格式保存尚未执行的动作。
- [Visunovia.ScriptBridge](Visunovia.ScriptBridge/ScriptRuntime.cs) 管理脚本授权、生命周期和通信。Windows 主程序提供受校验的进程通道。

[受限源码检查](../script-host/README.md#受限源码检查)在原生发行时强制开启。只编译可信的工程。脚本仍以当前用户权限运行。

### Windows 脚本调用层

本阶段保留 NativeAOT 播放器和独立的 `Script.Host/VNScriptHost.exe`。剧情层传递场景、节点、变量和持久变量的副本，接收按顺序执行的动作列表。播放器进程不加载游戏的托管程序集。

| 模块 | 职责 |
| --- | --- |
| [ScriptRuntime](Visunovia.ScriptBridge/ScriptRuntime.cs) | 管理授权和会话。拒绝时不读取脚本内容或启动宿主。正常读档重新建立会话，失败后撤销授权并返回标题，不自动重试。 |
| [ScriptBundle](Visunovia.ScriptBridge/ScriptBundle.cs) | 检查脚本清单、平台、文件名和大小。仅接受静态脚本表和检查器值，拒绝非空程序集清单。 |
| [ScriptSession](Visunovia.ScriptBridge/ScriptSession.cs) | 管理检查器赋值和生命周期。首次按顺序调用存在的 Awake、Start、OnEvent，以后只调用 OnEvent。 |
| [ScriptProtocol](Visunovia.ScriptBridge/ScriptProtocol.cs) 与 [ScriptProcess](ScriptProcess.cs) | 校验协议、序号及响应结构，限制环境变量，通过管道交换 UTF-8 消息。单次读写共用 10 秒时限，关闭请求为 1 秒，单次回包上限为 1 MiB。 |
| [ScriptCommands](Visunovia.Playback.Contracts/ScriptCommands.cs) | 检查命令名、参数类型、音量及音频相对路径。每个回调最多 256 项，合并后和存档中最多 768 项。整批通过后剧情才消费命令。 |

[PlayerModules](PlayerModules.cs) 在启动前校验脚本宿主 SHA-256。播放器内的发行记录、签名索引和实际文件必须同时匹配。可选 SDL3 使用模板构建时固定的摘要，不匹配时回退到 Win32。制作目录里的 `module-build.json` 只用于打包检查。

这要求构建环境和播放器本身可信。完整性校验不能判断游戏脚本是否可信，也无法防止整套程序被替换。脚本仍以当前用户权限运行。播放器在发送任何脚本前将宿主加入 [Windows Job](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)，玩家进程退出时清理关联进程。若外部容器不允许加入 Job，脚本启动会被拒绝。此机制不限制脚本访问文件或网络。

## 未预装现代 .NET 的 Windows 实测（历史版本）

以下虚拟机结果来自 VNPN/2 等旧版。当前 VNPN/4 和静态脚本宿主在安装了 .NET 的 Windows 开发机上验证。

### 《西梅汁之夜》反复回标题

在同一台 Windows 10 IoT Enterprise LTSC 2021 x64（19044.7943）虚拟机中，分别用优化前、后的同一工程免口令包连续运行 30 轮。系统未检测到现代 .NET。每版只启动一次播放器，每轮从标题进入，选择第一分支，走完 123 步，确认 MP3 播放和一次 C# 回调后按 Esc。两版各完成 30 次回调，卸载时场景贴图、音轨、声部和流游标均为零，脚本宿主均退出。重绘标题后保留一张封面。

下表取最后 5 轮的中位数。标题数据取返回首帧后约 250 ms。贴图按解码后的像素计算，未计入其他 Direct2D 内部开销。

| 项目 | 基准版 | 优化版 |
| --- | ---: | ---: |
| 回标题后工作集 | 166.29 MiB | 122.32 MiB |
| 回标题后专用提交 | 142.38 MiB | 102.13 MiB |
| 剧情绘制时采样工作集峰值 | 167.35 MiB | 122.96 MiB |
| 场景贴图峰值 | 72.46 MiB | 31.57 MiB |
| 每轮托管分配 | 3.05 MiB | 1.72 MiB |
| 每轮图片解码 | 47 次 | 65 次 |
| 进入剧情到标题首帧 | 3308.81 ms | 2313.64 ms |

第 16 至 30 轮，优化版标题工作集在 121.26 至 122.52 MiB 内波动，专用提交首末相差 +2.54 MiB，句柄从 526 降到 518，GDI、USER 和文字格式数保持 4、5、10。结束后单独做强制 GC，再重建渲染目标，专用提交依次为 102.19、101.67、101.88 MiB。未观察到场景贴图或句柄逐轮积累。有限轮次无法排除更慢的增长。32 MiB 预算增加了重复解码次数，软件渲染的 CPU 成本也会随分辨率和设备变化。计时涵盖音频等待和脚本启动，两版依次运行，不能直接换算成帧率。

四个样例还通过了 11 条路线、4 次重启读档和 36 次切场检查。与优化前同一来宾的 41 张 PNG 对照，33 张逐字节相同，8 张差异仅在存档列表和覆盖确认的时间区域。来宾用 Win32 呈现，SDL3 在开发机测试。

[对照报告](../../build/native-player-poc/clean-windows-title/results/title-report.md) · [逐轮曲线](../../build/native-player-poc/clean-windows-title/results/title-trends.svg) · [310 个采样点](../../build/native-player-poc/clean-windows-title/results/title-memory.csv) · [四包回归](../../build/native-player-poc/clean-windows-title/results/report.md) · [原始记录](../../build/native-player-poc/clean-windows-title/results.zip)

### 优化前的四包验证

本轮使用现有的 Hyper-V 虚拟机，系统为 Windows 10 IoT Enterprise LTSC 2021 x64（21H2，19044.7943）。检查 x86 和 x64 注册表、系统和用户安装目录、环境变量及 PATH，未发现现代 .NET 运行时或 SDK。系统保留 Windows 自带的 .NET Framework，独立测试工具用它显示界面。没有在来宾系统安装开发工具或运行时。

| VNPN/2 免口令 ZIP | 路线 | 剧情停顿 | VNScript `OnEvent` | 退出后读档 |
| --- | ---: | ---: | ---: | --- |
| [放学后的方程式](../../build/native-player-poc/clean-windows-auto/results/sample/run.log) | 2 | 16 | 0 | 通过 |
| [放学后的方程式 + Weather](../../build/native-player-poc/clean-windows-auto/results/scripted/run.log) | 2 | 18 | 2 | 通过 |
| [夜班餐车](../../build/native-player-poc/clean-windows-auto/results/canteen/run.log) | 4 | 64 | 0 | 通过 |
| [西梅汁之夜](../../build/native-player-poc/clean-windows-auto/results/night/run.log) | 3 | 247 | 3 | 通过 |

四个 ZIP 的 SHA-256 与开发机一致。两个脚本包使用精简宿主，日志确认自包含启动、内部 hostpolicy 和 CoreCLR 10.0.15。Weather 读取了检查器值 7，夜行记录两次更新路线进度并触发归档。重新启动后读档没有再次调用脚本。无脚本包未携带或启动脚本宿主。测试记录了 51 次静音播放进度检查和 41 张截图。

每个包完成三轮独立进程测试，每轮使用新的存档目录。上表、音频检查和截图数量按第一轮计，重启读档另起进程。测试以隐藏的 Win32 窗口执行，未传入游戏口令，自动授权本次可信样例的脚本。未验证手动授权弹窗、定制主题和 SDL3 在此来宾的表现。[上一版口令包报告](../../build/native-player-poc/clean-windows/results/summary.json)单独保留。

### 优化前的切场记录

[内存采样器](SceneMemory.cs)在测试模式记录 [Windows 进程计数器](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex)。表中为各采样阶段播放器工作集的三轮中位数，单位 MiB。卸载点位于旧剧情图和场景资源释放后、新图读取前。首帧在 Direct2D 结束绘制后采集。测试没有调用强制 GC 或工作集清理。

| 游戏与路线 | 切换 | 切换前 | 卸载后 | 首帧 | 首帧后约 250 ms |
| --- | --- | ---: | ---: | ---: | ---: |
| 放学后的方程式，第 2 条 | start → second | 36.27 | 36.27 | 36.35 | 36.33 |
| 同样例加 Weather，第 2 条 | start → second | 37.04 | 37.04 | 37.11 | 37.09 |
| 夜班餐车，第 1 条 | start → platform | 54.63 | 54.63 | 54.74 | 54.74 |
| 夜班餐车，第 1 条 | platform → signals | 54.80 | 54.80 | 54.86 | 54.86 |
| 西梅汁之夜，第 1 条 | 脚本后存档回标题 | 151.34 | 150.94 | 150.91 | 150.91 |

- 共采集 375 个点，含 36 次剧情切场和 51 次返回标题。所有卸载点的场景贴图、语音和音效计数均归零。36 次切场中，首帧后约 250 ms 相对切场前，播放器工作集增加 0.004 至 0.184 MiB。进程工作集未随贴图释放同步下降，本次短时测试不能判断长期内存趋势。
- Weather 第 2 条路线的脚本宿主保持运行，工作集从 37.88 到 38.20 MiB。第 1 条路线先回标题再读档，切场时宿主已退出。两进程的工作集可能含共享页，报告分别列出并另外合计专用提交量。
- 《西梅汁之夜》只有一个场景。表中返回标题时，宿主工作集从 38.35 MiB 降至零，主进程下降约 0.43 MiB。主进程在三条路线结局回标题后的工作集依次为 150.91、164.72、166.14 MiB。三条路线的资源集合不同，后续重复测试统一使用同一条分支。

[三轮内存报告](../../build/native-player-poc/clean-windows-auto/results/report.md) · [逐点 CSV](../../build/native-player-poc/clean-windows-auto/results/memory.csv) · [来宾报告](../../build/native-player-poc/clean-windows-auto/results/summary.json) · [原始报告包](../../build/native-player-poc/clean-windows-auto/results.zip) · [CoreCLR 日志](../../build/native-player-poc/clean-windows-auto/results/night/dotnet-host.log) · [归档画面](../../build/native-player-poc/clean-windows-auto/results/night/script-3.png) · [恢复进度](../../build/native-player-poc/clean-windows-auto/results/night/restore.log)

### MP3 流和句柄复现

《西梅汁之夜》每次沿第一分支行进到脚本台词都会播放一次 MP3。开发机单独复测各个音频文件时，匿名 MP3 流平均每次多留约两个 Windows 事件句柄。关闭字节流、刷新读取器、强制 GC 均未解决。WAV 和直接按路径打开的 MP3 没有复现。现在 [Audio.cs](Audio.cs) 在创建读取器之前，给来自包的 MP3 流设置 `MF_BYTESTREAM_CONTENT_TYPE=audio/mpeg`。未写出临时音频文件，也没有增加解码依赖。

在带音频输出设备的开发机运行以下可选[回归测试](../../tests/native-asset-stream/AssetStreamTests.cs)。测试使用匿名流静音播放 48 次，每 8 次检查一次进程句柄，同时检查声部和 COM 游标。修复后各批的进程句柄数依次为 472、473、474、474、474、474。

```powershell
dotnet run --project tests/native-asset-stream/AssetStreamTests.csproj -c Release -- --mp3 build/native-player-poc/theme-run/project/Assets/Musics/in_hell_we_live_lament.mp3
```

开发机另做[两版各 72 轮对照](../../build/native-player-poc/title-profile/mp3-effect/title-report.md)，两版均已使用新贴图和分配策略，只改变 MP3 类型提示。第 37 至 72 轮，回到标题时的进程句柄从 744 增至 813，修复后从 552 变为 546。修复后该区间内主进程专用提交从 104.31 MiB 变为 108.59 MiB，最高 113.98 MiB。最近一次 GC 报告的堆提交从 14.88 MiB 变为 18.69 MiB，期间最高 22.50 MiB。结束时强制 GC 将托管内存估算从 7.10 MiB 降到 2.47 MiB，进程专用提交仍为 108.59 MiB。重新创建 Direct2D 渲染目标并绘制标题后为 108.58 MiB。数字说明释放对象后系统与运行时仍会保留部分已提交内存。

## 打包体积与开发机测试

### VNPN/4 公开免口令实测

已安装 .NET 的 Windows x64 开发机，四个样例使用默认设置和 16 MiB 目标容量各完成 11 条路线、345 次停顿、5 次脚本事件及 4 次重启读档。《西梅汁之夜》默认使用[定制主题工程](../../build/native-player-poc/theme-run/project)，[打包和复验](nightFixture.cjs)会检查 32 张皮肤、内嵌字体、CSS 和折叠菜单。默认包由 48.770 MiB 主包和 12.868 MiB 主题卷组成，16 MiB 分卷测试另生成 3 个素材卷。[缺少主题卷时会停止启动](../../build/native-player-poc/auto-results/night/missing-theme.log)。

| 作品 | 脚本 | 默认 ZIP MiB |
| --- | --- | ---: |
| 放学后的方程式 | 无 | [1.452](../../build/native-player-poc/auto/sample.zip) |
| 同样例加 Weather | NativeAOT | [2.164](../../build/native-player-poc/auto/scripted.zip) |
| 夜班餐车 | 无 | [5.096](../../build/native-player-poc/auto/canteen.zip) |
| 西梅汁之夜 · 定制主题 | NativeAOT | [63.830](../../build/native-player-poc/auto/night.zip) |

[对话](../../build/native-player-poc/auto-results/night/characters.png) · [菜单](../../build/native-player-poc/auto-results/night/quick-menu.png) · [历史](../../build/native-player-poc/auto-results/night/history.png) · [存读档](../../build/native-player-poc/auto-results/night/slots.png) · [运行日志](../../build/native-player-poc/auto-results/night/run.log)

### 经典预设工程的读包速度（历史）

《西梅汁之夜》在同一机器上预热一轮后轮换顺序测量 11 轮，表中为各列中位数。共 68 个条目、234 个分片，VNPN/4 脚本引用缩短使解码总量减少了 132 字节。打开时间只包括播放器开始挂载至索引可用，不含进程创建、渲染及脚本运行。

| 发行方式 | 数据文件数 | ZIP 字节 | 打开 ms | 遍历读取 ms |
| --- | ---: | ---: | ---: | ---: |
| VNPN/3 AOT，1 MiB 测试分卷 | 51 | 53,423,244 | 23.43 | 77.05 |
| VNPN/4 AOT，默认 128 MiB | 1 | 53,405,674 | 10.32 | 71.18 |
| VNPN/4 AOT，16 MiB 测试分卷 | 4 | 53,406,724 | 12.40 | 75.77 |

[原始测量](../../build/native-player-poc/v4-comparison/compare.json) · [默认体积](../../build/native-player-poc/auto/sizes.json) · [分卷体积](../../build/native-player-poc/auto-split/sizes.json) · [脚本与存档集成](../../tests/native-aot-integration.cjs)

### VNPN/3 免口令分卷实测（历史）

在 Windows x64 开发机解压后以独立进程运行。IL 和无脚本样例使用默认 32 MiB 分卷上限，[Non-IL 集成测试](../../tests/native-aot-integration.cjs)使用 1 MiB 上限以覆盖频繁跨卷读取。数字包含程序、游戏和随包许可，单位为 MiB。

| 作品 | 后端 | 解压 | ZIP | 路线 | OnEvent |
| --- | --- | ---: | ---: | ---: | ---: |
| 放学后的方程式 | 无脚本 | 2.912 | 1.439 | 2 | 0 |
| 同样例加 Weather | IL 精简 | 15.311 | 8.735 | 2 | 2 |
| 同样例加 Weather | Non-IL | 4.339 | 2.151 | 2 | 2 |
| 夜班餐车 | 无脚本 | 6.555 | 5.084 | 4 | 0 |
| 西梅汁之夜 | IL 精简 | 64.063 | 57.503 | 3 | 3 |
| 西梅汁之夜 | Non-IL | 53.118 | 50.948 | 3 | 3 |

以上样例均通过退出重启和读档。《西梅汁之夜》IL 发行包含 2 个素材卷，Non-IL 压力测试包含 49 个素材卷。独立宿主分别为 12,999,821 和 1,522,176 字节。脚本宿主私有提交量的采样最大值分别为 8.30 和 4.93 MiB。播放器本身分别为 94.48 和 95.55 MiB。各项取样时刻不同，不能相加作为进程组峰值。

[三种包的交替读取测试](../../build/native-player-poc/v3-comparison/compare.json)使用相同的 69 个文件，共 51,242,275 字节。每轮使用新进程，预热 1 轮后统计 11 轮的中位数。计时不含进程创建、渲染、音频解码与脚本执行。读取分配仅统计读取线程托管分配量。

| 版本 | 打开 ms | 全部顺序读取 ms | 打开和读取合计 ms | 读取分配 MiB | ZIP 字节 |
| --- | ---: | ---: | ---: | ---: | ---: |
| VNPN/2 | 2.28 | 36.69 | 38.99 | 1.29 | 60,229,379 |
| VNPN/3 单包 | 10.74 | 71.39 | 82.14 | 1.30 | 60,294,847 |
| VNPN/3 分卷 | 13.20 | 74.57 | 88.07 | 1.30 | 60,295,864 |

新版多了播放器映像读取、签名验证和逐片摘要核对。分卷比新版单包多 1,017 字节 ZIP。顺序读取成本明显高于旧版。正常启动只按需读内容，三组随机定位到最大文件末尾均只解密一个分片。独立[小卷回归](../../tests/native-device-recipient/layers.cjs)覆盖了 1 KiB 跨卷、嵌套改名、缺卷、错卷、重复和载荷损坏。[账户绑定回归](../../tests/native-device-recipient/integration.ps1)使用隔离构建和临时测试密钥，验证移除密钥后拒绝启动，播放时不自动创建替代密钥。

### 历史主题与读取基准（VNPN/2）

| 作品 | 运行时 | 解压 MiB | ZIP MiB |
| --- | --- | ---: | ---: |
| 西梅汁之夜 · 定制主题 | 精简自带 | 76.782 | [70.300](../../build/native-player-poc/theme-run/auto-win32.zip) |
| 西梅汁之夜 · 定制主题与 SDL3 | 精简自带 | 79.526 | [71.414](../../build/native-player-poc/theme-run/auto-sdl3.zip) |

[本地读取基准](../../build/native-player-poc/benchmark.json)使用《西梅汁之夜》的 69 个文件，共 51,242,275 字节。每次启动独立进程，以 64 KiB 缓冲顺序读完全部内容。预热系统文件缓存后交替测量 11 轮，下表为各列中位数。读取分配只统计当前线程读取阶段累计分配的托管内存，不包括进程启动、图像解码、音频播放或渲染，也不代表峰值内存。

| 导出方式 | 打开包或目录 ms | 读完全部内容 ms | 打开与读取合计 ms | 读取分配 MiB |
| --- | ---: | ---: | ---: | ---: |
| 明文目录 | 0.51 | 22.15 | 22.67 | 0.10 |
| 启动口令 VNPN/1 | 71.52 | 44.99 | 117.85 | 78.97 |
| 免口令分片 VNPN/2 | 1.59 | 29.90 | 31.46 | 1.30 |

另在计时结束后测试随机访问。打开最大文件的流并定位到文件末尾不解密数据，读最后一个字节时仅解密 1 片，共 112,316 字节，文件全长 9,287,356 字节。跨第一个分片边界的两字节读取只解密相邻两片，内容与顺序读取一致。

定制主题两行沿用增加内存采样前的开发机测量。测试使用同一剧情工程的独立副本，替换为本机 `ximei-visuals/UI`，原工程保持不变。两包均加载 32 张 PNG 和 23,870,096 字节的 Sarasa Gothic SC，使用默认窗口类名 `VisunoviaWndClass`。主程序为 2,778,112 字节，SDL3 在本机选择 Direct3D 11。两个版本均完成 3 条路线、247 次剧情停顿、3 次脚本回调和进程重启读档。标题、逐字显示、角色、菜单、选项、结局及恢复画面等 21 帧 Direct2D 输出逐字节相同。该比对覆盖两种呈现方式，未对原版游戏做逐帧像素验证。

地标牌按宽度 3000 的参考画布定位，围绕 (304, 109) 旋转，文本在 568 × 95 的区域内按字宽适配。原版画面中的地名用于[同名地标对照](../../build/native-player-poc/theme-run/win-reference-test/characters.png)与[记录面板对照](../../build/native-player-poc/theme-run/win-reference-test/history.png)，正式样例保留工程原地名。字体和图像素材沿用工程文件。

[定制对话](../../build/native-player-poc/theme-run/win-zip-run/characters.png) · [快捷栏](../../build/native-player-poc/theme-run/win-zip-run/quick-menu.png) · [历史](../../build/native-player-poc/theme-run/win-zip-run/history.png) · [设置](../../build/native-player-poc/theme-run/win-zip-run/settings.png) · [选项](../../build/native-player-poc/theme-run/win-zip-run/choices.png) · [缩放后读档](../../build/native-player-poc/theme-run/win-zip-run/restored.png) · [SDL3 日志](../../build/native-player-poc/theme-run/auto-sdl3-test/run.log) · [Win32 日志](../../build/native-player-poc/theme-run/auto-win32-test/run.log)

## 构建和导出

开发机需 Windows x64、.NET 10 SDK、MSVC x64、Windows SDK、Node.js、仓库依赖、PowerShell 和 tar.exe。已有完整 Windows SDK 时省略 `-UseLocalSdk`。本机只有 MSVC，此选项会校验并缓存微软 NuGet 的 Windows SDK 导入库。模板位于 `build/native-player-poc/template`，随附版本标识、主程序及许可。编辑器找不到模板时会请求选择，请只使用可信模板。

```powershell
powershell.exe -NoProfile -File apps/native-player-prototype/build.ps1 -UseLocalSdk
npm run player:make-sample
npm run player:export:native -- build/sample-project/Project.tlor --check
npm run player:export:native -- build/sample-project -o build/my-native-demo --zip
```

- 可直接指定工程目录。输出目录的父目录须存在。指定 `--template <目录>` 可切换模板。使用 `--7z` 代替 `--zip` 可进一步压缩下载包，需要支持 7zip 格式的 Windows tar.exe。不指定压缩选项时仅生成可启动目录。
- 命令行默认生成免口令包。使用 `--password` 交互设置并确认启动口令，不回显。设置 `VISUNOVIA_GAME_PASSPHRASE` 也会自动进入口令模式。普通玩家启动时通过原生密码框输入，不读该环境变量。不要在命令行参数或工程中保存口令。
- 无脚本时省略宿主。使用 `--loose` 可生成无脚本明文目录作开发测试。已移除 `--full-runtime` 和 `--system-dotnet`。
- `--check` 会检查图、节点、连线、已知媒体引用、脚本路径和静态主题。搭配 `--sdl3` 时还会检查模板中的 SDL3 和许可文件。此命令不编译或运行脚本。
- 导出器使用 `Scripts/Main` 中的场景，兼容旧工程的 `Settings/Editor/*.scenegraph.json`。收集 PNG、WAV、MP3，可能含未引用素材。只编译节点引用的 `VNScripts/*.vnscript`，合并检查器字段。未引用的依赖脚本、已有 DLL 和扩展库不会自动收集。

## 包和运行时边界

[写入器](../player-desktop/lib/nativePackage.cjs)在制作端运行。[C# 读取器](NativePackage.cs)直接打开 `.vnpkg`，无需生成明文素材目录。头部包含 VNPN、版本、随机盐和随机 nonce 前缀。VNPN/4 使用 [AES-256-GCM](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.aesgcm.encrypt?view=net-10.0) 独立认证索引和内容，头部作为附加认证数据。序号 0 留给索引，内容序号在整个包内从 1 递增。

- VNPN/4 每次导出使用独立的 ECDSA P-256 签名密钥，播放器只携带公钥。签名覆盖包头、可选的接收方信封、密文索引、认证标签和索引长度。[播放器](NativePackage.Signature.cs)先[验证签名](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.ecdsa.verifyhash)，然后才取密钥并打开索引。索引包含各密文分片的 SHA-256 和 GCM 标签。读取时逐片核验，两项均通过后才交给解压器或解码器。
- 公开版在本次播放器内保存独立随机材料。使用 [HKDF-SHA256](https://www.rfc-editor.org/rfc/rfc5869) 为索引及每个条目分别派生密钥，绑定本次播放器映像和条目序号。读取器只保留当前资产的加密器，切换时释放，关闭包时清零派生根材料。分卷不重置分片序号。公开版仍可整套复制和运行，不能保证对整套持有者保密。
- 可选 `--sign-cert <当前用户证书指纹>` 使用 [Authenticode](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/set-authenticodesignature) 先签宿主，再固定摘要、封包，最后签播放器，并核对签发证书。失败即停止发布。使用未签名的播放器模板。没有在线时间戳，未提供证书时不签 EXE。包签名不能证明发行商身份。本机无可用代码签名证书，证书签发成功路径尚未实测。
- 定向版使用 [Windows CNG](https://learn.microsoft.com/en-us/windows/win32/api/ncrypt/nf-ncrypt-ncryptcreatepersistedkey) 当前用户的软件密钥存储，使用 RSA-2048 OAEP-SHA256 封装随机材料。请在目标 Windows 账户运行 `Visunovia.Native.exe --create-recipient request.pem`，把生成的公钥交给制作者。制作者选择「绑定接收方」或使用 `--recipient request.pem`。同一账户再次请求公钥会复用已有密钥，输出文件必须是新文件。正常播放不会创建密钥。该模式不要求 TPM，丢失对应私钥后需重新发行。
- 可选口令模式通过 PBKDF2-HMAC-SHA256 和 600,000 次迭代生成派生输入，仍要求配套的播放器。
- 公开版可以整套复制。分卷与播放器配对解决完整性和错配问题。定向版还要求接收方密钥。两种模式在运行时都会产生明文。存档、偏好设置和测试日志独立写盘。

### 场景和内存

- 新导出包单独记录封面引用。标题页读取索引、工程和共用配置，以及实际显示需要的素材。进入场景后读取当前剧情图，图片在绘制时打开，语音、音效和音乐在触发播放时打开。分支未使用的资源不预解密。
- VNPN/4 按 256 KiB 独立分片压缩或原样存储，再分片加密。每条[资源流](NativePackage.Stream.cs)最多保留一个未读完的明文分片。跨片跳转、读完或关闭都会清零原有缓存。[IStream 适配器](AssetComStream.cs)让 WIC 和 Media Foundation 直接按位置读取，克隆游标共用同一份缓存。PCM 环形缓冲每声部最多 256 KiB。图像解码后的像素和系统解码器可能另占内存。
- [场景贴图](Graphics.cs)按 WIC 返回的宽高计算每像素 4 字节的成本。按最近使用顺序淘汰旧图，预算为 32 MiB 和 10 张，同时保留当前帧全部可见图片。当前帧自身可以超出预算。编码文件大小、系统解码器、共享皮肤、字体和画面缓冲均不计入此预算。WIC 分行上传到 Direct2D，复用 256 KiB 的暂存区，每张图上传后清零。
- [包读取](NativePackage.cs)使用每包独立的缓冲池，每个尺寸最多缓存 4 个数组，最大缓存尺寸为 256 KiB。归还前清零解密所得的压缩数据和未消耗的明文。音频按需创建并复用解码线程，最多同时处理 1 条音乐和 8 条语音或音效，每次播放各自拥有解码器和 PCM。
- 切场、读档、重新开始和回标题时同步停止场景语音和音效，等待解码任务结束，清零 PCM 和画面缓冲，释放场景贴图、文字布局及旧图的引用。用例检查释放后场景贴图和音轨计数均为零。跨场景仍需播放的背景音乐到停止或替换时释放。历史记录只保留台词、人物信息和路径，用于回看和重放。
- 全局主题、角色清单、翻译和字体由游戏共享。字体和脚本程序集按片解密后仍需提供完整数据给 DirectWrite 或脚本宿主，使用后清零播放器持有的源字节数组。脚本宿主只在获授权且首次调用时启动。回标题时关闭该脚本会话。系统解码器、显存和托管字符串的物理回收时间由系统或运行时决定。
- 每包最多 65,536 个条目，索引最大 16 MiB，单条目原始大小不超过 256 MiB。脚本清单最多 1 MiB，禁止随包携带脚本 DLL。音频测试为静音自动化，未人工评估听感。
- 原生界面支持上述静态主题子集。Vue、任意 JavaScript 和完整插件集不在支持范围内。字面量事件仅支持 `setVar` 和 `log`。C# 命令支持 `say`、`setVariable`、`setPersistent`、`playSfx`、`playBgm`。视频、完整动画时间线和输入法尚未全面验证。
- 随包保留项目许可和 .NET 声明。产物供本地评估。对外发行前仍需确认新宿主的授权范围及游戏素材许可。

## 试玩操作

单击或按 Enter、空格推进。选项支持鼠标、数字键、上下键和 Enter。剧情延时、计时选项和等待确认会在打开槽位界面或切出窗口时暂停，读档恢复剩余时间。S 保存，L 读取，数字 1–6 选择槽位。手动覆盖需要确认。F5 和 F9 快速存读第 1 槽。F11 切换全屏，Esc 取消或返回标题。

加密版存档位于 `%LOCALAPPDATA%\Visunovia-Native-Probe\Game-VNPN-<saveId>`。明文试玩版单独保存。标识取自工程 PackageId，未设置时由工程位置生成。移动没有标识的源工程后重新导出可能改变存档目录。[槽位界面](../../build/native-player-poc/auto-results/night/slots.png)

## 复现测试

先构建模板，再从仓库根目录执行。只对可信的本地测试工程运行脚本回归。

```powershell
node apps/native-player-prototype/pack.cjs --prepare-games
node apps/native-player-prototype/pack.cjs --pack-only --auto
node apps/native-player-prototype/verify.cjs --auto
node apps/native-player-prototype/pack.cjs --pack-only --auto --split
node apps/native-player-prototype/verify.cjs --auto --split
node apps/native-player-prototype/benchmark.cjs --auto-only --split --rounds 11 sample scripted canteen night
node tests/native-device-recipient/layers.cjs
node tests/native-aot-integration.cjs
powershell.exe -NoProfile -File apps/native-player-prototype/publish.ps1 -UseLocalSdk -RecipientTest
node apps/native-player-prototype/pack.cjs --pack-only --encrypted --7z
node apps/native-player-prototype/verify.cjs --encrypted
node apps/native-player-prototype/verify.cjs --encrypted --7z
node apps/native-player-prototype/benchmark.cjs --rounds 11
npm run player:test:native
dotnet run --project tests/native-player-prototype/Timers.csproj -c Release
dotnet run --project tests/native-theme-bridge/ThemeBridgeTests.csproj -c Release
dotnet run --project tests/native-asset-stream/AssetStreamTests.csproj -c Release
dotnet run --project tests/native-script-transport/Transport.csproj -c Release
dotnet run --project tests/native-script-engine/ScriptEngineTests.csproj -c Release
node --test tests/vnscript-compiler-policy.test.cjs tests/vnscript-policy.test.cjs
npm run client:build
npx playwright test tests/editor-native-export-electron.spec.ts
```

给打包和验证工具添加 `--loose` 可构建及复验无脚本明文对照包。若本机缺少 `build/night-canteen-stage-test` 或 `build/native-player-poc/theme-run/project`，会跳过对应的本地游戏，不会回退到同名经典工程。计时、旧图、脚本动作、场景卸载和存档测试包含 78 项检查。[管道测试](../../tests/native-script-transport/Transport.cs)另用模拟宿主覆盖读写阻塞、异常响应和父进程退出。[原生回归](../../tests/native-presentation.test.cjs)用临时副本验证组件被替换、包缺失、配对错误以及未引用大文件的末片损坏时的处理。

### 复制到未安装现代 .NET 的机器复测

在开发机用 `--pack-only --auto` 生成四个免口令 ZIP 后运行下列第一条命令。要测分卷，使用 `--pack-only --auto --split` 和第二条命令。两种情况按需选择，已有目标目录时用 `-Output` 指定新目录。仅在复测 VNPN/4 口令包时加 `-PasswordFixtures`，该选项跳过三轮内存测量。

```powershell
powershell.exe -NoProfile -File tests/native-clean-windows/build.ps1
powershell.exe -NoProfile -File tests/native-clean-windows/build.ps1 -Packages build/native-player-poc/auto-split -Output build/native-player-poc/Guest.Split
```

[构建脚本](../../tests/native-clean-windows/build.ps1)比对播放器与AOT 宿主发行摘要，将四个可信 ZIP 的 SHA-256 编入[独立验证器](../../tests/native-clean-windows/VNCheck.cs)。把整个 `build/native-player-poc/clean-windows-auto/tools` 目录复制到 Windows x64 来宾，在可写目录里双击 `VNCheck.Sidecar.exe`。无需管理员权限，测试工具不随游戏发布。

验证器会先检查系统。检测到现代 .NET 时返回 `BLOCKED`。若只完成音频解码且没有可用播放设备，结果为 `PARTIAL`。建议使用有音频重定向的增强会话。完成后将 `results.zip` 复制回开发机，在新目录解压。以下命令重新比对四包摘要和每次切场前后的数据，生成 `report.md` 与 `memory.csv`。如已重打样例，可在最后追加实测时保存的 ZIP 所在目录。原始报告包含本地路径，仅供内部测试。

```powershell
node tests/native-clean-windows/report.cjs build/native-player-poc/clean-windows-auto/results
```

单独在开发机用 `verify.cjs --auto` 复测时，可以在该命令的环境中设置 `VISUNOVIA_NATIVE_MEMORY=1`，每个样例生成一次 `memory.json`。采样只在 `--test` 生效，普通启动不采集，也没有额外等待。

### 同一进程反复进出标题

在基准目录保存含有相同采样器的 VNPN/4 基准版 `night.zip` 和当次未配对的 `template/Visunovia.Native.exe`。用同一工程和同一套 AOT 工具链重新打包新版，再构建成对测试。两份 ZIP 分别校验模板和宿主，来宾再次核对 SHA-256。旧版和新版分别启动一次播放器，循环使用各自独立的测试存档目录。

```powershell
powershell.exe -NoProfile -File tests/native-clean-windows/build.ps1 -TitleBaseline build/native-player-poc/title-profile/baseline -TitleCycles 30 -Output build/native-player-poc/clean-windows-title/VNTitleCheck
```

将输出的 `VNTitleCheck` 文件夹复制到来宾，运行目录内的验证器。将生成的 `results.zip` 复制回开发机后，在新的结果目录解压并运行两份报告。

```powershell
$work = 'build/native-player-poc/clean-windows-title'
Expand-Archive -LiteralPath "$work/results.zip" -DestinationPath "$work/results"
node tests/native-clean-windows/report.cjs "$work/results" "$work/VNTitleCheck"
node tests/native-clean-windows/title-report.cjs "$work/results" "$work/VNTitleCheck"
```

[循环脚本](Check.cs)只在 `--test night` 且开启内存采样时读取 `VISUNOVIA_NATIVE_TITLE_CYCLES`，支持 1 至 100 轮。进入游戏后选择第一分支，验证脚本在 `vns-213` 显示「路线进度 1/2」，再通过 Esc 返回标题。逐帧峰值仅覆盖剧情绘制结束时的采样点。所有正常轮次完成后，依次测量强制 GC 和重建 Direct2D 目标后的情况。这两步仅用于诊断，正常游戏和常规回归不执行。
