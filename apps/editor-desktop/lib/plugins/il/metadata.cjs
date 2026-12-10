// .NET 程序集（PE + ECMA-335 CLI 元数据）纯 JS 解析器。
//
// 这是 Visunovia 插件安全链路的地基：项目零 .NET 依赖，IL 程序集永远不会
// 被交给真实 CLR 加载。扫描器（scanner.cjs）与受限解释器（interpreter.cjs）
// 都构建在本文件解析出的只读元数据之上。
//
// 解析范围（安全扫描所需的最小集合）：
//   - PE 头：节表、熵、入口、CLR 运行时头（CorFlags）
//   - 元数据根：#~ / #Strings / #US / #GUID / #Blob 五个流
//   - #~ 全部表（0x00–0x2C）的行布局与行数据
//   - 方法 IL 体：tiny/fat 头解包（不含异常处理表，有 EH 的方法标记 unsupported）
'use strict'

const METADATA_SIGNATURE = 0x424a5342 // 'BSJB'
const CLR_DATA_DIRECTORY_INDEX = 14
const COMIMAGE_FLAGS_ILONLY = 0x00000001
const COMIMAGE_FLAGS_NATIVE_ENTRYPOINT = 0x00000010

const STANDARD_SECTION_NAMES = new Set([
  '.text', '.data', '.rdata', '.bss', '.idata', '.edata', '.rsrc', '.reloc', '.tls', '.debug', '.pdata', '.xdata', '.idata', '.cpedata', '.gxdata', '.gfids', '.didat', '.arch', '.sdata', '.srdata', '.shared', '.corndata',
])

class AssemblyParseError extends Error {
  constructor(message, code = 'EASSEMBLY') {
    super(message)
    this.name = 'AssemblyParseError'
    this.code = code
  }
}

// ECMA-335 II.24.2.6 编码索引组：tag 位宽 + 成员表（按 tag 顺序）
const CODED_INDEX_GROUPS = {
  TypeDefOrRef: { bits: 2, tables: [0x02, 0x01, 0x1b] },
  HasConstant: { bits: 2, tables: [0x04, 0x08, 0x17] },
  HasCustomAttribute: {
    bits: 5,
    tables: [0x06, 0x04, 0x01, 0x02, 0x08, 0x09, 0x0a, 0x00, 0x0e, 0x17, 0x14, 0x11, 0x1a, 0x1b, 0x20, 0x23, 0x26, 0x27, 0x28, 0x2a, 0x2c, 0x2b],
  },
  HasFieldMarshal: { bits: 1, tables: [0x04, 0x08] },
  HasDeclSecurity: { bits: 2, tables: [0x02, 0x06, 0x20] },
  MemberRefParent: { bits: 3, tables: [0x02, 0x01, 0x1a, 0x06, 0x1b] },
  HasSemantics: { bits: 1, tables: [0x14, 0x17] },
  MethodDefOrRef: { bits: 1, tables: [0x06, 0x0a] },
  MemberForwarded: { bits: 1, tables: [0x04, 0x06] },
  Implementation: { bits: 2, tables: [0x26, 0x23, 0x27] },
  CustomAttributeType: { bits: 3, tables: [null, null, 0x06, 0x0a, null] },
  ResolutionScope: { bits: 2, tables: [0x00, 0x1a, 0x23, 0x01] },
  TypeOrMethodDef: { bits: 1, tables: [0x02, 0x06] },
}

