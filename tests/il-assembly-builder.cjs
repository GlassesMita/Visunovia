// 微型 .NET 程序集构建器（仅用于测试）：纯 JS 合成最小但结构合法的
// PE32 + CLI 元数据程序集，供 IL 扫描器与受限解释器测试使用。
//
// 行宽与编码遵循 ECMA-335 Partition II；本构建器只覆盖测试所需子集：
// Module / TypeRef / TypeDef / MethodDef / MemberRef / ModuleRef /
// ImplMap / AssemblyRef / ManifestResource，全部使用 2 字节堆索引。
const crypto = require('node:crypto')

const TYPE_NAMES = {
  void: 0x01, bool: 0x02, char: 0x03, i1: 0x04, u1: 0x05, i2: 0x06, u2: 0x07,
  i4: 0x08, u4: 0x09, i8: 0x0a, u8: 0x0b, r4: 0x0c, r8: 0x0d, string: 0x0e, object: 0x1c,
}

function compressedUint(n) {
  if (n < 0x80) return [n]
  if (n < 0x4000) return [0x80 | (n >> 8), n & 0xff]
  return [0xc0 | ((n >> 24) & 0x1f), (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

function u16le(n) { return [n & 0xff, (n >> 8) & 0xff] }
function u32le(n) { return [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff] }

class Heap {
  constructor() {
    this.bytes = Buffer.from([0x00])
    this.map = new Map()
  }

  add(bytes) {
    const key = Buffer.from(bytes).toString('latin1')
    if (this.map.has(key)) return this.map.get(key)
    const index = this.bytes.length
    this.bytes = Buffer.concat([this.bytes, Buffer.from(bytes)])
    this.map.set(key, index)
    return index
  }
}

function stringsHeap() {
  const heap = new Heap()
  return {
    add: (value) => heap.add(Buffer.concat([Buffer.from(String(value), 'utf8'), Buffer.from([0x00])])),
    toBuffer: () => align4(heap.bytes),
  }
}

function blobHeap() {
  const heap = new Heap()
  return {
    add: (bytes) => heap.add([...compressedUint(bytes.length), ...bytes]),
    toBuffer: () => align4(heap.bytes),
  }
}

function align4(buffer) {
  if (buffer.length % 4 === 0) return buffer
  return Buffer.concat([buffer, Buffer.alloc(4 - (buffer.length % 4))])
}

// 方法签名 blob 字节：[调用约定, 参数个数(压缩), 返回类型, 参数类型...]
function methodSignatureBytes({ ret = 'i4', params = [], hasThis = false, generic = false }) {
  const bytes = [(hasThis ? 0x20 : 0x00) | (generic ? 0x10 : 0x00), ...compressedUint(params.length), TYPE_NAMES[ret]]
  for (const param of params) bytes.push(TYPE_NAMES[param])
  return bytes
}

function tinyBody(ilBytes) {
  if (ilBytes.length > 63) throw new Error('测试构建器仅支持 tiny 体（≤63 字节）')
  return Buffer.from([(ilBytes.length << 2) | 0x02, ...ilBytes])
}

function fatBody(ilBytes, { moreSects = false, maxStack = 8 } = {}) {
  const headerSize = 12
  const flags = 0x03 | (moreSects ? 0x08 : 0x00) | ((headerSize / 4) << 12)
  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(flags, 0)
  header.writeUInt16LE(maxStack, 2)
  header.writeUInt32LE(ilBytes.length, 4)
  header.writeUInt32LE(0, 8)
  return Buffer.concat([header, Buffer.from(ilBytes)])
}

// 生成最小 PE32 + CLI 程序集（结构合法，面向本项目的解析器与真实规范）。
function buildAssembly(options = {}) {
  const {
    typeNamespace = 'Sample',
    typeName = 'Plugin',
    methods = [], // { name, body: Buffer, sigBytes: [] }
    extraTypeRefs = [], // { namespace, name } —— TypeRef#1 固定 [mscorlib]System.Object
    memberRefs = [], // { typeRefIndex, name, sigBytes }
    implMaps = [], // { methodIndex(1-based), importName, dllName }
    resources = [], // { name }
    assemblyRefs = ['mscorlib'],
    padHighEntropy = false,
    corFlags = 0x00000001,
    entryToken = 0x06000001,
  } = options

  const strings = stringsHeap()
  const blobs = blobHeap()
  const guidBytes = crypto.randomBytes(16)

  // ---- 行定义 ----
  const assemblyRefNames = assemblyRefs
  const typeRefRows = [
    { scope: 6, ns: strings.add('System'), name: strings.add('Object') }, // scope=(assemblyRef#1<<2)|2
    ...extraTypeRefs.map((ref) => ({ scope: 6, ns: strings.add(ref.namespace), name: strings.add(ref.name) })),
  ]
  const methodRows = methods.map((method) => ({
    rva: 0,
    implFlags: 0,
    flags: 0x0086, // public hidebysig
    name: strings.add(method.name),
    sig: blobs.add(method.sigBytes),
  }))
  const memberRefRows = memberRefs.map((memberRef) => ({
    parent: (memberRef.typeRefIndex << 3) | 1, // MemberRefParent: TypeRef tag=1
    name: strings.add(memberRef.name),
    sig: blobs.add(memberRef.sigBytes),
  }))
  const moduleRefNames = []
  for (const implMap of implMaps) {
    if (!moduleRefNames.includes(implMap.dllName)) moduleRefNames.push(implMap.dllName)
  }
  const implMapRows = implMaps.map((implMap) => ({
    flags: 0,
    memberForwarded: (implMap.methodIndex << 1) | 1, // MemberForwarded: MethodDef tag=1
    importName: strings.add(implMap.importName),
    importScope: moduleRefNames.indexOf(implMap.dllName) + 1,
  }))
  const resourceRows = resources.map((resource) => ({
    offset: 0,
    flags: 0,
    name: strings.add(resource.name),
    implementation: 0,
  }))

  const presentTables = []
  if (1) presentTables.push({ id: 0x00, rows: [[...u16le(0), ...u16le(strings.add('test.dll')), ...u16le(1), ...u16le(0), ...u16le(0)]] })
  presentTables.push({ id: 0x01, rows: typeRefRows.map((row) => [...u16le(row.scope), ...u16le(row.ns), ...u16le(row.name)]) })
  presentTables.push({
    id: 0x02,
    rows: [[
      ...u32le(0x00000001), // public
      ...u16le(strings.add(typeNamespace)),
      ...u16le(strings.add(typeName)),
      ...u16le(5), // extends = (TypeRef#1 << 2) | 1 → System.Object
      ...u16le(1), // FieldList
      ...u16le(1), // MethodList
    ]],
  })
  presentTables.push({
    id: 0x06,
    rows: methodRows.map((row) => [
      ...u32le(row.rva), ...u16le(row.implFlags), ...u16le(row.flags), ...u16le(row.name), ...u16le(row.sig), ...u16le(1),
    ]),
  })
  if (memberRefRows.length > 0) {
    presentTables.push({ id: 0x0a, rows: memberRefRows.map((row) => [...u16le(row.parent), ...u16le(row.name), ...u16le(row.sig)]) })
  }
  if (moduleRefNames.length > 0) {
    presentTables.push({ id: 0x1a, rows: moduleRefNames.map((name) => [...u16le(strings.add(name))]) })
  }
  if (implMapRows.length > 0) {
    presentTables.push({
      id: 0x1c,
      rows: implMapRows.map((row) => [...u16le(row.flags), ...u16le(row.memberForwarded), ...u16le(row.importName), ...u16le(row.importScope)]),
    })
  }
  if (assemblyRefNames.length > 0) {
    presentTables.push({
      id: 0x23,
      rows: assemblyRefNames.map((name, index) => [
        ...u16le(0), ...u16le(0), ...u16le(0), ...u16le(0), // version
        ...u32le(0), // flags
        ...u16le(blobs.add(Buffer.from([0x00]))), // publicKeyOrToken（占位）
        ...u16le(strings.add(name)),
        ...u16le(strings.add('')), // culture → 指向空串（索引 0）
        ...u16le(blobs.add(Buffer.from([0x00]))), // hashValue（占位）
        ...(index === -1 ? [] : []),
      ]),
    })
  }
  if (resourceRows.length > 0) {
    presentTables.push({
      id: 0x28,
      rows: resourceRows.map((row) => [...u32le(row.offset), ...u32le(row.flags), ...u16le(row.name), ...u16le(row.implementation)]),
    })
  }
  presentTables.sort((left, right) => left.id - right.id)

  // ---- #~ 表流 ----
  const validMask = presentTables.reduce((acc, table) => acc | (1n << BigInt(table.id)), 0n)
  const tableStreamParts = [Buffer.from([...u32le(0), 2, 0, 0, 1])]
  const validBytes = Buffer.alloc(8)
  validBytes.writeBigUInt64LE(validMask)
  const sortedBytes = Buffer.alloc(8)
  tableStreamParts.push(validBytes, sortedBytes)
  for (const table of presentTables) tableStreamParts.push(Buffer.from(u32le(table.rows.length)))
  for (const table of presentTables) {
    for (const row of table.rows) tableStreamParts.push(Buffer.from(row))
  }
  const tableStream = align4(Buffer.concat(tableStreamParts))

  // ---- 元数据根 ----
  const version = Buffer.alloc(12)
  Buffer.from('v4.0.30319', 'ascii').copy(version)
  const headerSize = 16 + version.length + 4
  const streams = [
    { name: '#~', data: tableStream },
    { name: '#Strings', data: strings.toBuffer() },
    { name: '#US', data: align4(Buffer.from([0x00])) },
    { name: '#GUID', data: align4(guidBytes) },
    { name: '#Blob', data: blobs.toBuffer() },
  ]
  // 流头在根头部之后连续排列，流数据区跟随其后（ECMA-335 II.24.2.2）
  let headerCursor = headerSize
  for (const stream of streams) {
    stream.headerOffset = headerCursor
    const paddedNameLength = Math.ceil((stream.name.length + 1) / 4) * 4
    headerCursor += 8 + paddedNameLength
  }
  let dataCursor = Math.ceil(headerCursor / 4) * 4
  for (const stream of streams) {
    stream.dataOffset = dataCursor
    dataCursor = Math.ceil((dataCursor + stream.data.length) / 4) * 4
  }
  const metadataSize = dataCursor
  const metadata = Buffer.alloc(metadataSize)
  metadata.writeUInt32LE(0x424a5342, 0)
  metadata.writeUInt16LE(1, 4)
  metadata.writeUInt16LE(1, 6)
  metadata.writeUInt32LE(0, 8) // Reserved
  metadata.writeUInt32LE(version.length, 12)
  version.copy(metadata, 16)
  metadata.writeUInt16LE(0, 16 + version.length) // Flags
  metadata.writeUInt16LE(streams.length, 16 + version.length + 2)
  for (const stream of streams) {
    metadata.writeUInt32LE(stream.dataOffset, stream.headerOffset)
    metadata.writeUInt32LE(stream.data.length, stream.headerOffset + 4)
    const name = Buffer.from(stream.name, 'ascii')
    name.copy(metadata, stream.headerOffset + 8)
    stream.data.copy(metadata, stream.dataOffset)
  }

  // ---- .text 段：CLI 头(72) + 方法体 + 元数据 + 可选高熵填充 ----
  let textCursor = 72
  const bodyFileOffsets = []
  for (const method of methods) {
    textCursor = Math.ceil(textCursor / 4) * 4
    bodyFileOffsets.push(textCursor)
    textCursor += method.body.length
  }
  const metadataFileOffset = Math.ceil(textCursor / 4) * 4
  const padding = padHighEntropy ? crypto.randomBytes(96 * 1024) : Buffer.alloc(0)
  const textLength = metadataFileOffset + metadata.length + padding.length
  const text = Buffer.alloc(textLength)

  const filePointerBase = 0x400
  const sectionRva = 0x1000
  const rvaOf = (fileOffsetInSection) => sectionRva + fileOffsetInSection

  // CLI 运行时头
  text.writeUInt32LE(72, 0)
  text.writeUInt16LE(2, 4)
  text.writeUInt16LE(5, 6)
  text.writeUInt32LE(rvaOf(metadataFileOffset), 8)
  text.writeUInt32LE(metadata.length, 12)
  text.writeUInt32LE(corFlags, 16)
  text.writeUInt32LE(entryToken, 20)

  methods.forEach((method, index) => {
    method.body.copy(text, bodyFileOffsets[index])
  })
  metadata.copy(text, metadataFileOffset)
  padding.copy(text, metadataFileOffset + metadata.length)

  // 回填 MethodDef RVA：重放表流布局找到第 index 行的绝对偏移
  const ROW_SIZES = { 0x00: 10, 0x01: 6, 0x02: 14, 0x04: 6, 0x06: 14, 0x0a: 6, 0x1a: 2, 0x1c: 8, 0x23: 20, 0x28: 12 }
  const tildeDataOffset = streams[0].dataOffset
  const methodTable = presentTables.find((table) => table.id === 0x06)
  if (methodTable) {
    let offset = 24 + 4 * presentTables.length
    for (const table of presentTables) {
      if (table.id === 0x06) break
      offset += table.rows.length * ROW_SIZES[table.id]
    }
    const methodDefTableOffset = tildeDataOffset + offset
    bodyFileOffsets.forEach((bodyOffset, index) => {
      const rowOffset = metadataFileOffset + methodDefTableOffset + index * ROW_SIZES[0x06]
      text.writeUInt32LE(rvaOf(bodyOffset), rowOffset)
    })
  }

  // ---- PE 头 ----
  const dosHeader = Buffer.alloc(0x80)
  dosHeader.write('MZ', 0, 'ascii')
  dosHeader.writeUInt32LE(0x80, 0x3c)
  const peHeader = Buffer.alloc(4 + 20 + 0xe0 + 40)
  peHeader.write('PE\0\0', 0, 'ascii')
  peHeader.writeUInt16LE(0x014c, 4) // Machine: I386
  peHeader.writeUInt16LE(1, 6) // NumberOfSections
  peHeader.writeUInt16LE(0xe0, 20) // SizeOfOptionalHeader
  peHeader.writeUInt16LE(0x2102, 22) // Characteristics: DLL | 32BIT | EXECUTABLE_IMAGE
  const optional = 24
  peHeader.writeUInt16LE(0x10b, optional) // PE32
  peHeader.writeUInt32LE(0x400000, optional + 28) // ImageBase
  peHeader.writeUInt32LE(0x1000, optional + 32) // SectionAlignment
  peHeader.writeUInt32LE(0x200, optional + 36) // FileAlignment
  peHeader.writeUInt16LE(4, optional + 40) // MajorSubsystemVersion
  peHeader.writeUInt32LE(0x1000, optional + 56) // SizeOfImage（粗略即可，解析器不校验）
  peHeader.writeUInt32LE(0x400, optional + 60) // SizeOfHeaders
  peHeader.writeUInt16LE(3, optional + 68) // Subsystem: console
  peHeader.writeUInt32LE(16, optional + 92) // NumberOfRvaAndSizes
  peHeader.writeUInt32LE(rvaOf(0), optional + 96 + 14 * 8) // CLR 目录 RVA（CLI 头位于节首）
  peHeader.writeUInt32LE(72, optional + 96 + 14 * 8 + 4)
  const sectionTableOffset = 4 + 20 + 0xe0
  peHeader.write('.text\0\0\0', sectionTableOffset, 'ascii')
  peHeader.writeUInt32LE(textLength, sectionTableOffset + 8) // VirtualSize
  peHeader.writeUInt32LE(sectionRva, sectionTableOffset + 12)
  peHeader.writeUInt32LE(textLength, sectionTableOffset + 16) // SizeOfRawData
  peHeader.writeUInt32LE(filePointerBase, sectionTableOffset + 20) // PointerToRawData

  const headers = Buffer.concat([dosHeader, peHeader])
  const file = Buffer.alloc(filePointerBase + textLength)
  headers.copy(file, 0)
  text.copy(file, filePointerBase)
  return file
}

module.exports = {
  buildAssembly,
  tinyBody,
  fatBody,
  methodSignatureBytes,
  TYPE_NAMES,
}
