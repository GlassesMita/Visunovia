# Visunovia - Visual Novel Editor

Visunovia 是 Electron 桌面视觉小说工具集。编辑器与播放器使用独立的 Vue + TypeScript 项目，通过同一个 Visual Studio 解决方案管理。桌面编辑器通过 Electron IPC 连接内置 Node.js 后端。.NET 用于可选的 VNScript C# 脚本宿主。

## 技术栈

- Electron 45.6.1：桌面进程、窗口与安全 IPC。
- Node.js：项目、资源、场景图和本地化文件操作。
- Vue 3、Vite、Pinia、BaklavaJS：编辑器与节点图。
- Monaco：自定义事件脚本与 VNScript 的 C# 语法高亮编辑器（`vnscript` 语言 id 复用 C# 词法），使用 `Cascadia Code`，并回退到 `Microsoft YaHei UI`、`Noto Sans CJK SC`。
- Visunovia Player：独立播放器，与编辑器同属 Electron 技术栈（单一技术栈）。运行时仅依赖 Vue（当前构建产物约 60–70 KiB gzip，随功能增长；另带 Electron/Chromium 宿主），默认界面参考 Ren'Py；详见下文「播放器与游戏包」。
- Visunovia Core：编辑器与播放器共享的纯运行时核心（场景图词汇、条件求值、图规范化、解释器），不依赖 Vue/DOM/Electron。

## 核心层（参照 Unity 的 UnityEngine / UnityEditor / UnityPlayer）

```
Visunovia.Core        ← 编辑器与播放器共用（UnityEngine 的定位）
   ▲             ▲
   │             │
Visunovia.Editor  Visunovia.Player
（UnityEditor）    （UnityPlayer）
```

- `Visunovia.Editor` 只负责「作者态」：Baklava 节点图、项目管理、预览、检查器、VNS 编译器。
- `Visunovia.Player` 只负责「玩家态」：窗口、渲染、音频、存读档、玩家 UI。
- 编辑器和播放器共用 `@core` 的剧情执行。界面编辑器的隔离预览复用正式播放器视图。播放器构建产物独立于作者工具。
- 约束由 `tests/core-structure.test.cjs` 与 `tests/player-structure.test.cjs` 守卫，不靠文档自律。

## 目录

```
Visunovia/
├── apps/editor-desktop/      # Electron 主进程、预加载与 Node 后端
├── apps/player-desktop/      # Electron 播放器（窗口/内容服务器/VNPKG 解密）
├── apps/script-host/         # VNScript 宿主（.NET，旁挂进程）+ Visunovia.Scripting API
├── Visunovia.Core/           # 共享运行时核心（纯 ESM，零依赖）
│   └── src/
│       ├── schema.mjs        # 节点类型 / 端口 / 数量上限（唯一词汇表）
│       ├── expression.mjs    # 条件表达式求值（无 eval）
│       ├── graph.mjs         # 场景图规范化 / 静态校验
│       ├── runtime.mjs       # GameRuntime / SceneRunner
│       ├── theme.mjs         # 主题令牌 / 主题包校验与 CSS 输出
│       └── themePacks.mjs    # 内置编辑器与舞台主题包
├── Visunovia.Shared/         # 编辑器与播放器共享的 Player 界面接口契约、沙箱运行时
├── Visunovia.Editor/         # Vue/TS 编辑器项目（Visunovia.Editor.esproj）
├── Visunovia.Player/         # Vue/TS 播放器项目（Visunovia.Player.esproj）
│   └── src/
│       ├── core/             # 平台适配：HTTP 契约、资源 URL、Electron 桥
│       ├── state/            # 响应式游戏状态（只读给视图）
│       ├── services/         # 音频 / 存读档 / 持久化 / 主题 / 程序集
│       ├── runtime/          # 剧情编排门面（gameSession 及协作者，引用 @core）
│       └── components/       # 视图层
├── Localizations/            # PO 本地化资源
├── tests/                    # Node 与 Electron 回归测试
├── www_build/                # 编辑器前端构建输出
└── www_player_build/         # 播放器前端构建输出
```

播放器前端按 `components → runtime → services → state → core` 单向分层，解释器独立在
`Visunovia.Core`（经 `@core` 引用，与编辑器共用同一份）；该方向由
`tests/player-structure.test.cjs` 与 `tests/core-structure.test.cjs` 强制校验，
详见 [Player 架构](./docs/player-architecture.md)。

