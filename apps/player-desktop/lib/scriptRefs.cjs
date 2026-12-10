// CustomEventNode 的 scriptRef 解析规则：扫描端（vnpkg）与运行时（source）共用同一份实现。
//
// 运行时规则是 `String(scriptRef).replace(/\.[^.]+$/, '')` —— 注意 `[^.]+` 允许包含
// 路径分隔符，所以 `Assets/v1.2/evil` 的基名是 `Assets/v1`（不是 `Assets/v1.2/evil`）。
// 扫描端曾用 `\.[^./\\]+$`，遇到带点的目录名会算出另一组候选，真正会被执行的
// `Assets/v1.js` 完全漏扫；两套规则必须只保留一份。
'use strict'

const SCRIPT_EXTENSIONS = ['.actelia', '.js', '.csx']
const DEFAULT_SCRIPT_DIRECTORY = 'Assets/CustomScripts'
const VNSCRIPT_REF = /\.vnscript$/i

function isVnScriptRef(scriptRef) {
  return VNSCRIPT_REF.test(String(scriptRef ?? ''))
}

// 运行时先精确匹配 scriptRef 本身，再按下面的基名依次换扩展名。
function scriptRefBase(scriptRef) {
  return String(scriptRef ?? '').replace(/\.[^.]+$/, '')
}

// 返回运行时真正会尝试的路径，顺序固定为「原始路径 → 依次扩展名」。
// 与 source.cjs 的 hydrateCustomScripts 完全对应（含默认脚本目录的回退）。
function customScriptCandidates(scriptRef, nodeId) {
  const raw = String(scriptRef ?? '') || `${DEFAULT_SCRIPT_DIRECTORY}/${nodeId}.actelia`
  if (isVnScriptRef(raw)) return []
  const base = scriptRefBase(raw)
  return [...new Set([raw, ...SCRIPT_EXTENSIONS.map((extension) => `${base}${extension}`)])]
}

module.exports = {
  SCRIPT_EXTENSIONS,
  DEFAULT_SCRIPT_DIRECTORY,
  customScriptCandidates,
  isVnScriptRef,
  scriptRefBase,
}
