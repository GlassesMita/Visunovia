#!/usr/bin/env node
// 把 .vue 组件 <style> 块里的硬编码颜色机械替换成主题 token。
//
// 为什么需要它：主题包只能接管「读 token」的样式。历史上组件里散落了大量
// 硬编码 hex，换皮肤时它们不会跟着变，于是出现「面板变 Unity 了，但某个
// 弹窗还是 VS Code 蓝」的割裂感。
//
// 安全边界：
//   1. 只改 <style> 块，绝不碰 <template>/<script>（图节点配色在 JS 里，
//      那是数据可视化语义，不属于皮肤）。
//   2. 只替换语义明确的颜色（状态色、灰阶描边、正文灰），拿不准的一律跳过。
//   3. 默认 dry-run，`--write` 才落盘；重复执行是幂等的（token 里不含 hex）。
//
// 用法：
//   node scripts/theme-tokenize.mjs                 # 预览
//   node scripts/theme-tokenize.mjs --write         # 落盘
//   node scripts/theme-tokenize.mjs --write a.vue   # 指定文件

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

/** hex → token。只收「语义唯一」的映射。 */
const COLOR_MAP = {
  // 状态色
  '#f44336': 'var(--vn-danger)',
  '#ef4444': 'var(--vn-danger)',
  '#dc2626': 'var(--vn-danger)',
  '#ef8f8f': 'var(--vn-danger)',
  '#ffb4b4': 'var(--vn-danger)',
  '#ff9b9b': 'var(--vn-danger)',
  '#ff8888': 'var(--vn-danger)',
  '#7f1d1d': 'var(--vn-danger-soft)',
  '#e0a800': 'var(--vn-warning)',
  '#ffc107': 'var(--vn-warning)',
  '#e5c07b': 'var(--vn-warning)',
  '#4caf50': 'var(--vn-success)',
  '#22c55e': 'var(--vn-success)',
  '#6fd394': 'var(--vn-success)',
  // 强调色
  '#42a5f5': 'var(--vn-accent)',
  '#60a5fa': 'var(--vn-accent)',
  '#2563eb': 'var(--vn-accent)',
  '#1a8ae8': 'var(--vn-accent)',
  // 灰阶：正文 / 次要文字 / 描边 / 表面
  '#cfcfcf': 'var(--vn-text)',
  '#e6e6e6': 'var(--vn-text)',
  '#999999': 'var(--vn-text-muted)',
  '#666666': 'var(--vn-text-muted)',
  '#6c7086': 'var(--vn-text-muted)',
  '#4a4a52': 'var(--vn-border-strong)',
  '#505050': 'var(--vn-border-strong)',
  '#606060': 'var(--vn-border-strong)',
  '#4a4a4a': 'var(--vn-border)',
  '#3d3d4d': 'var(--vn-surface-muted)',
  '#3f475a': 'var(--vn-surface-muted)',
  '#45475a': 'var(--vn-surface-muted)',
  '#475569': 'var(--vn-surface-muted)',
}

const STYLE_BLOCK = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi

function tokenizeStyles(source) {
  let replaced = 0
  const output = source.replace(STYLE_BLOCK, (whole, open, body, close) => {
    const nextBody = body.replace(/#[0-9a-fA-F]{6}\b/g, (match) => {
      const token = COLOR_MAP[match.toLowerCase()]
      if (!token) return match
      replaced += 1
      return token
    })
    return `${open}${nextBody}${close}`
  })
  return { output, replaced }
}

function collectVueFiles(root) {
  const result = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.vue')) result.push(full)
    }
  }
  walk(root)
  return result
}

const args = process.argv.slice(2)
const write = args.includes('--write')
const explicit = args.filter((arg) => !arg.startsWith('--'))
const roots = explicit.length ? explicit : [path.resolve(process.cwd(), 'Visunovia.Editor/src')]
const files = roots.flatMap((entry) => {
  const resolved = path.resolve(entry)
  return fs.statSync(resolved).isDirectory() ? collectVueFiles(resolved) : [resolved]
})

let total = 0
let touchedFiles = 0
for (const file of files) {
  const source = fs.readFileSync(file, 'utf8')
  const { output, replaced } = tokenizeStyles(source)
  if (!replaced) continue
  total += replaced
  touchedFiles += 1
  const relative = path.relative(process.cwd(), file)
  console.log(`${write ? 'write' : 'would replace'} ${replaced.toString().padStart(3)}  ${relative}`)
  if (write) fs.writeFileSync(file, output, 'utf8')
}

console.log(`\n${write ? '已替换' : '将替换'} ${total} 处颜色，涉及 ${touchedFiles} 个文件。`)
if (!write) console.log('加 --write 落盘。')