// 表行布局。'u1'/'u2'/'u4' 定宽；'str'/'guid'/'blob' 堆索引；
// { coded: name } 编码索引；{ table: n } 简单表索引。
const TABLE_SCHEMAS = {
  0x00: { name: 'Module', columns: ['u2', 'str', 'guid', 'guid', 'guid'] },
  0x01: { name: 'TypeRef', columns: [{ coded: 'ResolutionScope' }, 'str', 'str'] },
  0x02: { name: 'TypeDef', columns: ['u4', 'str', 'str', { coded: 'TypeDefOrRef' }, { table: 0x04 }, { table: 0x06 }] },
  0x03: { name: 'FieldPtr', columns: [{ table: 0x04 }] },
  0x04: { name: 'Field', columns: ['u2', 'str', 'blob'] },
  0x05: { name: 'MethodPtr', columns: [{ table: 0x06 }] },
  0x06: { name: 'MethodDef', columns: ['u4', 'u2', 'u2', 'str', 'blob', { table: 0x08 }] },
  0x07: { name: 'ParamPtr', columns: [{ table: 0x08 }] },
  0x08: { name: 'Param', columns: ['u2', 'u2', 'str'] },
  0x09: { name: 'InterfaceImpl', columns: [{ table: 0x02 }, { coded: 'TypeDefOrRef' }] },
  0x0a: { name: 'MemberRef', columns: [{ coded: 'MemberRefParent' }, 'str', 'blob'] },
  0x0b: { name: 'Constant', columns: ['u1', 'pad1', { coded: 'HasConstant' }, 'blob'] },
  0x0c: { name: 'CustomAttribute', columns: [{ coded: 'HasCustomAttribute' }, { coded: 'CustomAttributeType' }, 'blob'] },
  0x0d: { name: 'FieldMarshal', columns: [{ coded: 'HasFieldMarshal' }, 'blob'] },
  0x0e: { name: 'DeclSecurity', columns: ['u2', { coded: 'HasDeclSecurity' }, 'blob'] },
  0x0f: { name: 'ClassLayout', columns: ['u2', 'u4', { table: 0x02 }] },
  0x10: { name: 'FieldLayout', columns: ['u4', { table: 0x04 }] },
  0x11: { name: 'StandAloneSig', columns: ['blob'] },
  0x12: { name: 'EventMap', columns: [{ table: 0x02 }, { table: 0x14 }] },
  0x13: { name: 'EventPtr', columns: [{ table: 0x14 }] },
  0x14: { name: 'Event', columns: ['u2', 'str', { coded: 'TypeDefOrRef' }] },
  0x15: { name: 'PropertyMap', columns: [{ table: 0x02 }, { table: 0x17 }] },
  0x16: { name: 'PropertyPtr', columns: [{ table: 0x17 }] },
  0x17: { name: 'Property', columns: ['u2', 'str', 'blob'] },
  0x18: { name: 'MethodSemantics', columns: ['u2', { table: 0x06 }, { coded: 'HasSemantics' }] },
  0x19: { name: 'MethodImpl', columns: [{ table: 0x02 }, { coded: 'MethodDefOrRef' }, { coded: 'MethodDefOrRef' }] },
  0x1a: { name: 'ModuleRef', columns: ['str'] },
  0x1b: { name: 'TypeSpec', columns: ['blob'] },
  0x1c: { name: 'ImplMap', columns: ['u2', { coded: 'MemberForwarded' }, 'str', { table: 0x1a }] },
  0x1d: { name: 'FieldRVA', columns: ['u4', { table: 0x04 }] },
  0x1e: { name: 'EncLog', columns: ['u4', 'u4'] },
  0x1f: { name: 'EncMap', columns: ['u4'] },
  0x20: { name: 'Assembly', columns: ['u4', 'u2', 'u2', 'u2', 'u2', 'u4', 'blob', 'str', 'str'] },
  0x21: { name: 'AssemblyProcessor', columns: ['u4'] },
  0x22: { name: 'AssemblyOS', columns: ['u4', 'u4', 'u4'] },
  0x23: { name: 'AssemblyRef', columns: ['u2', 'u2', 'u2', 'u2', 'u4', 'blob', 'str', 'str', 'blob'] },
  0x24: { name: 'AssemblyRefProcessor', columns: ['u4', { table: 0x23 }] },
  0x25: { name: 'AssemblyRefOS', columns: ['u4', 'u4', 'u4', { table: 0x23 }] },
  0x26: { name: 'File', columns: ['u4', 'str', 'blob'] },
  0x27: { name: 'ExportedType', columns: ['u4', 'u4', 'str', 'str', { coded: 'Implementation' }] },
  0x28: { name: 'ManifestResource', columns: ['u4', 'u4', 'str', { coded: 'Implementation' }] },
  0x29: { name: 'NestedClass', columns: [{ table: 0x02 }, { table: 0x02 }] },
  0x2a: { name: 'GenericParam', columns: ['u2', 'u2', { coded: 'TypeOrMethodDef' }, 'str'] },
  0x2b: { name: 'MethodSpec', columns: [{ coded: 'MethodDefOrRef' }, 'blob'] },
  0x2c: { name: 'GenericParamConstraint', columns: [{ table: 0x2a }, { coded: 'TypeDefOrRef' }] },
}

