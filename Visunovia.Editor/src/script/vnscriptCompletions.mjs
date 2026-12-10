/**
 * VNScript（真 C#）的补全逻辑，纯函数、不依赖 Monaco，便于单测。
 *
 * Monaco 那一层只负责把这里的 items 翻译成 CompletionItem 结构
 * （见 src/script/vnscriptMonaco.ts），判断逻辑全在这里。
 */

/** 检查器认的特性；insertText 用 Monaco snippet 语法 */
export const VNSCRIPT_ATTRIBUTES = [
  {
    label: 'Script',
    insertText: 'Script("${1:id}")',
    snippet: true,
    detail: '[Script("id")] 标记脚本入口，id 在 bundle 内唯一',
  },
  {
    label: 'SerializeField',
    insertText: 'SerializeField',
    detail: '[SerializeField] 把私有字段暴露到检查器（public 字段不需要）',
  },
  {
    label: 'Header',
    insertText: 'Header("${1:分组}")',
    snippet: true,
    detail: '[Header] 检查器分组标题',
  },
  {
    label: 'Tooltip',
    insertText: 'Tooltip("${1:说明}")',
    snippet: true,
    detail: '[Tooltip] 鼠标悬停说明',
  },
  {
    label: 'Range',
    insertText: 'Range(${1:0}, ${2:1})',
    snippet: true,
    detail: '[Range(min, max)] 数值滑杆并钳制',
  },
  {
    label: 'TextArea',
    insertText: 'TextArea(${1:3}, ${2:6})',
    snippet: true,
    detail: '[TextArea(minLines, maxLines)] 多行文本框',
  },
  {
    label: 'Asset',
    insertText: 'Asset("${1|image,audio,video,font,script,file|}")',
    snippet: true,
    detail: '[Asset(kind)] 资源选择器，值存工程相对路径',
  },
  {
    label: 'ReadOnly',
    insertText: 'ReadOnly',
    detail: '[ReadOnly] 检查器只展示，不可编辑',
  },
  {
    label: 'HideInInspector',
    insertText: 'HideInInspector',
    detail: '[HideInInspector] 不显示在检查器里',
  },
]

/** 生命周期钩子；同时兼容 Godot 与 MonoGame 的命名 */
export const VNSCRIPT_HOOKS = [
  { label: 'Awake', detail: '实例创建后、Start 之前' },
  { label: 'Start', detail: '首帧之前' },
  { label: 'Update', detail: '每帧' },
  { label: 'OnEvent', detail: '收到场景事件：OnEvent(string name, object payload)' },
  { label: 'OnValidate', detail: '检查器改完字段后回调' },
  { label: 'OnDestroy', detail: '销毁时' },
  { label: '_Ready', detail: 'Godot 别名 → Start' },
  { label: '_Process', detail: 'Godot 别名 → Update' },
  { label: 'Initialize', detail: 'MonoGame 别名 → Awake' },
  { label: 'LoadContent', detail: 'MonoGame 别名 → Start' },
]

/** 宿主提供的 API 面（对应 Visunovia.Scripting） */
export const VNSCRIPT_API = [
  { label: 'Debug.Log', insertText: 'Debug.Log(${1:message});', snippet: true, detail: '打印到编辑器控制台' },
  { label: 'Debug.LogWarning', insertText: 'Debug.LogWarning(${1:message});', snippet: true, detail: '警告' },
  { label: 'Debug.LogError', insertText: 'Debug.LogError(${1:message});', snippet: true, detail: '错误' },
  { label: 'Vector2', insertText: 'Vector2', detail: '二维向量（X/Y）' },
  { label: 'Color', insertText: 'Color', detail: '颜色（R/G/B/A，0–1）' },
]

/** 常用类型，用来提醒脚本作者「这里只有 BCL，没有引擎 API」 */
export const VNSCRIPT_TYPES = [
  'int', 'long', 'double', 'float', 'bool', 'string', 'object',
  'List<>', 'Dictionary<,>', 'Task', 'Action', 'Func<>', 'Vector2', 'Color',
]

export const VNSCRIPT_ASSET_KINDS = ['image', 'audio', 'video', 'font', 'script', 'file']

