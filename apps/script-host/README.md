# VNScript Host

VNScript 的运行时骨架：把项目里的 `.vnscript`（真 C#）编译成程序集，在**旁挂的 .NET 进程**里加载、执行，并把脚本字段的元数据暴露给编辑器的检查器。

对应规格：[../docs/VNScript-规格.md](../docs/VNScript-规格.md)。

```
VNScriptHost/          # 宿主进程（stdin/stdout JSON-RPC，行分隔）
Visunovia.Scripting/   # 脚本引用的 API 程序集（特性、Vector2、Color、Debug…）
samples/WeatherScripts # 演示脚本
samples/drive.mjs      # Node 侧最小客户端：hello → load → schema → setValues → invoke
```

## 构建与联调

```powershell
dotnet build VNScriptHost/VNScriptHost.csproj -c Release
dotnet build samples/WeatherScripts/WeatherScripts.csproj -c Release
node samples/drive.mjs
```

播放器版宿主（不带 Roslyn，包体小 ~5 MB）：

```powershell
dotnet publish VNScriptHost/VNScriptHost.csproj -c Release -p:VNScriptPlayer=true
```

## 编译（编辑器宿主专有）

`compile { projectPath, rid, outputDir? }` 用 Roslyn 把 `VNScripts/*.vnscript` 编成**一个** `VNScript.<project>.dll`：

```
VNScripts/
├── Weather.vnscript
├── Weather.vnscript            # 想加 helper 就再放几个，一起编
├── Lib/any/*.dll               # 平台无关的第三方引用
├── Lib/<rid>/*.dll             # 平台相关的
└── build/<rid>/v<时间戳>/       # 编译产物，保留最近 3 个版本
```

- 引用集优先用 `.NET` 目标框架的 **ref 程序集**（`packs/Microsoft.NETCore.App.Ref/<ver>/ref/net10.0`），拿不到时退回运行时程序集并排掉 `System.Private.CoreLib.dll`。
- 每次编译写**新版本目录**，并返回诊断。桌面编辑器浏览脚本和编译时只读取源码或生成产物。检查器要求用户在原生确认窗口中批准当前工程的程序集。
- 执行宿主从本次授权的临时副本加载 DLL。授权绑定工程和程序集 SHA-256，在更换工程、重新编译、停用脚本或关闭编辑器时撤销。获准的脚本以当前系统账户的权限运行。
- 失败时 `compiled:false`、`bundle:null`，诊断数组直接喂 Monaco：`{ severity, id, message, file, line, column }`，`file` 是相对工程的 `VNScripts/xxx.vnscript`。
- 宿主启动时用后台线程预热 Roslyn（冷启首编 1.4–2.3 s → 之后 60–150 ms）。

## 协议（v1）

每行一条 JSON，`{ id, method, params }` → `{ id, ok, result | error }`。

| 方法 | 说明 |
| --- | --- |
| `hello` | 返回协议版本、运行时版本、宿主 RID |
| `load { bundle }` | 加载目录下全部程序集，反射发现 `[Script]` 类，返回脚本与钩子；会先卸载上一个 ALC |
| `schema { script }` | 检查器成员表：分组头、控件种类、当前值、范围、枚举选项、资产种类 |
| `setValues { script, values }` | 写入字段；`[Range]` 钳制、`[ReadOnly]` 拒绝、未知字段报错；随后调用 `OnValidate` |
| `invoke { script, method }` | 调用脚本的公开实例方法 |
| `compile { projectPath, rid }` | Roslyn 编译，返回诊断与产物目录（`-p:VNScriptPlayer=true` 的构建里没有这个方法） |
| `dispose` | 卸载 ALC 并退出 |

`setValues` 返回 `applied` / `errors`，面板据此精确标红字段，而不是整表单报错。

## 与默认 ALC 共享程序集

宿主自己引用 `Visunovia.Scripting`。加载脚本程序集时必须**跳过**已存在于默认 ALC 的同名程序集，否则脚本里的 `[Script]` 与宿主看到的会是两个不同的类型，特性匹配直接静默失败（`scripts: []`）。

## 正式播放

桌面发行按目标 RID 编译脚本并合并检查器值。游戏运行到绑定 `.vnscript` 的自定义事件时，播放器在取得授权后加载程序集。`Awake` 和 `Start` 在该脚本首次执行时调用，`OnEvent` 可接收一个 JSON 参数。`Dialog.Say`、`Game.SetVariable`、`Game.SetPersistent`、`Audio.PlaySfx` 和 `Audio.PlayBgm` 产生由播放器按序应用的指令。异步 C# 方法会等待其返回的 `Task` 完成。

## 接入状态

| 位置 | 状态 |
| --- | --- |
| `apps/editor-desktop/lib/vnscript/host.cjs` | ✅ spawn / 分帧 / 超时 / 崩溃重启；连续两次超时自动杀掉重拉 |
| `apps/editor-desktop/lib/vnscript/service.cjs` | ✅ 工程扫描、`.values.json` 读写、bundle 解析、首次灌值 |
| `apps/editor-desktop/backend.cjs` | ✅ `GET /vnscript/scripts|schema|status|content`、`PUT /vnscript/values|content`、`POST /vnscript/reload|compile|scripts` |
| `Visunovia.Editor/src/components/panels/VnScriptPanel.vue` | ✅ 已注册进 `panelRegistry`（`defaultDock: 'center'`，和节点图并列为「蓝图 \| VNScript」标签页，id `vnscript`）；代码页是 Monaco，补全逻辑在 `src/script/vnscriptCompletions.mjs` |
| `apps/player-desktop` | 按 RID 打包和加载，合并检查器值，原生授权，运行场景自定义事件 |

## 错误码

后端失败时返回 `{ success: false, error, code }`，面板按 `code` 区分「环境没装好」和「脚本写错了」：

| code | 含义 | 怎么修 |
| --- | --- | --- |
| `SCRIPT_HOST_UNAVAILABLE` | 找不到宿主可执行文件 / `dotnet` | 构建 `apps/script-host`，或设 `VISUNOVIA_SCRIPT_HOST` |
| `VNSCRIPT_BUNDLE_MISSING` | `VNScripts/` 下没有已编译的 dll | 构建脚本工程，产出放到 `VNScripts/bundle/` |
| `VNSCRIPT_UNKNOWN_SCRIPT` | bundle 里没有这个 id | 检查 `[Script("id")]` 与文件名 |
| `SCRIPT_HOST_TIMEOUT` | 脚本死循环或宿主卡住 | 已自动重启；检查脚本 |
| `PROJECT_NOT_OPEN` | 工程还没打开完（面板先挂载） | 面板会自动退避重试 8 次；持续出现说明工程没打开 |
| `VNSCRIPT_SCRIPT_EXISTS` | 新建脚本重名 | 换个名字 |
| `VNSCRIPT_INVALID_ID` | 脚本 id 含路径分隔符或 `..` | 用文件名，别拼路径 |
| `READ_ONLY` / `UNKNOWN_FIELD` / `TYPE` | 字段级拒绝 | 见面板上标红的字段 |

## 测试

```powershell
node --test tests/vnscript-host.test.cjs tests/vnscript-service.test.cjs tests/vnscript-inspector.test.cjs
node --test tests/vnscript-backend.test.cjs   # 有 .NET 时跑真实宿主，没有则跳过端到端用例
```


