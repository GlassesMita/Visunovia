import { EDITOR_TOKENS, STAGE_TOKENS, BUILTIN_PACK_MAP, resolveThemePack } from '../Visunovia.Core/src/index.mjs'

const dark = resolveThemePack(BUILTIN_PACK_MAP, 'visunovia-dark').editor
const unity = resolveThemePack(BUILTIN_PACK_MAP, 'unity-classic').editor
const stage = resolveThemePack(BUILTIN_PACK_MAP, 'vn-classic').stage

const lines = []
lines.push(`editor tokens: ${Object.keys(EDITOR_TOKENS).length} | stage tokens: ${Object.keys(STAGE_TOKENS).length}`)
lines.push('')
lines.push('| token | CSS 变量 | visunovia-dark | unity-classic |')
lines.push('| --- | --- | --- | --- |')
for (const key of Object.keys(EDITOR_TOKENS)) {
  lines.push(`| \`${key}\` | \`${EDITOR_TOKENS[key]}\` | \`${dark[key] || '-'}\` | \`${unity[key] || '-'}\` |`)
}
lines.push('')
lines.push('| token | CSS 变量 | vn-classic |')
lines.push('| --- | --- | --- |')
for (const key of Object.keys(STAGE_TOKENS)) {
  lines.push(`| \`${key}\` | \`${STAGE_TOKENS[key]}\` | \`${stage[key] || '-'}\` |`)
}
console.log(lines.join('\n'))
