import { parseVns } from './vnsLanguage.mjs'

/**
 * Align the indentation of VNS blocks without rewriting the visible contents of any line.
 * @param {string} source
 * @returns {string | null} Formatted source, or null if the structure is invalid.
 */
export function formatVns(source) {
  const { items, diagnostics } = parseVns(source)
  if (diagnostics.some((issue) => issue.severity === 'error')) return null

  const kindByLine = new Map(items.map((item) => [item.line, item.kind]))
  const blocks = []
  const parts = source.split(/(\r?\n)/)
  for (let index = 0; index < parts.length; index += 2) {
    const kind = kindByLine.get(index / 2 + 1)
    const top = blocks.at(-1)
    const branch = kind === 'else' || kind === 'elif'
    if (branch && top !== 'if') return null
    if (kind === 'endif' || kind === 'endchoice') {
      if (top !== (kind === 'endif' ? 'if' : 'choice')) return null
      blocks.pop()
    }

    const bom = index === 0 && parts[index].startsWith('\uFEFF') ? '\uFEFF' : ''
    const content = parts[index].slice(bom.length).trimStart()
    const depth = blocks.length - Number(branch)
    parts[index] = bom + (content ? '  '.repeat(depth) + content : '')

    if (kind === 'if' || kind === 'choice') blocks.push(kind)
  }

  return blocks.length ? null : parts.join('')
}