function shannonEntropy(bytes, limit = 1024 * 1024) {
  if (!bytes || bytes.length === 0) return 0
  const sampleLength = Math.min(bytes.length, limit)
  const counts = new Float64Array(256)
  for (let i = 0; i < sampleLength; i++) counts[bytes[i]]++
  let entropy = 0
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue
    const p = counts[i] / sampleLength
    entropy -= p * Math.log2(p)
  }
  return entropy
}

function readCompressedUint(buffer, offset) {
  const first = buffer[offset]
  if (first === undefined) throw new AssemblyParseError('压缩整数读取越界', 'ETRUNCATED')
  if ((first & 0x80) === 0) return { value: first, size: 1 }
  if ((first & 0xc0) === 0x80) {
    if (offset + 1 >= buffer.length) throw new AssemblyParseError('压缩整数读取越界', 'ETRUNCATED')
    return { value: ((first & 0x3f) << 8) | buffer[offset + 1], size: 2 }
  }
  if ((first & 0xe0) === 0xc0) {
    if (offset + 3 >= buffer.length) throw new AssemblyParseError('压缩整数读取越界', 'ETRUNCATED')
    return {
      value: ((first & 0x1f) << 24) | (buffer[offset + 1] << 16) | (buffer[offset + 2] << 8) | buffer[offset + 3],
      size: 4,
    }
  }
  throw new AssemblyParseError('压缩整数前缀非法', 'EBADMETA')
}

class CliAssembly {
  constructor(buffer) {
    this.buffer = buffer
    this.pe = null
    this.tables = new Map() // tableId -> rows[]
    this.rowCounts = new Map()
    this.stringHeap = Buffer.alloc(0)
    this.userStringHeap = Buffer.alloc(0)
    this.blobHeap = Buffer.alloc(0)
    this.guidHeap = Buffer.alloc(0)
    this._parse()
  }

  // ---------- PE 层 ----------

  _rvaToOffset(rva) {
    for (const section of this.pe.sections) {
      const virtualSpan = Math.max(section.virtualSize, section.sizeOfRawData)
      if (rva >= section.virtualAddress && rva < section.virtualAddress + virtualSpan) {
        const delta = rva - section.virtualAddress
        const fileOffset = section.pointerToRawData + delta
        if (delta < section.sizeOfRawData && fileOffset < this.buffer.length) return fileOffset
        return -1
      }
    }
    return -1
  }