自定义事件的 JavaScript 保存为 `Assets/CustomScripts/<node-id>.actelia`。事件节点也可绑定 `VNScripts/<文件名>.vnscript`，由桌面播放器的 C# 宿主执行。

## 开发

需要 Node.js 22.12+ 与 Windows/macOS/Linux 支持的 Electron 环境。

```bash
npm install
npm --prefix Visunovia.Editor install
npm run dev
```

播放器开发时分别启动播放器前端与 Electron Host：

```bash
npm run player:client:dev
npm run player:desktop:dev
```

## 用 GPT‑SoVITS 生成配音

配音语言包括日语、韩语、英语、普通话和粤语。普通话模式可输入简体或繁体文本。需要粤语发音时，选择粤语模式。

### Windows 原生 ROCm（`gfx1103`）

1. 解压 Windows 版 Visunovia。在蓝图中选中对话节点并打开「生成配音」。如果本地服务未就绪，点击「安装或启动 GPT-SoVITS」。终端窗口会检查 Windows 和显卡驱动，并安装 Python、ROCm 版 PyTorch、GPT‑SoVITS 和默认 v2 模型。
2. 保持终端窗口打开。配音窗口显示服务就绪后，选择参考音频并生成配音。默认端口为 `9880`。
3. 下次用配音窗口的同一个按钮启动，即可复用保存在 `%LOCALAPPDATA%\Visunovia\GPT-SoVITS` 的运行环境和模型。首次需下载约 1.8 GB 模型与语言资源，以及 Python 和 ROCm 依赖。也可从编辑器 EXE 旁双击 `Start-GPT-SoVITS.cmd`。从源码运行时，启动器位于 `scripts/Start-GPT-SoVITS.cmd`。

