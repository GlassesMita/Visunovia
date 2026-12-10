#!/usr/bin/env node
// 生成主题包的可视化对照页（离线 HTML），用于人工/截图核对皮肤。
//
// 页面故意复刻编辑器真实 chrome 类名（.app-header / .dock-tabbar / .dock-tab /
// .dock-pane …），并直接引用构建产物里的 CSS，因此看到的就是应用里的效果，
// 不是另写的一套样式。
//
// 用法：node scripts/theme-preview.mjs [outDir]
//   产出 <outDir>/theme-preview-<packId>.html

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

import { BUILTIN_PACK_MAP, resolveThemePack, resolvedPackToCss } from '../Visunovia.Core/src/index.mjs'

const root = process.cwd()
const outDir = path.resolve(root, process.argv[2] || 'www_build')

const assetsDir = path.join(root, 'www_build', 'assets')
const cssFile = fs.readdirSync(assetsDir).find((name) => /^index-.*\.css$/.test(name))
if (!cssFile) {
  console.error('找不到构建产物 CSS，先运行 `cd Visunovia.Editor && npm run build`。')
  process.exit(1)
}

const PACKS = ['visunovia-dark', 'unity-classic']

function page(packId) {
  const resolved = resolveThemePack(BUILTIN_PACK_MAP, packId)
  const { editorCss, stageCss } = resolvedPackToCss(resolved)
  return `<!DOCTYPE html>
<html lang="zh-CN" data-vn-skin="${resolved.skin}" data-vn-theme-mode="${resolved.mode}">
<head>
<meta charset="UTF-8" />
<title>${resolved.name} — 主题包预览</title>
<link rel="stylesheet" href="assets/${cssFile}" />
<style>
${editorCss}
${stageCss}
html, body { height: 100%; }
body { margin: 0; background: var(--vn-bg); color: var(--vn-text); font-family: var(--vn-font-ui); font-size: var(--vn-font-size); }
.app-header { display: flex; align-items: center; gap: 10px; padding: 4px 10px; background: var(--vn-toolbar); border-bottom: 1px solid var(--vn-border); }
.app-toolbar { display: flex; align-items: center; gap: 6px; padding: 4px 10px; background: var(--vn-toolbar); border-bottom: 1px solid var(--vn-border); }
.layout { display: grid; grid-template-columns: 220px minmax(0, 1fr) 260px; height: calc(100% - 64px); }
.dock-pane { background: var(--vn-bg); border-right: 1px solid var(--vn-border); display: flex; flex-direction: column; min-height: 0; }
.dock-pane.right { border-right: 0; border-left: 1px solid var(--vn-border); }
.dock-tabbar { display: flex; background: var(--vn-panel-header); border-bottom: 1px solid var(--vn-border); }
.dock-tab { padding: 3px 10px; font-size: var(--vn-font-size-sm); color: var(--vn-text-muted); background: var(--vn-surface-sunken); border-right: 1px solid var(--vn-border); }
.dock-tab.active { color: var(--vn-text); background: var(--vn-bg); }
.dock-body { padding: 6px; overflow: auto; flex: 1; }
.app-editor { background: var(--vn-canvas-bg); display: grid; place-items: center; }
.ghost { padding: 4px 10px; border: 1px solid var(--vn-border); border-radius: var(--vn-radius-sm); background: var(--vn-surface); color: var(--vn-text); font-size: var(--vn-font-size-sm); }
.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: var(--vn-control-height); padding: 0 4px; }
.row:hover { background: var(--vn-hover); }
.row.selected { background: var(--vn-selection); color: var(--vn-selection-text); }
label { font-size: var(--vn-font-size-sm); color: var(--vn-text); }
input[type="text"], select { width: 110px; }
input[type="checkbox"] { width: 14px; }
.section-title { font-size: var(--vn-font-size-sm); color: var(--vn-text-muted); padding: 6px 4px 2px; }
.stage-wrap { width: 520px; padding: 18px; }
.stage-box { position: relative; aspect-ratio: 16/9; border: 1px solid var(--vn-stage-dialogue-border); border-radius: var(--vn-stage-dialogue-radius); overflow: hidden; background: radial-gradient(circle at 50% 35%, #2a3340, #0b0e13 70%); }
.stage-dialogue { position: absolute; left: 16px; right: 16px; bottom: 16px; padding: 12px 14px; }
.stage-dialogue .speaker { display: inline-block; padding: 2px 10px; margin: -26px 0 8px; font-size: 13px; }
.stage-dialogue p { margin: 0; line-height: 1.6; }
.stage-choices { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
.stage-choices button { padding: 6px 10px; font-size: 13px; }
</style>
</head>
<body>
  <header class="app-header">
    <strong>${resolved.name}</strong>
    <span style="color: var(--vn-text-muted); font-size: var(--vn-font-size-sm)">${resolved.id} · skin=${resolved.skin} · mode=${resolved.mode}</span>
  </header>
  <div class="app-toolbar">
    <button class="ghost">新建</button>
    <button class="ghost">保存</button>
    <button class="ghost">运行</button>
    <input type="text" value="场景 01" />
    <select><option>默认场景</option></select>
    <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" checked /> 网格</label>
  </div>
  <div class="layout">
    <aside class="dock-pane">
      <div class="dock-tabbar"><div class="dock-tab active">层级</div><div class="dock-tab">项目</div></div>
      <div class="dock-body">
        <div class="row selected">开始</div>
        <div class="row">对话 · 星野</div>
        <div class="row">分支 · 好感度</div>
        <div class="row">选项 · 三选一</div>
        <div class="row">结束</div>
      </div>
    </aside>
    <main class="app-editor">
      <div class="stage-wrap">
        <div class="stage-box" data-vn-scope="stage">
          <div class="stage-dialogue vn-dialogue">
            <span class="speaker">星野</span>
            <p>这是一段舞台预览：对话框、名字框与选项都应该由<span style="color: var(--vn-stage-dialogue-accent)">舞台主题</span>决定，和左边的编辑器皮肤无关。</p>
            <div class="stage-choices">
              <button class="vn-choice">跟她一起走</button>
              <button class="vn-choice">原地等一会儿</button>
            </div>
          </div>
        </div>
      </div>
    </main>
    <aside class="dock-pane right">
      <div class="dock-tabbar"><div class="dock-tab active">检查器</div></div>
      <div class="dock-body">
        <div class="section-title">对话</div>
        <div class="row"><label>说话者</label><input type="text" value="星野" /></div>
        <div class="row"><label>表情</label><select><option>微笑</option></select></div>
        <div class="row"><label>语音</label><input type="text" value="vo_01.ogg" /></div>
        <div class="section-title">行为</div>
        <div class="row"><label>自动播放</label><input type="checkbox" /></div>
        <div class="row"><label>跳过已读</label><input type="checkbox" checked /></div>
      </div>
    </aside>
  </div>
</body>
</html>`
}

fs.mkdirSync(outDir, { recursive: true })
for (const packId of PACKS) {
  const file = path.join(outDir, `theme-preview-${packId}.html`)
  fs.writeFileSync(file, page(packId), 'utf8')
  console.log(`wrote ${path.relative(root, file)}`)
}