  _parsePe() {
    const buffer = this.buffer
    if (buffer.length < 64 || buffer[0] !== 0x4d || buffer[1] !== 0x5a) {
      throw new AssemblyParseError('缺少 MZ 头，不是 PE 文件', 'ENOTPE')
    }
    const peOffset = buffer.readUInt32LE(0x3c)
    if (peOffset <= 0 || peOffset + 24 > buffer.length) throw new AssemblyParseError('PE 头偏移越界', 'EBADPE')
    if (buffer.readUInt32LE(peOffset) !== 0x00004550) throw new AssemblyParseError('PE 签名不匹配', 'ENOTPE')

    const machine = buffer.readUInt16LE(peOffset + 4)
    const numberOfSections = buffer.readUInt16LE(peOffset + 6)
    const sizeOfOptionalHeader = buffer.readUInt16LE(peOffset + 20)
    const characteristics = buffer.readUInt16LE(peOffset + 22)

    const optionalOffset = peOffset + 24
    if (optionalOffset + 2 > buffer.length) throw new AssemblyParseError('Optional Header 越界', 'EBADPE')
    const optionalMagic = buffer.readUInt16LE(optionalOffset)
    const isPe32Plus = optionalMagic === 0x20b
    if (!isPe32Plus && optionalMagic !== 0x10b) throw new AssemblyParseError(`未知的 Optional Header 魔数: 0x${optionalMagic.toString(16)}`, 'EBADPE')

    const dataDirectoryOffset = optionalOffset + (isPe32Plus ? 112 : 96)
    const clrHeaderRva = buffer.readUInt32LE(dataDirectoryOffset + CLR_DATA_DIRECTORY_INDEX * 8)
    const clrHeaderSize = buffer.readUInt32LE(dataDirectoryOffset + CLR_DATA_DIRECTORY_INDEX * 8 + 4)
    if (clrHeaderRva === 0 || clrHeaderSize < 72) {
      throw new AssemblyParseError('不是托管程序集（缺少 CLR 运行时头）', 'ENOTMANAGED')
    }

    const sectionsOffset = optionalOffset + sizeOfOptionalHeader
    const sections = []
    for (let i = 0; i < numberOfSections; i++) {
      const base = sectionsOffset + i * 40
      if (base + 40 > buffer.length) throw new AssemblyParseError('节表越界', 'EBADPE')
      const nameBuffer = buffer.subarray(base, base + 8)
      const nameEnd = nameBuffer.indexOf(0)
      const name = nameBuffer.subarray(0, nameEnd === -1 ? 8 : nameEnd).toString('ascii')
      const virtualSize = buffer.readUInt32LE(base + 8)
      const virtualAddress = buffer.readUInt32LE(base + 12)
      const sizeOfRawData = buffer.readUInt32LE(base + 16)
      const pointerToRawData = buffer.readUInt32LE(base + 20)
      const raw = pointerToRawData < buffer.length ? buffer.subarray(pointerToRawData, Math.min(pointerToRawData + sizeOfRawData, buffer.length)) : Buffer.alloc(0)
      sections.push({
        name,
        virtualSize,
        virtualAddress,
        sizeOfRawData,
        pointerToRawData,
        entropy: shannonEntropy(raw),
        nonStandardName: !STANDARD_SECTION_NAMES.has(name),
      })
    }

    this.pe = {
      machine,
      characteristics,
      isPe32Plus,
      sections,
      corFlags: 0,
      entryPointToken: 0,
      runtimeVersion: '',
      ilOnly: false,
      nativeEntryPoint: false,
      metadataRva: 0,
      metadataSize: 0,
      fileSize: buffer.length,
    }

    const clrHeaderOffset = this._rvaToOffset(clrHeaderRva)
    if (clrHeaderOffset < 0) throw new AssemblyParseError('CLR 头 RVA 无法映射到文件', 'EBADPE')
    const majorRuntimeVersion = buffer.readUInt16LE(clrHeaderOffset + 4)
    const minorRuntimeVersion = buffer.readUInt16LE(clrHeaderOffset + 6)
    const metadataRva = buffer.readUInt32LE(clrHeaderOffset + 8)
    const metadataSize = buffer.readUInt32LE(clrHeaderOffset + 12)
    const corFlags = buffer.readUInt32LE(clrHeaderOffset + 16)
    const entryPointToken = buffer.readUInt32LE(clrHeaderOffset + 20)

    Object.assign(this.pe, {
      corFlags,
      entryPointToken,
      runtimeVersion: `v${majorRuntimeVersion}.${minorRuntimeVersion}`,
      ilOnly: (corFlags & COMIMAGE_FLAGS_ILONLY) !== 0,
      nativeEntryPoint: (corFlags & COMIMAGE_FLAGS_NATIVE_ENTRYPOINT) !== 0,
      metadataRva,
      metadataSize,
    })
  }

  // ---------- 元数据根与流 ----------

  _parseMetadataRoot(metadataOffset) {
    const buffer = this.buffer
    if (buffer.readUInt32LE(metadataOffset) !== METADATA_SIGNATURE) {
      throw new AssemblyParseError('元数据签名（BSJB）不匹配', 'EBADMETA')
    }
    const versionLength = buffer.readUInt32LE(metadataOffset + 12)
    const versionStart = metadataOffset + 16
    const versionString = buffer.subarray(versionStart, versionStart + versionLength).toString('ascii').replace(/\0+$/, '')
    const streamCountOffset = versionStart + versionLength + 2 // 跳过 Flags(u16)
    const streamCount = buffer.readUInt16LE(streamCountOffset)

    const streams = new Map()
    let cursor = streamCountOffset + 2
    for (let i = 0; i < streamCount; i++) {
      const streamOffset = buffer.readUInt32LE(cursor)
      const streamSize = buffer.readUInt32LE(cursor + 4)
      cursor += 8
      const nameStart = cursor
      let nameEnd = nameStart
      while (nameEnd < buffer.length && buffer[nameEnd] !== 0) nameEnd++
      const name = buffer.subarray(nameStart, nameEnd).toString('ascii')
      cursor = nameEnd + 1
      cursor = (cursor + 3) & ~3
      streams.set(name, { offset: metadataOffset + streamOffset, size: streamSize })
    }
    this.metadataRoot = { version: versionString, streams }
  }

