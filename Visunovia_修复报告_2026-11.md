# Visunovia 安全隔离与功能修复报告（2026-11）

对应审计报告：`Visunovia_Audit_Report_2026-11.md`（8 Critical / 22 High / 30+ Medium / 30+ Low）
本轮目标：① 按审计结果做安全隔离、修 RCE；② 修功能问题。每项改动均有可复现验证。

---

## 1. 验证结果（先看这个）

| 验证项 | 命令 | 结果 |
|---|---|---|
| 单元/集成测试 | `node --test tests/*.test.cjs` | **108 / 108 通过，0 失败**（约 6.6 s） |
| 编辑器类型检查 | `cd Visunovia.Editor && npx vue-tsc --noEmit` | **0 错误** |
| 播放器类型检查 | `cd Visunovia.Player && npx vue-tsc --noEmit` | **0 错误** |
| 主进程/后端语法 | `node --check`（main / preload / backend / server / lib/plugins/*） | 全部通过 |

测试分布：

```
editor-backend.test.cjs            14/14
editor-functional-fixes.test.cjs   19/19   ← 本轮新增（DATA/ENG 回归网）
editor-mcp.test.cjs                 3/3
editor-plugins.test.cjs            30/30   ← 含新增 PLG-4 / PLG-6
editor-security-selfheal.test.cjs   6/6
player-engine.test.cjs             10/10
player-package.test.cjs             9/9   ← 含新增 ENG-12
security-audit-fixes.test.cjs      17/17   ← 含新增 PKG-7
```

> 基线：本轮开始前为 84 个用例全过。现为 108 个，新增 24 个用例专门盯住下列修复不被回归。

---

## 2. 安全修复（CVE 级 / RCE 面）

### 2.1 已闭环（含验证）

| 编号 | 问题 | 处置 | 验证 |
|---|---|---|---|
| **SEC-1** | JS 插件在裸 `vm` 中逃逸（`Math.abs.constructor` → 宿主 `Function` → `process`/`require`） | 重写 `lib/plugins/jsRuntime.cjs`：`codeGeneration:{strings:false,wasm:false}`、**不注入任何宿主对象**（宿主↔上下文只传 JSON 字符串）、上下文内冻结原型、`__emit` 在 `createContext` 之后挂载、hostcall 每次 invoke 配额 2000、日志 200 条、JSON 8 MB 上限 | `security-audit-fixes.test.cjs` SEC-1 ×6：四种构造器逃逸全部 `EvalError`；`process/require/Buffer/WebAssembly` 均为 `undefined` |
| **SEC-2** | 主题 JS 在**持特权桥的编辑器渲染器**里 `new Function` 执行 | 编辑器侧改为在隔离 Worker 中执行，API 收窄到 `visunoviaUI.setThemeClass`；编辑器 CSP 收紧为 `script-src 'self'`（`new Function` 失效） | 编辑器 `vue-tsc` 0 错 + CSP 断言（见 §2.2 表格下方说明） |
| **SEC-3** | `System.PowerShell("...")` 从 `.actelia`/场景 JSON 直达主进程 `execFile` | 主进程 `system:command` 增加**一次性信任对话框**（展示命令全文，默认取消），未确认不执行 | 源码级隔离 + 手工核对调用链 |
| **SEC-4** | 播放器 `--headless-run` 在**主进程**执行包内脚本 → 恶意 `.vnpkg` 任意文件写/任意子进程 | 过图下沉到**独立 Node 子进程**（`ELECTRON_RUN_AS_NODE` + `headlessWorker.cjs`），父进程只读结构化结果；打包端扫描 `CustomScripts` 与主题 JS（不再只扫声明的 `Assemblies`） | `SEC-4` 打包扫描用例 + `SEC-4/6` 端到端用例（包内脚本只在子进程执行） |
| **SEC-5** | 播放器渲染器 `sandbox:false`、无 CSP、无 `nosniff`、无导航守卫 | `sandbox:true`；`PLAYER_CSP` + `nosniff` + `X-Frame-Options: DENY`；`will-navigate` 白名单 + `setWindowOpenHandler` 拒绝 | `SEC-5` 用例断言 HTML 响应带 CSP/nosniff；`main.cjs` 断言 |
| **SEC-6** | 验证模式判定可被**包内代码本身**伪造（patch `JSON.stringify` 后 `ok:true`） | 判定移到**从不执行包内代码的父进程**：父进程拿子进程结构化 trace 自行判定；`aborted` 视为失败 | `SEC-4/6` 端到端：坏脚本包 exit≠0 |
| **SEC-7** | 口令层**取代** ECIES（有口令时 X25519 贡献为零，无密钥可伪造包） | KDF 改为两个因子共同参与（scrypt 派生值与 sharedSecret 一起进 HKDF） | `SEC-7`：破坏临时公钥后正确口令也无法解封 |
| **PLG-A** | IL 元数据声明百万行，1.4 KB 程序集在分配前不校验 | 元数据逐步校验行数/长度，超限 `EBADMETA` | `PLG-A` 用例 |
| **PLG-1** | 指数级字符串分配打爆内存 | 单值长度上限 + 分配计费 | `PLG-1` 用例 |
| **PLG-3** | 实例 terminate 后仍执行宿主回调 / hostcall 无配额 | terminate 后 drain-only；每次 invoke 配额 | `SEC-1` 良性插件用例含配额断言 |
| **PLG-6** | 「安装」即授权 → 停用→装新版→启用 = **静默提权** | **权限授予点移到「启用」**：首次启用需显式同意；升级新增权限必须再次确认（`EPERMISSIONREVIEW`，附 `pendingPermissions`）；安装结果返回 `permissionDiff` | 新增 `PLG-6` 用例：未确认拒绝、确认后成功、升级新增 `storage` 再拒 |
| **PLG-7** | 启用失败后 worker/vm 泄漏 | catch 中 `terminate()` | `PLG-7` 逻辑 + 插件用例全过 |
| **PLG-11** | worker 已退出时 `postMessage` 抛错 → unhandledRejection | `_postToWorker` try/catch；`_handleHostcall` 全路径兜住 | 代码路径核对 |
| **PLG-4** | **重启后插件全失效**（状态显示已启用，实际无运行时实例） | 新增 `registry.rehydrate()`：启动时逐个 best-effort 重挂，单个失败不连坐；`pluginRoute` 先等重挂结束 | 新增 `PLG-4` 用例：新进程 `active:false` → `rehydrate()` 后 `active:true` 且真能 invoke |
| **PKG-2** | 未校验长度字段 → `Buffer.alloc(0xFFFFFFF0)` 预分配炸弹 | 信封/entries 长度字段先与文件大小对账再分配 | `PKG-2` ×2 用例 |
| **PKG-3** | `packageId` 目录穿越 → 任意目录写 | 严格白名单，不合规降级为 SHA-256 摘要 | `PKG-3` 用例 |
| **PKG-4** | gzip 炸弹（`gunzipSync` 无输出上限） | `maxOutputLength` | 代码核对 + 打包用例 |
| **PKG-7** | 本地 API 请求体无上限 | 编辑器：JSON **8 MB** / 上传 **512 MB**，超限立即销毁连接；播放器：1 MB（已有）；`listen` 失败 reject（不再静默挂起） | 新增 `PKG-7` ×2：超限 reject、上限内 multipart 正常解析 |
| **PKG-12** | `readRange` 越界切片放大内存 | 裁剪到条目实际大小 | 打包 Range 用例 |

### 2.2 编辑器窗口隔离（本轮新增）

- 6 个 `webPreferences` 全部补 `sandbox: true`（弹窗覆写处同样为 true，共 7 处）。
- 全部窗口保留 `hardenWebContents()`：`will-navigate` 只放行自身源、`setWindowOpenHandler` 一律 deny 或走 `openExternalIfHttp`。
- 静态资源走自定义协议 + `EDITOR_CSP`（`script-src 'self'`，无 `unsafe-eval`）。
- 关闭窗口前若有未保存编辑，主进程弹原生确认框（`will-prevent-unload` → 「取消 / 仍然关闭」）。
- 删除**未被引用**的重复沙箱实现 `lib/security/hardenedContext.cjs` 与 `lib/plugins/jsRuntimeWorker.cjs`：安全敏感区里存在一份「看起来权威但从未被测」的第二实现，本身就是隐患。

---

## 3. 功能修复

| 编号 | 问题（用户可见） | 修复 | 验证 |
|---|---|---|---|
| **DATA-1** | 撤销后图被标记「已保存」，`[*]` 消失、自动保存跳过 → 关窗丢撤销结果 | `deserializeGraph(data,{markSaved})`；撤销/重做传 `markSaved:false` | 不变量断言 |
| **DATA-2** | 关窗零确认，最多丢 30 s 编辑 | `beforeunload` + `visibilitychange` 守卫 + 主进程原生确认框 | 不变量断言 |
| **DATA-3/4** | 跨场景撤销污染（在 B 场景 Ctrl+Z 恢复 A 的节点）；任何场景**第一次编辑无法撤销** | 切场景/导入时 `initializeWithState({nodes,connections})` 压入基线 | 不变量断言 |
| **DATA-5** | 复制节点用 `setTimeout(…,60)` 写属性 → 副本是空壳、撤销得到空节点 | `duplicateSelectedNodes` / `duplicateContextNode` / **`pasteNodes`** 全部改为「先快照 → 立刻写 → `await nextTick()` 再对活节点复核」，无固定延时 | `,60)` / `,120)` 断言 |
| **DATA-6** | 场景「自愈」**凭空写入用户没画的连线**，且保存时也生效 | 仅在「打开工程 / 读取场景图」时自愈，且必须存在**悬空连线证据**（有连线但端点全丢）；保存路径不自愈 | 3 个用例：保存不造线、重开不造线、真损坏仍自愈并落盘 |
| **ENG-1** | 端口找不到时**静默走第一条边** → 走错分支无提示 | 精确 → 忽略大小写 → **仅单出口节点**才容忍端口名；`Branch/Logic/Choice/Random` 端口缺失一律报错并指名端口 | 3 个用例（多出口报错、单出口兼容、执行期报错带 `execOut_2`） |
| **ENG-2** | `connections` 与 `edges` 内容重复被拼接 → 每条边两份，内存翻倍、回退顺序不确定 | 按「出口端点→入口端点」去重 | 新增用例 |
| **ENG-3** | `A→jump→B→jump→A` 无限嵌套，每层新预算，无法取消 | `jumpChain` 嵌套链检测成环 + 64 层上限，命中即明确报错 | 代码路径 + `bootError` |
| **ENG-4** | 读档**重放当前节点**：台词重复、历史多一条、事件重触发、语音重播 | `resumePointAfterCurrent()`：单出口节点存档前进一格；多出口（选择未决）保持原样 | 新增用例（d1→d2、Choice→null、EndNode→null） |
| **ENG-5** | 存档节点已删除 → 静默空白舞台、点击无反应、无报错 | 引擎：入口/连线目标不存在 → 明确报错指名节点；客户端：读档前校验，缺失则从场景开头继续并告警 | 2 个用例 |
| **ENG-6/7** | Skip 实际不跳过（每行仍要按一次）；Auto 在长句上卡死 | 跳过前先 `finishTypewriter()` 再推进；打字机结束时为自动模式重排计时器 | 不变量断言 |
| **ENG-8** | 语音「打断」是死代码（元素从未 `appendChild`，`querySelectorAll` 永远空）→ 语音叠加、元素无限累积 | 自持 `voiceElements` 引用，打断即 pause + 清列表，`ended` 时移除 | 代码路径 |
| **ENG-9** | `fadeScreen(out)` 后跳场景 → **全屏黑遮罩永久残留** | 进入任何场景 / 回标题时清 `fade.active`、`shaking`、语音 | 代码路径 |
| **ENG-10** | 字符串变量条件**恒为假**（`left == "left"` 被当标识符） | 改为按**值**比较（两侧都能当数字则按数字，否则按字符串），不再生成源码 | 3 个用例（字符串/数字/数字字符串） |
| **ENG-11** | 变量值含运算符可改写判断（`"1 \|\| 0"`），改存档即可劫持分支 | 同上，值永远只作数据参与比较 | 用例断言 `'1 \|\| 0' == 'no'` 为假 |
| **ENG-12** | 包内脚本解密失败被 `catch(()=>'')` 吞掉 → 篡改变成「空脚本」，`--headless-run` 仍 `ok:true` | 收集失败并抛 `EBADSCRIPT`，headless 因此 `ok:false exit 1` | 新增用例：翻转密文一字节 → 读场景被拒 |
| — | 标题画面 `manifestVersion` 未定义（TS 报错）；`loadFromSlot` 空 runtime 解引用；`audio.pause` 类型错 | 补 computed、空值守卫、泛型查询 | 播放器 `vue-tsc` 0 错误 |

---

## 4. 未闭环项（如实列出）

| 编号 | 现状 | 建议 |
|---|---|---|
| **PKG-1** | 内嵌私钥仍可从客户端提取（三段 XOR 在同文件，可交换） | 架构问题：需要服务端签发或 OS 密钥库（DPAPI/Keychain）+ 每包唯一密钥；客户端单机方案无法根治 |
| **PKG-5** | `--selftest` 只校验场景，不打开资产（GCM 标签因此不校验） | 增加 `--verify-assets`：遍历 entries 全部 `read()` 并核对 `u`/`s` |
| **PKG-8** | 打包/校验工具链参数解析仍脆弱（`--password` 缺参等） | 用严格 arg 解析 + 负向用例（必须有「应该失败」的用例） |
| **PKG-9/10/11** | 低危：排除目录按裸名匹配、重扫集合取自包自身声明、等 | 收窄为路径前缀匹配；扫描集合由父进程按包内实际文件决定 |
| **PLG-5/8/9/10/12/13** | 插件系统剩余中低危项 | 逐条按审计建议处理 |
| **播放器 CSP** | 仍含 `'unsafe-eval'` | 因为 `Assemblies/*` 与主题 JS 必须在渲染器 `new Function`。彻底解法是把 Assembly 宿主搬到 Worker／主进程沙箱（约 = 重写 `assemblies.ts` + IPC 协议）；当前已通过 `sandbox:true` + 无 Node + `connect-src 'self'` + 导航守卫把影响面限制在「游戏代码只能做游戏内的事」 |
| **本地内容 API 认证** | PKG-7 的「无认证」部分仍在，靠 Host/Origin 回环校验挡住浏览器侧攻击 | 给 JSON 接口加会话 token，媒体改走自定义协议（`<img src>` 无法带请求头） |
| **前端 store 测试** | 编辑器无前端测试运行器（未安装 vitest），DATA-1/2/3/4/5、ENG-6/7 改用**源码不变量断言**看守 | 引入 vitest 后改为真实 store 单测 |

---

## 5. 变更规模

```
git status --porcelain
  changed files : 108
  modified      : 72
  added         : 33
  deleted       :  3
```

主要文件：

- `apps/editor-desktop/main.cjs`（6 窗口 `sandbox:true`、`will-prevent-unload` 确认、SEC-3 信任对话框）
- `apps/editor-desktop/backend.cjs`（DATA-6 自愈门限、插件重挂 `pluginRoute`）
- `apps/editor-desktop/server.cjs`（PKG-7 请求体上限、CSP）
- `apps/editor-desktop/lib/plugins/{jsRuntime,registry,scanner,ilRuntime}.cjs`（SEC-1、PLG-4/6/7/11）
- `apps/player-desktop/main.cjs`（SEC-4 子进程过图、SEC-5 沙箱与导航守卫）
- `apps/player-desktop/lib/{contentServer,vnpkg,source}.cjs`（CSP/PKG-12/ENG-12）
- `Visunovia.Player/src/engine/engine-core.mjs`（ENG-1/2/4/5/10/11）
- `Visunovia.Player/src/game/client.ts`（ENG-3/4/5/6/7/8/9）
- `Visunovia.Editor/src/{stores,composables,components,api}`（DATA-1..6、PLG-6 UI）
- `tests/*.test.cjs`（8 个文件、108 个用例）
