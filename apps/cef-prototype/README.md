# Visunovia 的 C# + CEF 桌面原型

Windows x64 本地兼容性测试，采用 .NET 10、WinForms、[CefSharp 158.0.70](https://www.nuget.org/packages/CefSharp.WinForms.NETCore/158.0.70)、CEF 158.0.7 和 Chromium 158.0.8127.108。使用当前编辑器和播放器的 Vite 产物，不依赖 Electron、WebView2、Rust 或 Ultralight。正式应用和原始样例均未修改。

原先评估的 [Ultralight 免费 SDK 缺少媒体播放](https://ultralig.ht/pricing)，播放器进入剧情时抛出 `Can't find variable: Audio`。其[官网通用条款 第 4.9 节](https://ultralig.ht/terms)还对第三方创作工具和运行时另作规定。当前原型使用 Chromium 原生音频 API，未实现任何 C# 音频替代层。

## 运行与复现

直接打开 `build/cef-poc/packages/<名称>/Visunovia.Cef.exe`，或完整解压同名 ZIP 后运行。程序会打开测试样例和日志控制台。只使用可信的内置样例。正式应用依赖的 Electron 菜单、预加载接口和导出流程没有移植。

- `editor` 和 `player` 由 C# 管理窗口、回环 HTTP 服务、会话和进程。它们通过随附的 `node.exe` 子进程复用当前的编辑器服务及播放器内容服务。
- `web` 使用现有 `exportWeb` 导出的样例，由 C# 提供静态资源与 HTTP Range 支持。运行时无 Node.js，只覆盖 Web 导出能力。
- `framework` 需要预装 .NET 10 Desktop Runtime x64。`standalone` 自带 .NET。两种均需系统具备 [Visual C++ v14 x64 运行库](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist?view=msvc-170)，未测试纯净 Windows。
- 交互数据在 `%LOCALAPPDATA%\Visunovia-Cef-Probe\<模式>\interactive`。每个自动化测试创建独立目录。交互 Web 端口为 `127.0.0.1:37550`。测试时仅在 Chromium 进程内静音，不改系统音量。

在仓库根目录使用 PowerShell。依赖 Windows x64 Node.js（本机 v26.13.1）、仓库根目录与两个前端各自的 npm 依赖、可构建 .NET 10 的 SDK、`tar.exe` 和 `curl.exe`。首次构建需访问 NuGet 和上游项目的许可证文件。最后一项多格式测试额外需要 `ffmpeg.exe`，它只用于本机生成测试素材。

```powershell
node apps/cef-prototype/prepare.cjs
node apps/cef-prototype/package.cjs
node apps/cef-prototype/verify.cjs
node apps/cef-prototype/formats.cjs
```

单独构建和验证一个版本可使用 `node apps/cef-prototype/package.cjs player standalone` 和 `node apps/cef-prototype/verify.cjs player-standalone`。`package.cjs` 会替换同名原型目录及 ZIP。`verify.cjs` 把 ZIP 解压到仓库外的临时目录，校验体积、运行库和声明文件，启动真实的 CEF 窗口，在屏幕外执行流程并通过 DevTools 截图。

## 实测结果

| 模式 | 预装 .NET 解压 / ZIP（MiB） | 自带 .NET 解压 / ZIP（MiB） |
| --- | ---: | ---: |
| 编辑器 | 544.85 / 230.39 | 662.05 / 277.91 |
| 桌面播放器 | 522.20 / 224.00 | 639.40 / 271.52 |
| Web 导出播放器 | 426.38 / 186.96 | 543.58 / 234.49 |

保留完整 CEF 资源和语言包，CEF 相关文件约 420.68 MiB。桌面两个版本各带约 95.45 MiB 的 Node.js。自带 .NET 的宿主另增约 117.12 MiB。统计为 Release 文件字节总和及实际 ZIP，未含安装器、VNScriptHost、用户游戏资源或运行缓存。构建时本机已有 Electron 解压目录为编辑器 516.83 MiB、播放器 428.62 MiB。功能和构建版本有差异，仅用于体积参考。

- **编辑器**　原样例的 `jump_back` 节点只有输入，生成器仍创建了 [一条从 execOut 出发的连线](../../scripts/make-sample-project.cjs#L121)，与 [JumpNode 定义](../../Visunovia.Editor/src/components/baklava-nodes/JumpNode.ts#L23) 不符。原样导入显示 19 个节点并触发保存保护。默认仅在样例工作副本移除 `e_jump_back_execOut_label`。随后 19 个节点、19 条连线导入成功，保存请求返回 200，重开数量一致，切换至 Monaco 可见剧本文本。`--test --raw` 可复现保存保护，预期退出码 1。未关闭编辑器的数据保护。
- **播放器**　两种模式均验证标题、中文本地化、立绘解码、条件分支、选项存档、图书馆路线、刷新后读档、便利店路线、输入确认、第二场景和结局。读档是一次页面刷新，未验证跨进程重启。
- **音频**　在标题界面通过 CEF 发送鼠标输入并检查 `navigator.userActivation`，保留默认自动播放策略。测试脚本以真实 `<audio>` 播放 `bell.wav`，再观察游戏本身的 `new Audio()`。验证播放 Promise 成功、时间推进、音效结束和读档后 BGM 恢复。未做听感判断。`formats.cjs` 在临时 Web 副本中转码并播放七个样本，WAV、MP3、Ogg/Vorbis、Ogg/Opus、FLAC 通过，裸 AAC 和 AAC 编码 M4A 失败。
- **仍有警告**　Monaco 缺少 worker 配置，回退主线程。项目就绪前有表达式和 VNScript 请求返回 400。样例读档后 `onDialogue` 两次读取未初始化的 `dialogues`，未阻止跑到结局。参见[样例程序集](../../scripts/make-sample-project.cjs#L207)和[恢复场景入口](../../Visunovia.Player/src/runtime/gameSession.ts#L596)。
- **未验证**　输入法、拖放、剪贴板、多窗口、插件、真实 VNScript 执行、视频、正式游戏导出与受保护的 `.vnpkg`。播放器样例图片由脚本生成，纯色块是预期素材。

本机生成的[体积明细](../../build/cef-poc/packages/sizes.json)、[编辑器截图](../../build/cef-poc/results/standalone/editor-editor.png)、[剧本截图](../../build/cef-poc/results/standalone/editor-monaco.png)、[剧情截图](../../build/cef-poc/results/standalone/player-dialogue.png)、[读档截图](../../build/cef-poc/results/standalone/player-restored.png)、[格式测试](../../build/cef-poc/results/formats/codecs.json)和日志均留在 `build/cef-poc`，未纳入版本控制。

## 许可证和发行范围

本原型仅供内部评估。打包时 `licenses.cjs` 收集下列材料。

- [CEF](https://github.com/chromiumembedded/cef/blob/master/LICENSE.txt) 和 [CefSharp](https://github.com/cefsharp/CefSharp/blob/master/LICENSE) 均为 BSD 三条款。二进制再发行须保留版权声明、许可条件和免责条款，并遵守名称背书限制。在这两份许可中未发现要求游戏创作平台另签协议的条款。
- 各 ZIP 附 `licenses/CEF`、`licenses/CefSharp`、前端声明、仓库两份许可证。Chromium 的 `CREDITS.html` 从实际运行的 `chrome://credits/` 导出。含 Node 或 .NET 运行时的包也带相应许可。各组件仍适用各自的许可条款。
- 正式对外发行前，需按实际二进制核对 [FFmpeg 的 LGPL 要求](https://ffmpeg.org/legal.html)，包括对应源码的提供方式和重新链接条件。本次没有制作相应源码分发包。还需核对第三方字体、插件及游戏素材的授权。
- 仓库 [LICENSE](../../LICENSE) 为未单独授权的第一方内容规定了默认许可。[LICENSE-PLAYER](../../LICENSE-PLAYER) 列出的 BSD 运行时目录尚未明确包含 `apps/cef-prototype`。要让第三方随游戏分发该宿主，需先由权利人明确宿主的适用许可和范围。本原型没有修改项目授权。