  _parseHeaps() {
    const streams = this.metadataRoot.streams
    const readStream = (name) => {
      const stream = streams.get(name)
      if (!stream) return Buffer.alloc(0)
      return this.buffer.subarray(stream.offset, stream.offset + stream.size)
    }
    this.stringHeap = readStream('#Strings')
    this.userStringHeap = readStream('#US')
    this.guidHeap = readStream('#GUID')
    this.blobHeap = readStream('#Blob')
    this.tablesStream = streams.get('#~') || streams.get('#-') || null
    if (!this.tablesStream) throw new AssemblyParseError('缺少 #~ 元数据表流', 'EBADMETA')
  }

  getString(index) {
    if (!index) return ''
    const heap = this.stringHeap
    let end = heap.indexOf(0, index)
    if (end === -1) end = heap.length
    return heap.subarray(index, end).toString('utf8')
  }

  getBlob(index) {
    if (!index) return Buffer.alloc(0)
    const { value: length, size } = readCompressedUint(this.blobHeap, index)
    return this.blobHeap.subarray(index + size, index + size + length)
  }

  getUserString(index) {
    if (!index) return ''
    const { value: byteLength, size } = readCompressedUint(this.userStringHeap, index)
    if (byteLength < 1) return ''
    const start = index + size
    // 尾字节为 flag（bit0=含非常量字符），字符数据是 UTF-16LE
    const charBytes = byteLength - 1
    if (charBytes <= 0) return ''
    return this.userStringHeap.subarray(start, start + charBytes).toString('utf16le')
  }

  getGuid(index) {
    if (!index || index * 16 > this.guidHeap.length) return ''
    return this.guidHeap.subarray((index - 1) * 16, index * 16).toString('hex')
  }

  // ---------- #~ 表流 ----------

  _columnSize(column, presentRowCounts) {
    if (column === 'u1' || column === 'pad1') return 1
    if (column === 'u2') return 2
    if (column === 'u4') return 4
    if (column === 'str') return this._stringIndexSize
    if (column === 'guid') return this._guidIndexSize
    if (column === 'blob') return this._blobIndexSize
    if (typeof column === 'object' && column.coded) {
      const group = CODED_INDEX_GROUPS[column.coded]
      const maxRows = Math.max(0, ...group.tables.map((table) => (table == null ? 0 : this.rowCounts.get(table) || 0)))
      return maxRows > (1 << (16 - group.bits)) - 1 ? 4 : 2
    }
    if (typeof column === 'object' && column.table != null) {
      return (this.rowCounts.get(column.table) || 0) > 0xffff ? 4 : 2
    }
    throw new AssemblyParseError(`未知的列定义: ${JSON.stringify(column)}`, 'EBADMETA')
    void presentRowCounts
  }

