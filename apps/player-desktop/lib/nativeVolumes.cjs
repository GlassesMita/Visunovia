'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomBytes } = require('node:crypto')

function validateVolumes(volumeKiB, dataDir) {
  if (!Number.isSafeInteger(volumeKiB) || volumeKiB < 16384 || volumeKiB > 1048576)
    throw new Error('分卷容量须为 16384 到 1048576 KiB 的整数。')
  if (typeof dataDir !== 'string' || dataDir.length > 96 ||
      !/^[A-Z][A-Za-z0-9]*(?:\.[A-Z][A-Za-z0-9]*)+$/.test(dataDir) ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])\./i.test(dataDir) ||
      ['game.vnpkg', 'visunovia.native.exe', 'sdl3.dll', 'script.host'].includes(dataDir.toLowerCase()))
    throw new Error('分卷目录必须使用 PascalCase.Name 格式且不与发行文件重名，例如 Game.Data。')
}

const defaultVolumeKiB = 128 * 1024
const maxParts = 1025 // including the master
const partHeader = 24
const minGroup = 8 * 1024 * 1024

// Pick cuts near equally spaced positions, preferring genuine boundaries of
// compressed assets. The allowed window prevents a tiny final volume. When
// one asset spans a window, place the cut inside it (records support reads
// across volumes). Reserve enough slack for distinct lengths at exact multiples.
function planVolumes(total, limit, ends, reserved = []) {
  if (total <= limit) return [total]
  let count = Math.ceil(total / limit)
  if (count * limit - total < 4 * count * (count + reserved.length)) count++
  if (count > maxParts) throw new Error('素材分卷超过 1024 个，请增大分卷容量。')
  const mean = total / count
  const radius = Math.floor(Math.min(mean * 0.10, (limit - mean) * 0.48))
  const lengths = []
  const used = new Set(reserved)
  let start = 0, cursor = 0
  for (let i = 1; i < count; i++) {
    const center = Math.floor(i * mean)
    const low = center - radius, high = center + radius
    const available = end => !used.has(end - start) &&
      (i !== count - 1 || (end - start !== total - end && !used.has(total - end)))
    while (ends[cursor] < low) cursor++
    let cut
    for (; cursor < ends.length && ends[cursor] <= high; cursor++) {
      const end = ends[cursor]
      if (available(end) && (cut === undefined || Math.abs(end - center) < Math.abs(cut - center))) cut = end
    }
    if (cut === undefined) {
      const preferred = center + (i % 2 ? -1 : 1) * Math.floor(radius * i / count)
      cut = preferred
      while (!available(cut)) cut = cut === high ? low : cut + 1
    }
    lengths.push(cut - start)
    used.add(cut - start)
    start = cut
  }
  lengths.push(total - start)
  return lengths
}

// All groups share the signed VNPN index. Reserve theme lengths first because
// a one-volume theme has no movable cut. The master can break its own ties
// using authenticated index padding. Fall back to normal cuts at the part cap.
function planPayload(total, limit, ends, gameCount) {
  const boundary = ends[gameCount - 1] ?? 0
  if (boundary >= minGroup && total - boundary >= minGroup) {
    const theme = planVolumes(total - boundary, limit, ends.slice(gameCount).map(end => end - boundary))
    const game = planVolumes(boundary, limit, ends.slice(0, gameCount), theme)
    if (game.length + theme.length <= maxParts) return { game, theme }
  }
  return { game: planVolumes(total, limit, ends), theme: [] }
}

// The only staging stream is encrypted. Small games never pay the cost of a
// second write. For larger games, copy just the overflow with a bounded buffer.
async function splitPayload(target, master, prefix, total, ends, volumeKiB, dataDir, gameCount = ends.length) {
  validateVolumes(volumeKiB, dataDir)
  const { game, theme } = planPayload(total, volumeKiB * 1024, ends, gameCount)
  const [first, ...parts] = game.concat(theme)
  if (!parts.length) return undefined
  const root = path.join(path.dirname(target), dataDir)
  await fs.mkdir(root)
  const table = []
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  let position = prefix + first
  for (const length of parts) {
    const id = randomBytes(16)
    const header = Buffer.alloc(partHeader)
    header.write('VNPS')
    header.writeUInt32LE(2, 4)
    id.copy(header, 8)
    const index = table.length + 1
    const isTheme = index >= game.length
    const ordinal = isTheme ? index - game.length + 1 : index
    const name = (isTheme ? 'Theme.Part' : 'Assets.Part') + String(ordinal).padStart(4, '0') + '.vnpkg'
    const part = await fs.open(path.join(root, name), 'wx')
    try {
      await part.writeFile(header)
      let left = length
      while (left) {
        const { bytesRead } = await master.read(buffer, 0, Math.min(left, buffer.length), position)
        if (!bytesRead) throw new Error('分卷时密文提前结束。')
        await part.writeFile(buffer.subarray(0, bytesRead))
        position += bytesRead
        left -= bytesRead
      }
      table.push([id.toString('hex'), length])
    } finally { await part.close() }
  }
  await master.truncate(prefix + first)
  return { table, first, physicalSizes: new Set(parts.map(size => size + partHeader)) }
}

module.exports = { validateVolumes, defaultVolumeKiB, planVolumes, planPayload, splitPayload }
