const { createHash } = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { VnScriptError } = require('./host.cjs')

async function assertProjectPath(projectRoot, target) {
  const relative = path.relative(projectRoot, target)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new VnScriptError('VNSCRIPT_INVALID_PATH', '脚本文件不在当前工程内', 400)
  }
  let current = projectRoot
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
      digest.update(name).update('\0').update(fileDigest.digest())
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

module.exports = { assertProjectPath, digestBundle, stageBundle, removeSnapshot }