  _parseTablesStream() {
    const buffer = this.buffer
    const base = this.tablesStream.offset
    if (base + 24 > buffer.length) throw new AssemblyParseError('#~ 流越界', 'EBADMETA')
    const heapSizes = buffer[base + 6]
    const validMask = buffer.readBigUInt64LE(base + 8)
    this._stringIndexSize = (heapSizes & 0x01) ? 4 : 2
    this._guidIndexSize = (heapSizes & 0x02) ? 4 : 2
    this._blobIndexSize = (heapSizes & 0x04) ? 4 : 2

    let cursor = base + 24
    for (let tableId = 0; tableId <= 0x2c; tableId++) {
      if ((validMask >> BigInt(tableId)) & 1n) {
        if (cursor + 4 > buffer.length) throw new AssemblyParseError('#~ 行数表越界', 'EBADMETA')
        const rowCount = buffer.readUInt32LE(cursor)
        cursor += 4
        this.rowCounts.set(tableId, rowCount)
      }
    }

    // PLG-A：行数是攻击者可控字段，必须先验证「行数×行宽」落在文件大小内，
    // 否则一个 1.4KB 的 DLL 声明百万行就能在解析前 OOM 掉主进程。
    const MAX_TOTAL_ROWS = 33_554_432
    let totalRows = 0
    const tablePlans = []
    for (const [tableId, rowCount] of [...this.rowCounts.entries()].sort((a, b) => a[0] - b[0])) {
      const schema = TABLE_SCHEMAS[tableId]
      if (!schema) throw new AssemblyParseError(`不认识的元数据表: 0x${tableId.toString(16)}`, 'EBADMETA')
      const columnSizes = schema.columns.map((column) => this._columnSize(column))
      const rowSize = columnSizes.reduce((sum, size) => sum + size, 0)
      totalRows += rowCount
      if (totalRows > MAX_TOTAL_ROWS) {
        throw new AssemblyParseError(`元数据总行数超过上限 ${MAX_TOTAL_ROWS}`, 'EBADMETA')
      }
      if (rowCount > 0 && rowCount * rowSize > buffer.length - cursor) {
        throw new AssemblyParseError(`表 0x${tableId.toString(16)} 声明 ${rowCount} 行 × 行宽 ${rowSize} 字节，超过文件实际大小（行数炸弹）`, 'EBADMETA')
      }
      tablePlans.push({ tableId, rowCount, schema, columnSizes, rowSize })
    }

    for (const { tableId, rowCount, schema, columnSizes } of tablePlans) {
      const rows = []
      for (let row = 0; row < rowCount; row++) {
        const rowStart = cursor
        const values = []
        for (let i = 0; i < schema.columns.length; i++) {
          const column = schema.columns[i]
          if (column === 'pad1') {
            cursor += 1
            values.push(null)
            continue
          }
          if (column === 'u1') {
            if (cursor + 1 > buffer.length) throw new AssemblyParseError('元数据流越界（u1）', 'EBADMETA')
            values.push(buffer[cursor])
            cursor += 1
            continue
          }
          if (column === 'u2') {
            if (cursor + 2 > buffer.length) throw new AssemblyParseError('元数据流越界（u2）', 'EBADMETA')
            values.push(buffer.readUInt16LE(cursor))
            cursor += 2
            continue
          }
          if (column === 'u4') {
            if (cursor + 4 > buffer.length) throw new AssemblyParseError('元数据流越界（u4）', 'EBADMETA')
            values.push(buffer.readUInt32LE(cursor))
            cursor += 4
            continue
          }
          if (column === 'str') {
            if (cursor + this._stringIndexSize > buffer.length) throw new AssemblyParseError('元数据流越界（str 列）', 'EBADMETA')
            values.push(buffer.readUIntLE(cursor, this._stringIndexSize))
            cursor += this._stringIndexSize
            continue
          }
          if (column === 'guid') {
            if (cursor + this._guidIndexSize > buffer.length) throw new AssemblyParseError('元数据流越界（guid 列）', 'EBADMETA')
            values.push(buffer.readUIntLE(cursor, this._guidIndexSize))
            cursor += this._guidIndexSize
            continue
          }
          if (column === 'blob') {
            if (cursor + this._blobIndexSize > buffer.length) throw new AssemblyParseError('元数据流越界（blob 列）', 'EBADMETA')
            values.push(buffer.readUIntLE(cursor, this._blobIndexSize))
            cursor += this._blobIndexSize
            continue
          }
          if (typeof column === 'object' && column.coded) {
            const group = CODED_INDEX_GROUPS[column.coded]
            const size = columnSizes[i]
            if (cursor + size > buffer.length) throw new AssemblyParseError('元数据流越界（coded 索引）', 'EBADMETA')
            const raw = buffer.readUIntLE(cursor, size)
            cursor += size
            const tag = raw & ((1 << group.bits) - 1)
            const table = group.tables[tag] ?? null
            const index = raw >> group.bits
            values.push({ table, index })
            continue
          }
          if (typeof column === 'object' && column.table != null) {
            const size = columnSizes[i]
            if (cursor + size > buffer.length) throw new AssemblyParseError('元数据流越界（表索引）', 'EBADMETA')
            values.push({ table: column.table, index: buffer.readUIntLE(cursor, size) })
            cursor += size
            continue
          }
        }
        rows.push({ offset: rowStart, values })
      }
      this.tables.set(tableId, rows)
    }
  }