const ATTRIBUTE_PREFIX_RE = /\[\s*[A-Za-z]*$/
const ASSET_STRING_RE = /\[Asset\(\s*"[^"]*$/
const MEMBER_SITE_RE = /^\s*(?:public|private|protected|internal)\s+[\w<>\[\],.?\s]*$/m

const MEMBER_DECLARATION_RE =
  /\b(?:public|private|protected|internal)\s+(?:static\s+|readonly\s+|const\s+|async\s+|virtual\s+|override\s+|partial\s+)*([A-Za-z_][\w<>\[\],.?]*(?:\s*,\s*[A-Za-z_][\w<>\[\],.?]*)?)\s+([A-Za-z_]\w*)\s*(\(|;|=|\{)/g

/**
 * 从当前文档里抠出字段与方法名，补全时优先给「我自己写过的东西」。
 * 不是为了精确解析 C#（那是 Roslyn 的活），够补全用就行。
 */
export function extractVnScriptMembers(text) {
  const fields = new Set()
  const methods = new Set()
  if (typeof text !== 'string' || text.length === 0) return { fields: [], methods: [] }

  MEMBER_DECLARATION_RE.lastIndex = 0
  let match
  while ((match = MEMBER_DECLARATION_RE.exec(text)) !== null) {
    const [, , name, terminator] = match
    if (terminator === '(') methods.add(name)
    else fields.add(name)
  }
  return { fields: [...fields], methods: [...methods] }
}

function attributeItems() {
  return VNSCRIPT_ATTRIBUTES.map((item) => ({
    label: item.label,
    kind: 'attribute',
    insertText: item.insertText,
    snippet: Boolean(item.snippet),
    detail: item.detail,
  }))
}

function assetKindItems() {
  return VNSCRIPT_ASSET_KINDS.map((kind) => ({
    label: kind,
    kind: 'asset',
    insertText: kind,
    detail: `[Asset] 种类：${kind}`,
  }))
}

function hookItems() {
  return VNSCRIPT_HOOKS.map((hook) => ({
    label: hook.label,
    kind: 'hook',
    insertText: `public void ${hook.label}()\n{\n\t\${0}\n}`,
    snippet: true,
    detail: hook.detail,
  }))
}

function apiItems() {
  return VNSCRIPT_API.map((item) => ({
    label: item.label,
    kind: 'api',
    insertText: item.insertText || item.label,
    snippet: Boolean(item.snippet),
    detail: item.detail,
  }))
}

function typeItems() {
  return VNSCRIPT_TYPES.map((type) => ({
    label: type,
    kind: 'type',
    insertText: type,
    detail: '脚本可用的类型',
  }))
}

function memberItems({ fields, methods }) {
  return [
    ...fields.map((name) => ({
      label: name,
      kind: 'member',
      insertText: name,
      detail: '当前脚本的字段',
    })),
    ...methods.map((name) => ({
      label: name,
      kind: 'member',
      insertText: `${name}()`,
      detail: '当前脚本的方法',
    })),
  ]
}

/**
 * 根据光标位置决定补全集合。
 * @returns {{ context: 'attribute'|'asset'|'member'|'default', items: Array<object> }}
 */
export function collectVnScriptCompletions({ text = '', offset = 0, members = null } = {}) {
  const before = text.slice(0, Math.max(0, Math.min(offset, text.length)))

  if (ASSET_STRING_RE.test(before)) {
    return { context: 'asset', items: assetKindItems() }
  }
  if (ATTRIBUTE_PREFIX_RE.test(before)) {
    return { context: 'attribute', items: attributeItems() }
  }

  const extracted = members || extractVnScriptMembers(text)
  const currentLine = before.slice(before.lastIndexOf('\n') + 1)

  if (MEMBER_SITE_RE.test(currentLine)) {
    // 正在写成员声明：类型 + 钩子 + 自家成员
    return {
      context: 'member',
      items: [...typeItems(), ...hookItems(), ...memberItems(extracted)],
    }
  }

  return {
    context: 'default',
    items: [...memberItems(extracted), ...apiItems(), ...typeItems(), ...hookItems()],
  }
}