此流程面向装有 Radeon 740M、760M 或 780M 等 `gfx1103` GPU 的 64 位 Windows 11 电脑。AMD 的 ROCm 10.2 验证基线是 Windows 11 25H2 与 Adrenalin 26.11.2。请用机器厂商或 AMD 提供的兼容驱动。半小时是兼容机器上的首次配置目标，实际耗时需以冷安装计时为准。可在终端执行 `Start-GPT-SoVITS.cmd -CheckOnly` 检查本机条件而不下载模型。[AMD 兼容矩阵](https://rocm.docs.amd.com/en/docs-10.2.0/compatibility/compatibility-matrix.html#system-requirements-and-information) · [AMD 驱动发行说明](https://www.amd.com/en/resources/support-articles/release-notes/RN-RAD-WIN-26-11-2.html)

### 手动配置或连接已有服务

1. 在已安装 GPT‑SoVITS 并配置好推理模型的环境里，从其项目目录启动 API v2。

   ```bash
   python api_v2.py -a 127.0.0.1 -p 9880 -c GPT_SoVITS/configs/tts_infer.yaml
   ```

   推理接口和模型安装说明见 [GPT‑SoVITS 官方文档](https://github.com/RVC-Boss/GPT-SoVITS)和 [API v2](https://github.com/RVC-Boss/GPT-SoVITS/blob/main/api_v2.py)。
2. 在 Visunovia 打开工程，选中蓝图中的「对话」节点，在检查器里点击「生成配音」。选择语音槽位，检查带入的配音文本并选择语言，然后填写参考音频路径和语言。参考音频路径由 GPT‑SoVITS 读取，填写该服务所在环境的本地文件路径。部分模型还需要填写参考音频中实际说出的台词。
3. 点击「生成并关联」。可以在弹窗中试听生成的 WAV。音频保存到工程的 `Assets/Voices/`，并关联到所选语音槽位。保存场景后，预览和导出游戏会沿用该配音；播放时只需工程里的音频文件。

编辑器后端默认请求 `http://127.0.0.1:9880/tts`。如果 GPT‑SoVITS 运行在其他地址，在启动编辑器前设置 `VISUNOVIA_GPT_SOVITS_URL` 为服务基址，例如 `http://127.0.0.1:9881`。配音文本、参考路径与参考台词会发送给该服务。

## 播放器与游戏包

播放器是独立的 Electron 应用（`apps/player-desktop/` + `Visunovia.Player/`），加载编辑器产出的加密游戏包，也可以直接打开未加密项目目录用于调试。

打开工程后，从「文件」菜单选择「导出桌面游戏」「导出网页游戏」或「导出 Android/iOS 项目」，并指定工程以外的新目录。桌面输出携带启动器和游戏内容，Windows、macOS、Linux 各使用本机对应的 Player 模板。可在项目的 `UI/Images/` 中放置 `icon.ico`（Windows）、`icon.icns`（macOS）或 `icon.png`（Linux）。

「文件 → 用正式播放器预览」直接打开当前工程，适用于检查成品界面和 C# 场景事件。

Windows x64 还提供实验性的「文件 → 导出 Windows 原生试玩版」。首次构建可运行 `npm run player:build:native`，需要 SDL3 时加 `-- -WithSdl3`。第 7 版模板默认导出 VNPN/4 免口令离线包，玩家无需绑定设备或安装 .NET。主程序与游戏脚本宿主均为 NativeAOT，无脚本时省略宿主。每次导出都重新配对播放器和游戏数据。自动分卷目标为 128 MiB。主题与游戏其余内容压缩后各达到 8 MiB 时，主题会单独分卷。请连同 `Game.Data` 目录一起分发。支持 Direct2D、部分 CSS 布局、PNG 皮肤、字体、C# 主题交互、可选 SDL3 和自定义窗口类名。**旧原生包与 Electron 包需从源工程重打。** 详见[原生播放器说明](apps/native-player-prototype/README.md)。

```bash
# 构建并打包播放器（输出 dist-player-desktop/win-unpacked/VisunoviaPlayer.exe）
npm run player:desktop:pack:local

# 生成样例项目。独立桌面发行使用 player:export，通用 Player 的兼容单包使用 pack-project。
npm run player:make-sample
npm run player:export -- build/sample-project -o <桌面输出目录>
node scripts/pack-project.cjs build/sample-project -o game.vnpkg [--password 发布口令]
npm run player:export:web -- build/sample-project -o <网页输出目录>
npm run player:export:mobile -- build/sample-project -o <移动工程输出目录>

# 加载：拖拽/双击 .vnpkg，或命令行
VisunoviaPlayer.exe game.vnpkg [--passphrase 口令]
VisunoviaPlayer.exe --project <项目目录>          # 调试未加密项目

# 无 GUI 验证（CI 友好）
VisunoviaPlayer.exe --selftest game.vnpkg         # 容器与场景静态校验
VisunoviaPlayer.exe --headless-run game.vnpkg --routes routes.json
npm run player:verify:packed                      # 对构建产物跑完整验证链
```

网页导出目录可以部署到静态 HTTP/HTTPS 服务器，存档保存在当前浏览器。移动导出包含 Capacitor 包装项目和游戏资源。进入输出目录安装依赖后，可初始化 Android Studio 或 Xcode 工程，并按输出目录中的 README 配置 SDK、签名及发行。含 C# 自定义事件的作品使用桌面导出。

`--headless-run` 从入口走完整路线。`--routes` 可指定选项、随机种子、初始状态及结局断言，报告记录经过的场景和节点。无界面脚本只解释 `visunovia.setVar`、`log`、`say`、`playSfx` 和 `playBgm` 数据指令。完整 JavaScript 和 C# 可以通过 `--selftest` 静态校验，并用正式播放器做 GUI 回归。

### 独立桌面发行与兼容单包

编辑器的「导出桌面游戏」与 `npm run player:export` 默认生成**免认证的 v4 分片**。请用当前源码重新构建 Player 模板，并把整个导出目录一起交付。玩家双击启动器即可离线播放。已有发行物需要重新导出才能启用新功能。模板过旧或发行保护设置失败时，导出会停止并提示原因。

- 桌面独立版把 Player 主进程和引擎作为静态模块放在 `app.asar` 中。加载器不再解密 JavaScript 源码后调用 `eval` 或 `new Function`，也不再生成 `methods.pak` 和 `core.pak`。播放器代码可静态阅读，界面资源仍使用签名加密的 `ui.pak`。作品自带的 JS 程序集和场景脚本仍由渲染进程动态执行。
- 每次导出生成独立的 X25519 接收密钥、内容密钥、目录密钥和分片主密钥。项目沿用 Ed25519 签名身份与存档用的包 ID。首次导出需要能写入 `Settings/Editor/`。请私下备份 `ReleaseKeys.json`，不要把它交付给玩家或提交到源码仓库。旧版密钥文件保留原样，导出器只继承其中的签名身份。已有签名文件损坏时应从备份恢复。
- 发行目录的 `visunovia-game/meta.idx` 是带 Ed25519 签名的加密索引，`chunks/*.dat` 保存分片。内层继续使用已签名的 VNPKG v2。外层通过 HKDF-SHA256 为索引及各分片派生独立密钥，分片每 128 KiB 用 AES-256-GCM 独立认证。首次打开分片会核对签名索引中的 SHA-256，每次读取还会校验对应页的认证标签。
- 发行包排除工程描述文件、独立 VNS 原稿、旧单包和常见制作源文件。通用素材接口只提供图像、音视频、字体和样式表，响应要求禁止缓存。场景、程序集、角色资料等使用专用接口。自定义主题或插件如直接通过素材接口读取 JSON 或其他非媒体文件，需要在发布前检查。
- 免认证副本随附本版播放所需的解密能力。密钥隔离可以限制某一版密钥泄露的影响，不能保证拿到完整副本后需要多久才能提取内容。Windows 的 ASAR 完整性校验与游戏包签名都不能代替最终 EXE 的 Authenticode 签名。Web 和移动端导出不具备这层分片保护。

#### 可选的离线解锁

1. 在编辑器选「导出桌面游戏」，选择输出目录，勾选「启用离线解锁」。输入两次相同的认证字符串。建议用密码管理器生成至少 128 位随机性的字符串，单独交付，避免写入发行目录。不勾选就按默认方式导出，点击取消会中止导出。
2. 玩家首次启动时输入认证字符串，验证全程离线。系统安全存储可用时，当前系统账户再次启动同一版游戏会直接进入。更换电脑、系统账户或发行版时需要重新输入。安全存储不可用时，每次启动都需要输入。
3. 取消解锁仅退出播放器。作品要求执行 C# 时仍会单独询问，允许后脚本有当前账户的文件访问权限。启动不会根据系统语言更改发行文件。

命令行也可以通过 `--password-env` 从 `VISUNOVIA_GAME_PASSPHRASE` 读取字符串。无界面验证认证版时也通过该环境变量供给口令。无界面模式无需读写本机解锁缓存。

认证版用带随机盐的 scrypt 派生密钥，并用 AES-256-GCM 封装本版播放密钥，播放器只随包接收密文。当前账户的系统安全存储保存按发行版隔离的派生密钥。口令较弱时可被离线猜测，已授权的机器和玩家仍应纳入信任范围。

通用 Player 仍支持 `pack-project.cjs` 生成的 **VNPKG v1** 单包，用于兼容和测试。

- 内容加密：每文件独立 **AES-256-GCM**（随机 nonce，AAD 绑定文件路径，防换位/重排），可文本文件 gzip 压缩；文件名与目录结构存放在二次加密的 entries 表中，落盘整包为高熵密文。
- 通用单包用 **X25519 + HKDF-SHA256** 封装内容密钥，使用共享的兼容密钥。此路径不提供独立桌面发行的跨版密钥隔离。
- 可选口令层：`--password` 追加 scrypt（N=2¹⁵, r=8, p=1）内存困难第二道信封。
- 完整性：GCM 标签逐文件认证，头部参与 AAD，HMAC 校验值快速识别错误密钥/口令。
- 威胁模型边界：密钥最终存在于 Player 二进制内，愿意逆向二进制的攻击者理论上可提取——这是所有本地播放器方案的共同边界，本方案的目标是让通用工具与未经 Player 的分发无法读取内容。

### 自定义 UI 与 Assembly

- 默认界面参考 Ren'Py：底部半透明对话框 + 悬浮名字框、快捷菜单（历史/跳过/自动/存档/读档/设置/隐藏）、居中选项、主菜单、存读档、历史、偏好设置；键盘：空格/回车推进，Ctrl 跳过，A 自动，H 隐藏 UI，Esc 游戏菜单。
- 在编辑器的「视图 → Player 界面编辑器」中可以拖拽调整布局、编辑属性和预览 CSS / JavaScript，保存后随桌面或网页游戏发布。[界面源码用法](docs/player-architecture.md#player-界面源码)
- 旧版自定义主题仍可使用 `UI/Theme/theme.css`、沙箱内的 `dialogue.js` 和声明式 `index.html`。[旧项目兼容与迁移](docs/player-architecture.md#旧版主题)
- 自定义 Assembly（程序集）：`Assemblies/<id>/assembly.json` 清单 + JS 入口，经沙箱加载并可注册 `onSceneStart / onDialogue / onEvent` 等钩子；场景中的 CustomEventNode 脚本（`.actelia`/`.js`）也经同一宿主执行。需要真 C# 时使用 VNScript（`.vnscript`，见下节），它在随包携带的 .NET 运行时里执行。

### VNScript（真 C# 脚本）

- `.vnscript` 就是 C# 14 源文件：Roslyn 编译为程序集，在旁挂的 .NET 10 宿主进程里执行（自包含约 36 MB，冷启动约 300 ms，崩溃不带走播放器）。
- **目标平台 = RID**（`win-x64` / `osx-arm64` / `linux-x64`）：脚本可引用 `VNScripts/Lib/any` 与 `VNScripts/Lib/<rid>` 下的托管程序集，清单与宿主都会校验 RID。
- 自定义事件节点的 VNScript 属性可填写 `VNScripts/Example.vnscript`。带 `[Script("id")]` 的公有类在首次触发时依次运行 `Awake`、`Start` 和 `OnEvent`，后续触发运行 `OnEvent`。事件可接收 JSON 数据，使用 `Dialog.Say`、`Game.SetVariable`、`Game.SetPersistent`、`Audio.PlayBgm` 和 `Audio.PlaySfx`。
- **检查器**：像 Unity 一样在面板里改脚本字段——`[Header]` 分组、`[Range]` 滑杆、`[TextArea]`、`[Asset("audio")]` 资产选择器、`[ReadOnly]`、`[HideInInspector]`；改动写进 `<id>.values.json`，打包时烘进包清单，改完调 `OnValidate()`。面板停靠在**中央文档区**，和节点图并列成标签页（见下），宿主缺失或 bundle 未编译时降级为可操作的错误码，不影响编辑器其它功能。
- **编辑器布局**：顶部的「蓝图」「剧本」「VNScript」切换中央文档区，切换时保留草稿。蓝图和属性检查器可接收底部「项目」面板拖入的兼容图片或音频。剧本和蓝图共享场景的 `.lor` 文件，剧本页的「编辑 → 格式化文档」同时整理代码缩进和蓝图节点位置。VNS 默认使用英文关键字，中文关键字需在第一条非空行声明 `#lang zh-CN`。
- **代码编辑器**：面板的「代码」页是 Monaco——`.vnscript` 用独立的 `vnscript` 语言 id（复用 C# 词法），补全按上下文分流：`[` 之后给检查器特性、`[Asset("` 之后给资产种类、成员声明处给类型与生命周期钩子（含 Godot/MonoGame 别名）、其它位置给本文档成员和 `Debug.Log`；`Ctrl+S` 保存并编译（原子写入 → Roslyn），编译诊断以 `CS####` 贴到对应行，`Ctrl+Shift+B` 只编译不保存。
- **编译与执行授权**：点「编译」生成程序集，编译错误会显示 `CS####` 与行号。要使用检查器，请点「启用脚本执行」并在原生窗口中确认当前工程和程序集。获准的程序集以当前系统账户权限运行。切换工程、重新编译或关闭编辑器会撤销授权。
- **发行**：在构建 Player 发行模板前运行 `npm run player:build:script-host`。打包时编译 C#，合并检查器值，并将程序集写入游戏包。播放器第一次执行作品脚本前会弹出原生授权窗口。获准的程序集以当前用户权限运行。
- 详见 [VNScript 规格](./docs/VNScript-规格.md)。

## 插件系统（JS / WASM / IL）

编辑器内置一套带安全闸门的插件系统（菜单：文件 → 插件管理器），可加载外部代码，同时针对「Ren'Py 藏毒」式威胁做了多层防御：加密容器、编译后代码、混淆符号都可能藏匿恶意逻辑，因此插件在**安装、启用、打包、加载**四个时点各做一次静态扫描，任何 critical 结论直接拒绝，且不提供任何绕过开关。

### 清单与运行时

插件是一个含 `plugin.json` 的目录：

```json
{
  "id": "com.example.myplugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "apiVersion": 1,
  "runtime": "js | wasm | il",
  "entry": "index.js | main.wasm | plugin.dll",
  "permissions": ["project:info", "scene:read", "scene:write", "storage", "events:emit"]
}
```

- **js**：入口脚本在 worker 线程内的 `node:vm` 沙箱运行，上下文中没有 `process`/`require`/`Buffer`/网络/定时器；每次调用施加 5 秒截止时间，超时直接 terminate 线程。
- **wasm**：二进制装载前做结构审查——只允许从 `visunovia` 模块导入 `log`/`now`，禁止 `start` 段（拒绝「装载即自动执行」），线性内存必须显式声明上限且 ≤ 32MiB；必须导出 `main(i32,i32)->i32`。
- **il**：`.dll` 永远不会交给真实 CLR——先用纯 JS 的 ECMA-335 元数据解析器（`apps/editor-desktop/lib/plugins/il/`）做全量静态审查，通过后由**受限 IL 解释器**执行安全子集（约 106 个指令 + BCL 白名单门面：Math/String/Convert/Random/Console 等），并施加 200 万指令预算与 32 层调用深度上限。**这条只针对第三方 `.dll` 插件**；项目源码编译出的 VNScript 走真实 CLR（见上节），二者不是同一条链路。

### 安全模型

| 威胁（对照 Ren'Py 藏毒手法） | 防御 |
| --- | --- |
| 混淆代码躲过扫描 | 私有区字符/不可打印符号名、批量改名、已知混淆器特征串（ConfuserEx/.NET Reactor/SmartAssembly 等）、高熵方法体 → `IL_OBFUSCATED*` 直接拒绝 |
| 加密容器藏毒 | `.vnpkg` 打包与加载两端都会解密重扫 `Assemblies/*`（`EUNSAFEASSEMBLY`） |
| init python 式自动执行 | 插件安装后默认停用；启用必须显式操作；WASM `start` 段拒绝 |
| 本机代码 / P-Invoke | ILONLY 强制、P/Invoke、非标准 PE 节、`.text` 熵超限 → 拒绝 |
| 反射 / 文件 / 网络 / 进程 | 类型引用黑名单 + 程序集引用白名单；解释器门面根本不存在这些能力（fail-closed） |
| 扫描后换文件 | 启用前校验入口 SHA-256，不一致拒绝启用（TOCTOU 防护） |
| 失控/死循环 | JS/WASM worker 超时 terminate；IL 指令预算；宿主调用受清单权限约束，权限词表之外的能力不存在 |

### 后端 API

插件注册表经 `handleBackendRequest` 暴露（IPC / HTTP `/api` 双通道复用）：`GET /plugins`、`POST /plugins/scan|install|uninstall|enable|disable|invoke`、`GET /plugins/audit|logs`。插件通过沙箱 hostcall 访问宿主服务（`project.info`、`scene.*`、`storage.*`），每项调用都校验清单权限，storage 按插件 id 隔离命名空间。

### 项目级 Editor 扩展（Unity 式 `Editor/` 约定）

项目根目录下的 `Editor/` 属于编辑器运行时，与 Player 完全隔离：

```text
MyProject/Editor/hello.js                      # 单文件，命令 local.hello.run
MyProject/Editor/tools/extension.json + index.js  # 带清单的目录扩展
```

脚本在同一个 worker + `node:vm` 沙箱中执行，可以 `api.registerCommand()` / `api.registerMenuItem()`，并通过 `api.host.projectInfo/sceneList/sceneGet/storageGet/storageSet` 访问宿主；权限仅限 `project:info`、`scene:read`、`storage`。扩展默认不启用，需在“文件 → 插件管理器 → 项目扩展（Editor/）”中显式启用，启用状态按项目持久化。后端接口为 `GET /editor-extensions` 与 `POST /editor-extensions/reload|enable|disable|invoke`。

隔离保证：`apps/editor-desktop/lib/extensions/editorExtensions.cjs` 不被 Player 引用；`.vnpkg` 打包排除整个 `Editor/`；即使显式请求，Player 的 `ProjectSource` 也会拒绝包含 `Editor` 路径段的读取。详见 [docs/editor-extensions.md](docs/editor-extensions.md)。

## 打包与测试

```bash
npm run desktop:pack:local
npm run player:desktop:pack:local
node --test tests/editor-backend.test.cjs
node --test tests/editor-mcp.test.cjs
node --test tests/editor-plugins.test.cjs                # 插件系统（扫描器/沙箱/解释器/注册表）
node --test tests/editor-extensions.test.cjs             # 项目级 Editor/ 扩展与 Player 隔离
npx playwright test tests/editor-menu.spec.ts --project=chromium   # 菜单点击 + Editor/ 扩展 GUI 回归
npm run player:test                                  # 播放器单元测试（容器 + 解释器 + 存档 + 分层结构守卫）
npm run player:test:parity                           # 用同一份剧情比对 JS 和 C# 播放过程，需要 .NET 10 SDK
npx playwright test tests/player-electron.spec.ts --project=chromium
VISUNOVIA_PACKED_PLAYER=<exe> npx playwright test tests/player-electron.spec.ts --project=chromium  # 对构建产物跑 GUI E2E
```

> 若 shell 中残留 `ELECTRON_RUN_AS_NODE=1`，Electron 会以 Node 模式启动，GUI 测试会直接失败；
> 运行 E2E / 打包前请先清除该变量。

## MCP

编辑器本机服务提供基于 Streamable HTTP 的 MCP 端点：`http://127.0.0.1:32523/mcp`。它与编辑器共享当前项目状态，完整支持 MCP 2025-11-25 会话链路：`initialize` / `notifications/initialized`、`ping`、`tools`、`resources`（含模板、订阅与 `resources/updated` 通知）、`prompts`、`logging`、SSE 流和 `DELETE` 会话终止。

当前注册 **38 个工具**，覆盖工程管理、场景增删改查、节点编辑（对话/选项/分支/逻辑/事件/角色控制）、整段 `.vns` 剧本编译与反编译、场景与工程校验、资源与脚本读写；另提供 6 个静态资源、4 个资源模板和 4 个提示模板。工具与资源详情见 [docs/MCP.md](docs/MCP.md)。

MCP 默认关闭。在「偏好设置 → MCP」启用服务并复制访问令牌后，使用该页面显示的地址连接客户端。每条 MCP 请求都需要 Bearer 令牌。完整握手、自检和客户端配置见 [MCP 集成文档](docs/MCP.md)。

桌面界面通过 Electron IPC 使用编辑器 API。本机 HTTP API 默认关闭。需要浏览器或自动化访问时，先在启动编辑器的环境中配置独立的高熵 `VISUNOVIA_HTTP_API_TOKEN`（32 至 128 个 URL 安全字符）。浏览器打开编辑器本机服务地址，使用用户名 `visunovia` 及令牌登录。自动化客户端使用 `Authorization: Bearer <令牌>`。HTTP API 与 MCP 使用独立令牌。

## 🎯 项目架构

### 前端架构

#### 节点系统
采用"大类型节点 + 子类型"的设计理念：

```
节点类型 (6种)
├── StartNode        # 开始节点
├── EndNode          # 结束节点
├── EventNode        # 事件节点（9种子类型）
│   ├── PlayBGM          # 播放背景音乐
│   ├── StopBGM          # 停止背景音乐
│   ├── PlaySFX          # 播放音效
│   ├── PlayVoice        # 播放语音
│   ├── ChangeBackground # 切换背景
│   ├── ShowCharacter    # 显示角色
│   ├── HideCharacter    # 隐藏角色
│   ├── CameraShake      # 镜头震动
│   └── FadeScreen       # 屏幕淡入淡出
├── DialogueNode     # 对话节点
├── BranchNode       # 分支节点
└── LogicNode       # 逻辑节点（3种子类型）
    ├── SetVariable      # 设置变量
    ├── Conditional      # 条件判断
    └── Delay            # 延迟
```

#### 状态管理
使用 Pinia 进行状态管理，主要 Store：

- `useEditorStore` - 编辑器状态（选中节点、项目信息）
- `useNodeGraphStore` - 节点图状态（节点、连接）
- `useUIStore` - UI 状态（面板显示/隐藏）
- `useLocalizationStore` - 国际化状态
- `useUndoRedoStore` - 撤销/重做历史

#### 组件结构
```
AppLayout
├── MenuBar           # 菜单栏
├── Toolbar           # 工具栏
├── ProjectPanel      # 项目面板
├── BaklavaEditor     # 节点图编辑器
├── InspectorPanel    # 属性检查器（支持动态属性）
├── HierarchyPanel    # 层级面板
├── ConsolePanel      # 控制台面板
└── StatusBar         # 状态栏
```

### 后端架构

#### API 控制器
- `EditorController` - 编辑器操作
- `FileBrowserController` - 文件浏览
- `LocalizationController` - 本地化管理
- `ProjectController` - 项目管理
- `ResourceController` - 资源管理
- `SceneGraphController` - 场景图管理
- `SettingsController` - 设置管理
- `SystemController` - 系统信息

#### 本地化系统
支持 `.po` 格式的本地化文件，自动解析并提供多语言支持。

## 🔧 开发指南

### 添加新节点

1. 在 `Visunovia.Editor/src/components/baklava-nodes/` 创建节点文件：
```typescript
// EventNode.ts
import { defineNode, ExecInterface } from 'baklavajs'

export default defineNode({
  type: 'EventNode',
  title: 'Event',
  inputs: {
    execIn: () => new ExecInterface('exec_in'),
  },
  outputs: {
    execOut: () => new ExecInterface('exec_out'),
  },
})
```

2. 在 `nodeRegistry.ts` 中注册节点：
```typescript
import EventNode from '@/components/baklava-nodes/EventNode'

export function registerAllNodes(editor) {
  editor.registerNodeType(EventNode)
}
```

3. 添加国际化文本：
```typescript
// zh-CN.po
msgid "nodes.event"
msgstr "事件"
```

### 添加新页面

1. 创建 Vue 组件：
```vue
<!-- src/pages/NewPage.vue -->
<template>
  <div class="new-page">
    <h1>New Page</h1>
  </div>
</template>

<script setup lang="ts">
</script>
```

2. 添加路由：
```typescript
// router/index.ts
const routes = [
  { path: '/new-page', component: NewPage },
]
```

### 添加本地化文本

在 `Localizations` 中添加 PO 条目：
```po
msgid "nodes.customEvent"
msgstr "自定义事件"
```

## 📦 构建产物

`npm run desktop:pack:local` 在 `dist-desktop/win-unpacked` 生成可运行的 Electron 编辑器。

## 🐛 调试

- 使用 `npm run dev` 启动 Vite 与 Electron。
- 从 Electron DevTools 检查渲染器，使用终端输出检查 Node 后端。

## 📚 相关文档

- [Player 架构与分层](./docs/player-architecture.md)
- [剧本脚本语言](./docs/剧本脚本语言.md)
- [运行时扩展脚本语言设计](./docs/脚本语言设计.md)
- [VNScript 规格：真 C# / CLR 托管](./docs/VNScript-规格.md)
- [VNScript 与完整 CLR：可行性、代价与选型](./docs/VNScript-CLR-运行时决策.md)
- [MCP 集成与工具参考](./docs/MCP.md)
- [技术架构文档](./Visunovia_UI_Modernization_Roadmap.md)
- [项目分析报告](./Visunovia_VN_Engine_Analysis_Report.docx)

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！

## 📄 许可证

| 组件 | 许可 | 分发要求 |
| --- | --- | --- |
| Editor 及其专用开发工具 | [Visunovia Editor License 1.0](./LICENSE)（VEL-1.0） | 分发原版或修改版时保留同一许可，向接收者提供该版本的完整对应源码。修改版还须标注改动及日期。 |
| Core、Player 和列明的共享运行时 | [BSD-3-Clause](./LICENSE-PLAYER) | 可商用、修改及闭源发行，保留版权、许可条件和免责声明，未经许可不得使用项目或贡献者名称背书。 |

**Editor** 采用自定义源码可用许可，沿用 GPLv3 的分发回馈机制。第 13 条排除 Anthropic, PBC、其关联方及代表它们行事的主体，因此不属于标准 GPL 或 OSI 开源许可。独立用户可为自己的目的选择工具，包括 Claude 和 MCP 客户端。旧版本已授予的权利不受影响。

仅内部修改或在线交互且没有交付软件副本时，无需提供源码。向浏览器发送 Editor 前端代码属于交付该部分副本。提供二进制下载时，可以在同一下载位置一并提供对应版本的源码，或依第 6 条指明等效的获取方式。

**游戏发行** 可将修改后的 Core 与播放器一同闭源分发。即使与 Editor 一起提供，单独授权的运行时修改也无需公开源码。将 Editor 代码移入运行时不会改变其授权。独立创作的剧本、素材和游戏由各自权利人决定授权。导出时请保留随包的 `LICENSE-PLAYER.txt`、`LICENSE-VUE.txt` 及其他适用声明。第三方组件和字体沿用各自许可。