  // ---------- 便捷视图 ----------

  tableRows(tableId) {
    return this.tables.get(tableId) || []
  }

  _resolveTypeDefOrRef(entry) {
    if (!entry || entry.index === 0) return null
    if (entry.table === 0x02) {
      const row = this.typeDefRows[entry.index - 1]
      if (!row) return null
      return { kind: 'def', namespace: row.namespace, name: row.name }
    }
    if (entry.table === 0x01) {
      const row = this.typeRefRows[entry.index - 1]
      if (!row) return null
      return { kind: 'ref', namespace: row.namespace, name: row.name }
    }
    if (entry.table === 0x1b) return { kind: 'spec' }
    return null
  }

  methodCodeType(methodRow) {
    const codeType = methodRow.implFlags & 0x03
    if (codeType === 0) return 'il'
    if (codeType === 1) return 'native'
    if (codeType === 2) return 'optil'
    return 'runtime'
  }

  // 解包方法 IL 体。返回 { code: Buffer, maxStack, localToken, hasMoreSects, tiny }
  readMethodBody(rva) {
    if (!rva) return null
    const offset = this._rvaToOffset(rva)
    if (offset < 0) return null
    const first = this.buffer[offset]
    if ((first & 0x03) === 0x02) {
      const codeSize = first >> 2
      return {
        code: this.buffer.subarray(offset + 1, offset + 1 + codeSize),
        maxStack: 8,
        localToken: 0,
        hasMoreSects: false,
        tiny: true,
        headerSize: 1,
      }
    }
    if ((first & 0x03) === 0x03) {
      // Fat 头：低 2 位 = 格式(0x3)，尺寸(DWORD)在第二字节高 4 位
      const headerSizeDwords = this.buffer[offset + 1] >> 4
      const headerSize = headerSizeDwords * 4
      if (headerSize < 12) throw new AssemblyParseError('方法 fat 头非法', 'EBADIL')
      const flags = bufferReadUInt16(this.buffer, offset)
      const maxStack = bufferReadUInt16(this.buffer, offset + 2)
      const codeSize = this.buffer.readUInt32LE(offset + 4)
      const localToken = this.buffer.readUInt32LE(offset + 8)
      const codeStart = offset + headerSize
      if (codeStart + codeSize > this.buffer.length) throw new AssemblyParseError('方法体越界', 'EBADIL')
      return {
        code: this.buffer.subarray(codeStart, codeStart + codeSize),
        maxStack,
        localToken,
        hasMoreSects: (flags & 0x08) !== 0,
        tiny: false,
        headerSize,
      }
    }
    throw new AssemblyParseError('未知的方法体格式', 'EBADIL')
  }

  // 按成员引用解析调用目标：{ namespace, name, kind }
  resolveMemberRefParent(parentEntry) {
    if (!parentEntry) return null
    if (parentEntry.table === 0x02 || parentEntry.table === 0x01) return this._resolveTypeDefOrRef(parentEntry)
    return { kind: parentEntry.table === 0x1b ? 'spec' : parentEntry.table === 0x1a ? 'moduleref' : parentEntry.table === 0x06 ? 'methoddef' : 'unknown' }
  }

