// 编辑器和独立播放器共用的 WASM 静态检查，不依赖插件运行时。
'use strict'

const MAX_WASM_BYTES = 8 * 1024 * 1024
const MAX_MEMORY_PAGES = 512 // 每页 64KiB，512 页 = 32MiB
const ALLOWED_IMPORTS = new Set(['log', 'now'])
const IMPORT_MODULE = 'visunovia'

// ---------- 二进制预扫描（主线程，装在扫描报告里） ----------

function readLeb(buffer, offset) {
  let result = 0
  let shift = 0
  let byte
  do {
    if (offset >= buffer.length) throw new Error('LEB128 读取越界')
    byte = buffer[offset++]
    result |= (byte & 0x7f) << shift
    shift += 7
  } while (byte & 0x80)
  return { value: result >>> 0, offset }
}

function scanWasmBytes(bytes) {
  const reasons = []
  const reject = (code, detail) => reasons.push({ code, severity: 'critical', detail })
  const add = (code, severity, detail) => reasons.push({ code, severity, detail })

  if (bytes.length > MAX_WASM_BYTES) {
    reject('WASM_SIZE', `WASM 模块 ${bytes.length} 字节超过上限 ${MAX_WASM_BYTES}`)
    return { reasons, imports: [], exports: [], memory: null }
  }
  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    reject('WASM_FORMAT', '缺少 \\0asm 魔数，不是 WebAssembly 模块')
    return { reasons, imports: [], exports: [], memory: null }
  }
  const version = bytes.readUInt32LE(4)
  if (version !== 1) {
    reject('WASM_FORMAT', `不支持的 wasm 二进制版本: ${version}`)
    return { reasons, imports: [], exports: [], memory: null }
  }

  const summary = { imports: [], exports: [], memory: null, hasStart: false, sections: [] }
  let offset = 8
  while (offset < bytes.length) {
    const sectionId = bytes[offset++]
    let size
    try {
      ({ value: size, offset } = readLeb(bytes, offset))
    } catch {
      reject('WASM_FORMAT', '节大小读取失败（截断的二进制）')
      break
    }
    if (offset + size > bytes.length) {
      reject('WASM_FORMAT', `节 #${sectionId} 越界`)
      break
    }
    const body = bytes.subarray(offset, offset + size)
    summary.sections.push({ id: sectionId, size })
    try {
      if (sectionId === 1) parseTypeSection(body, summary)
      else if (sectionId === 2) parseImportSection(body, summary, reject)
      else if (sectionId === 5) parseMemorySection(body, summary, reject)
      else if (sectionId === 7) parseExportSection(body, summary)
      else if (sectionId === 8) {
        summary.hasStart = true
        reject('WASM_START_SECTION', '包含 start 段（装载即自动执行，拒绝加载）')
      }
    } catch (error) {
      reject('WASM_FORMAT', `节 #${sectionId} 解析失败: ${error.message}`)
    }
    offset += size
  }

  if (!summary.hasStart && !summary.exports.some((name) => name === 'main')) {
    reject('WASM_NO_ENTRY', '缺少导出函数 main(i32,i32)->i32')
  }
  return {
    reasons,
    imports: summary.imports,
    exports: summary.exports,
    memory: summary.memory,
  }
}

function parseTypeSection(body, summary) {
  let offset = 0
  const { value: count, offset: afterCount } = readLeb(body, 0)
  offset = afterCount
  for (let i = 0; i < count && offset < body.length; i++) {
    const form = body[offset++]
    if (form !== 0x60) throw new Error('func 类型头非法')
    let params
    ;({ value: params, offset } = readLeb(body, offset))
    offset += params
    let results
    ;({ value: results, offset } = readLeb(body, offset))
    offset += results
    summary[`type_${i}`] = { params, results }
  }
}

function parseImportSection(body, summary, reject) {
  let offset = 0
  const { value: count, offset: afterCount } = readLeb(body, 0)
  offset = afterCount
  for (let i = 0; i < count && offset < body.length; i++) {
    let moduleLength
    ;({ value: moduleLength, offset } = readLeb(body, offset))
    const moduleName = body.subarray(offset, offset + moduleLength).toString('utf8')
    offset += moduleLength
    let fieldLength
    ;({ value: fieldLength, offset } = readLeb(body, offset))
    const fieldName = body.subarray(offset, offset + fieldLength).toString('utf8')
    offset += fieldLength
    const kind = body[offset++]
    summary.imports.push(`${moduleName}.${fieldName}`)
    if (moduleName !== IMPORT_MODULE || !ALLOWED_IMPORTS.has(fieldName)) {
      reject('WASM_IMPORT', `不允许的导入 ${moduleName}.${fieldName}（只允许 ${IMPORT_MODULE}.{${[...ALLOWED_IMPORTS].join(', ')}}）`)
    }
    if (kind === 0x00) {
      ;({ offset } = readLeb(body, offset)) // type index
    } else if (kind === 0x02) {
      offset += 1 // flags
      const flags = body[offset - 1]
      ;({ offset } = readLeb(body, offset))
      if (flags & 0x01) ({ offset } = readLeb(body, offset))
    } else if (kind === 0x01) {
      offset += 2 // table elemtype + limits flags（简化：按 limits 解析）
      const flags = body[offset - 1]
      ;({ offset } = readLeb(body, offset))
      if (flags & 0x01) ({ offset } = readLeb(body, offset))
    } else if (kind === 0x03) {
      offset += 2
    } else {
      throw new Error(`未知导入种类 0x${kind.toString(16)}`)
    }
  }
}

function parseMemorySection(body, summary, reject) {
  let offset = 0
  const { value: count, offset: afterCount } = readLeb(body, 0)
  offset = afterCount
  if (count > 1) {
    reject('WASM_MEMORY', `声明了 ${count} 个线性内存（最多允许 1 个）`)
  }
  for (let i = 0; i < count && offset < body.length; i++) {
    const flags = body[offset++]
    let minPages
    ;({ value: minPages, offset } = readLeb(body, offset))
    let maxPages = null
    if (flags & 0x01) {
      ;({ value: maxPages, offset } = readLeb(body, offset))
    }
    summary.memory = { minPages, maxPages, hasMax: (flags & 0x01) !== 0 }
    if (minPages > MAX_MEMORY_PAGES || (maxPages != null && maxPages > MAX_MEMORY_PAGES)) {
      reject('WASM_MEMORY', `线性内存上限 ${maxPages ?? minPages} 页超过 ${MAX_MEMORY_PAGES} 页（32MiB，内存炸弹防护）`)
    } else if (!(flags & 0x01)) {
      reject('WASM_MEMORY', '线性内存未声明 max 上限（必须显式声明且 ≤ 32MiB）')
    }
  }
}

function parseExportSection(body, summary) {
  let offset = 0
  const { value: count, offset: afterCount } = readLeb(body, 0)
  offset = afterCount
  for (let i = 0; i < count && offset < body.length; i++) {
    let nameLength
    ;({ value: nameLength, offset } = readLeb(body, offset))
    const name = body.subarray(offset, offset + nameLength).toString('utf8')
    offset += nameLength
    offset += 1 // kind
    ;({ offset } = readLeb(body, offset)) // index
    summary.exports.push(name)
  }
}

module.exports = {
  scanWasmBytes,
  MAX_WASM_BYTES,
  MAX_MEMORY_PAGES,
  ALLOWED_IMPORTS,
  IMPORT_MODULE,
}
