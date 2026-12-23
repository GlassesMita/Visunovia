const { createHash } = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { VnScriptError } = require('./host.cjs')

async function assertProjectPath(projectRoot, target) {
  // CI 的 Windows 临时目录可能以 8.3 短名（RUNNER~1）返回，而 realpath 是长名；
  // 直接 path.relative 会把同一个目录判成「工程外」。两边都先 realpath 再比较，
  // 同时保留对链接的拒绝：链接到工程外时 realpath 会落到工程外。
  let root = projectRoot
  let resolved = target
  try { root = await fsp.realpath(projectRoot) } catch { /* 工程不存在时保留原值，由后续 lstat 报错 */ }
  try { resolved = await fsp.realpath(target) } catch { /* target 可能尚不存在（stage 前校验） */ }
  const relative = path.relative(root, resolved)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new VnScriptError('VNSCRIPT_INVALID_PATH', '脚本文件不在当前工程内', 400)
  }
  let current = root
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    try {
      const stat = await fsp.lstat(current)
      if (stat.isSymbolicLink()) {
        throw new VnScriptError('VNSCRIPT_INVALID_PATH', '脚本目录和文件必须位于工程内，且不能使用链接', 400)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      break
    }
  }
}

function addAssembly(digest, name, fileDigest) {
  return digest.update(name).update('\0').update(fileDigest)
}

// Restricted compilation emits exactly one assembly. Use the same digest as
// the approval snapshot, including the file name and excluding the PDB.
function singleAssemblyDigest(name, fileDigest) {
  return addAssembly(createHash('sha256'), name, fileDigest).digest('hex')
}

async function digestBundle(projectRoot, bundle, stage) {
  await assertProjectPath(projectRoot, bundle)
  const names = (await fsp.readdir(bundle)).filter((name) => name.toLowerCase().endsWith('.dll')).sort()
  if (names.length === 0) throw new VnScriptError('VNSCRIPT_BUNDLE_MISSING', '脚本程序集目录中没有 DLL', 409)

  // 文件名和内容都属于授权范围。运行时仅读取这次复制出的文件。
  const digest = createHash('sha256')
  for (const name of names) {
    const source = path.join(bundle, name)
    await assertProjectPath(projectRoot, source)
    const input = await fsp.open(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    try {
      if (!(await input.stat()).isFile()) throw new VnScriptError('VNSCRIPT_INVALID_PATH', '脚本程序集必须为普通文件', 400)
      const fileDigest = createHash('sha256')
      const output = stage ? await fsp.open(path.join(stage, name), 'wx', 0o400) : null
      try {
        for await (const data of input.createReadStream({ autoClose: false })) {
          fileDigest.update(data)
          if (output) {
            let offset = 0
            while (offset < data.length) {
              const { bytesWritten } = await output.write(data, offset, data.length - offset)
              offset += bytesWritten
            }
          }
        }
      } finally {
        await output?.close()
      }
      addAssembly(digest, name, fileDigest.digest())
    } finally {
      await input.close()
    }
  }
  return digest.digest('hex')
}

async function stageBundle(projectRoot, bundle) {
  const snapshot = await fsp.mkdtemp(path.join(os.tmpdir(), 'visunovia-vnscript-'))
  try {
    const digest = await digestBundle(projectRoot, bundle, snapshot)
    return { projectRoot, bundle, snapshot, digest }
  } catch (error) {
    await removeSnapshot(snapshot)
    throw error
  }
}

async function removeSnapshot(snapshot) {
  await fsp.rm(snapshot, { recursive: true, force: true, maxRetries: 2 }).catch(() => {})
}

module.exports = { assertProjectPath, digestBundle, singleAssemblyDigest, stageBundle, removeSnapshot }