  _parse() {
    this._parsePe()
    const metadataOffset = this._rvaToOffset(this.pe.metadataRva)
    if (metadataOffset < 0) throw new AssemblyParseError('元数据 RVA 无法映射到文件', 'EBADPE')
    this._parseMetadataRoot(metadataOffset)
    this._parseHeaps()
    this._parseTablesStream()

    this.moduleRows = this.tableRows(0x00)
    this.typeRefRows = this.tableRows(0x01).map((row) => ({
      scope: row.values[0],
      namespace: this.getString(row.values[1]),
      name: this.getString(row.values[2]),
    }))
    this.typeDefRows = this.tableRows(0x02).map((row) => ({
      flags: row.values[0],
      namespace: this.getString(row.values[1]),
      name: this.getString(row.values[2]),
      extends: row.values[3],
      fieldStart: row.values[4].index,
      methodStart: row.values[5].index,
    }))
    this.fieldRows = this.tableRows(0x04).map((row) => ({
      flags: row.values[0],
      name: this.getString(row.values[1]),
      signature: row.values[2],
    }))
    this.methodDefRows = this.tableRows(0x06).map((row) => ({
      rva: row.values[0],
      implFlags: row.values[1],
      flags: row.values[2],
      name: this.getString(row.values[3]),
      signature: row.values[4],
      paramStart: row.values[5].index,
    }))
    for (let i = 0; i < this.typeDefRows.length; i++) {
      const next = this.typeDefRows[i + 1]
      this.typeDefRows[i].methodCount = Math.max(0, (next ? next.methodStart : this.methodDefRows.length + 1) - this.typeDefRows[i].methodStart)
      this.typeDefRows[i].fieldCount = Math.max(0, (next ? next.fieldStart : this.fieldRows.length + 1) - this.typeDefRows[i].fieldStart)
    }
    this.memberRefRows = this.tableRows(0x0a).map((row) => ({
      parent: row.values[0],
      name: this.getString(row.values[1]),
      signature: row.values[2],
    }))
    this.moduleRefRows = this.tableRows(0x1a).map((row) => this.getString(row.values[0]))
    this.implMapRows = this.tableRows(0x1c).map((row) => ({
      flags: row.values[0],
      memberForwarded: row.values[1],
      importName: this.getString(row.values[2]),
      importScope: row.values[3].index > 0 ? (this.moduleRefRows[row.values[3].index - 1] || '') : '',
    }))
    this.fieldRvaRows = this.tableRows(0x1d).map((row) => ({ rva: row.values[0], field: row.values[1].index }))
    const assemblyRow = this.tableRows(0x20)[0]
    this.assemblyRow = assemblyRow
      ? {
          majorVersion: assemblyRow.values[1],
          minorVersion: assemblyRow.values[2],
          buildNumber: assemblyRow.values[3],
          revisionNumber: assemblyRow.values[4],
          flags: assemblyRow.values[5],
          publicKey: this.getBlob(assemblyRow.values[6]),
          name: this.getString(assemblyRow.values[7]),
          culture: this.getString(assemblyRow.values[8]),
        }
      : null
    this.assemblyRefRows = this.tableRows(0x23).map((row) => ({
      majorVersion: row.values[0],
      minorVersion: row.values[1],
      buildNumber: row.values[2],
      revisionNumber: row.values[3],
      flags: row.values[4],
      name: this.getString(row.values[6]),
      culture: this.getString(row.values[7]),
    }))
    this.manifestResourceRows = this.tableRows(0x28).map((row) => ({
      offset: row.values[0],
      flags: row.values[1],
      name: this.getString(row.values[2]),
      implementation: row.values[3],
    }))
  }

  // 概览（扫描报告用）
  summary() {
    const typeCount = this.typeDefRows.length
    const methodCount = this.methodDefRows.length
    return {
      moduleName: this.moduleRows.length ? this.getString(this.moduleRows[0].values[1]) : '',
      assemblyName: this.assemblyRow ? this.assemblyRow.name : '',
      version: this.assemblyRow ? `${this.assemblyRow.majorVersion}.${this.assemblyRow.minorVersion}.${this.assemblyRow.buildNumber}.${this.assemblyRow.revisionNumber}` : '',
      runtimeVersion: this.pe.runtimeVersion,
      ilOnly: this.pe.ilOnly,
      typeCount,
      methodCount,
      assemblyRefs: this.assemblyRefRows.map((row) => row.name),
      fileSize: this.pe.fileSize,
    }
  }
}

function bufferReadUInt16(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8)
}

function parseAssembly(buffer) {
  return new CliAssembly(buffer)
}

module.exports = {
  parseAssembly,
  AssemblyParseError,
  shannonEntropy,
  readCompressedUint,
  COMIMAGE_FLAGS_ILONLY,
  COMIMAGE_FLAGS_NATIVE_ENTRYPOINT,
}
