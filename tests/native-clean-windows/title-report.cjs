'use strict'

// node tests/native-clean-windows/title-report.cjs <results> [<folder containing the five ZIPs>]
// Writes a separate report, chart and CSV alongside the normal report.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const counters = ['images', 'clips', 'playerWs', 'playerPrivate', 'hostWs', 'hostPrivate',
  'managed', 'heapCommitted', 'alloc', 'gen2', 'handles', 'gdi', 'user', 'cursors', 'voices',
  'formats', 'imageBytes', 'imagePeak', 'decodes', 'maxWs', 'maxPrivate']
const columns = ['variant', 'id', 'route', 'kind', 'from', 'to', 'phase', 'ms', ...counters,
  'totalPrivate', 'cycleMs', 'titleDeltaWs', 'titleDeltaPrivate']
const mib = 1024 ** 2
const fixed = n => n.toFixed(2)
const memory = bytes => fixed(bytes / mib)
const signed = value => (value > 0 ? '+' : '') + fixed(value)
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))

function median(values) {
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

function load(dir, variant, label, summary) {
  const file = path.join(dir, variant, 'memory.json')
  const rows = read(file)
  assert(Array.isArray(rows) && rows.length, `${file} 缺少采样点`)
  let index = 0, ms = 0
  function take(kind, phase = 'current') {
    const r = rows[index++]
    const at = `${file} 第 ${index} 行`
    assert(r && r.kind === kind && r.phase === phase, `${at} 应为 ${kind}/${phase}`)
    assert(Number.isFinite(r.ms) && r.ms >= ms, `${at} 时间戳无效`)
    ms = r.ms
    for (const key of ['id', 'route', ...counters])
      assert(Number.isSafeInteger(r[key]) && r[key] >= 0, `${at} ${key} 无效`)
    assert(r.playerWs && r.playerPrivate, `${at} 缺少播放器内存数据`)
    assert(/^[\w-]*$/.test(r.from) && /^[\w-]*$/.test(r.to), `${at} 场景标识无效`)
    r.variant = variant
    r.totalPrivate = r.playerPrivate + r.hostPrivate
    return r
  }
  if (rows[index]?.kind === 'initial') take('initial')
  if (rows[index]?.kind === 'ready') take('ready')
  const cycles = []
  // All deltas compare the same phase to avoid counting the first title draw
  // or the final forced collections as part of normal playback.
  while (rows[index]?.kind === 'enter') {
    const enter = take('enter'), before = take('cycle', 'before'), unloaded = take('cycle', 'unloaded')
    const frame = take('cycle', 'frame'), title = take('cycle', 'after250ms')
    assert([enter, before, unloaded, frame, title].every(r => r.route === cycles.length + 1) &&
      [unloaded, frame, title].every(r => r.id === before.id), `${file} 轮次或采样组不一致`)
    assert(before.maxWs && before.maxPrivate, `${file} 第 ${before.route} 轮无绘制峰值`)
    title.cycleMs = frame.ms - enter.ms
    const previous = cycles.at(-1)?.title
    if (previous) {
      title.titleDeltaWs = title.playerWs - previous.playerWs
      title.titleDeltaPrivate = title.playerPrivate - previous.playerPrivate
    }
    cycles.push({ enter, before, unloaded, frame, title })
  }
  const diagnostics = ['final', 'diagnosticGc', 'diagnosticTarget'].map(kind => take(kind))
  assert(cycles.length && index === rows.length, `${file} 轮次为空或有多余采样点`)
  if (summary) {
    const game = summary.titleTests?.[variant]
    assert(game?.status === 'PASS' && game.runExit === 0 && game.runtime === 'aot' && game.hostVerified &&
      summary.titleCycles === cycles.length && game.scriptCalls === cycles.length,
      `${variant} 验证摘要与采样不符或测试未完成`)
    const digest = variant === 'baseline' ? summary.baselineSha256 : summary.games.night.actualSha256
    assert(game.archiveVerified && digest && game.actualSha256 === digest && game.expectedSha256 === digest,
      `${variant} 测试包摘要不一致`)
  }
  const logFile = path.join(dir, variant, 'run.log')
  let stepsPerCycle
  if (summary || fs.existsSync(logFile)) {
    const log = fs.readFileSync(logFile, 'utf8')
    if (summary) assert(log.includes(summary.format + ' NativeAOT package opened'), variant + ' 游戏包格式与摘要不符')
    const steps = Array.from(log.matchAll(/^Title cycle (\d+)\/(\d+) steps=(\d+) AOT=(\d+)\r?$/gm))
    stepsPerCycle = Number(steps[0]?.[3])
    assert(steps.length === cycles.length && steps.every((m, i) => +m[1] === i + 1 &&
      +m[2] === cycles.length && +m[3] === stepsPerCycle && +m[4] === i + 1), `${variant} 路线与脚本回调不一致`)
    const plays = log.match(/^XAudio2 [^:\r\n]+\.mp3: [1-9]\d* silent frames played/gim)
    assert.equal(plays?.length, cycles.length, variant + ' MP3 播放次数与轮数不同')
    assert(log.includes(`PASS title-cycles night cycles=${cycles.length} AOT=${cycles.length}`), variant + ' 未完成')
  }
  return { label, rows, cycles, diagnostics, stepsPerCycle, tail: cycles.slice(-5),
    half: cycles.slice(Math.floor(cycles.length / 2)).map(c => c.title) }
}

// Plot only settled title samples. Start each axis at zero, and use the same
// scale across both builds. The final diagnostic samples stay out of the plot.
function chart(versions) {
  const colors = ['#ae4d1c', '#00736c']
  const count = versions[0].cycles.length
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 582" width="1024" height="582">
    <title>返回标题后约 250 毫秒的逐轮记录</title>
    <rect width="100%" height="100%" fill="#fafbfc"/>
    <g fill="#233347" font-family="Microsoft YaHei UI, sans-serif" font-size="14">
      <text x="32" y="39" font-size="21" font-weight="bold">返回标题后约 250 毫秒 · 播放器主进程</text>`]
  versions.forEach(({ label }, i) => {
    const x = 738 + i * 135
    parts.push(`<path d="M${x} 32h28" stroke="${colors[i]}" stroke-width="4"/>
      <text x="${x + 38}" y="37">${label}</text>`)
  })
  const panels = [['playerWs', '工作集 / MiB'], ['playerPrivate', '专用提交 / MiB'],
    ['heapCommitted', '最近一次 GC 报告的堆提交 / MiB'], ['handles', '进程句柄数']]
  panels.forEach(([key, heading], index) => {
    const left = 76 + index % 2 * 494, top = 103 + Math.floor(index / 2) * 256
    const data = versions.map(v => v.cycles.map(c => c.title[key] / (key === 'handles' ? 1 : mib)))
    const tick = Math.max(1, Math.ceil(Math.max(...data.flat()) / 4))
    const x = i => left + 408 * i / Math.max(1, count - 1)
    const y = value => top + 160 - 40 * value / tick
    parts.push(`<text x="${left}" y="${top - 18}" font-size="16" font-weight="bold">${heading}</text>`)
    for (let n = 0; n <= 4; n++) {
      const pos = y(n * tick)
      parts.push(`<path d="M${left} ${pos}h408" stroke="#d7dfe6"/>
        <text text-anchor="end" x="${left - 9}" y="${pos + 5}">${n * tick}</text>`)
    }
    const ticks = new Set([0, ...[1,2,3,4].map(n => Math.max(0, Math.round(count*n/4)-1))])
    for (const i of ticks) parts.push(`<text text-anchor="middle" x="${x(i)}" y="${top+185}">${i+1}</text>`)
    data.forEach((points, i) => {
      const xy = points.map((v,j) => fixed(x(j)) + ',' + fixed(y(v))).join(' ')
      parts.push(`<polyline fill="none" stroke="${colors[i]}" stroke-width="2.6" points="${xy}"/>`)
      points.forEach((v,j) => parts.push(`<circle cx="${fixed(x(j))}" cy="${fixed(y(v))}" r="2.1" fill="${colors[i]}"><title>${versions[i].label} 第 ${j+1} 轮　${fixed(v)}</title></circle>`))
    })
  })
  parts.push('<text x="512" y="573" text-anchor="middle">循环轮次</text></g></svg>')
  return parts.join('\n')
}

function render(versions, summary) {
  const count = versions[0].cycles.length
  const out = ['# 《西梅汁之夜》同一路线返回标题测试', '']
  function row(...items) { out.push('| ' + items.join(' | ') + ' |') }
  function table(...head) { row(...head); row(...head.map((_, i) => i ? '---:' : '---')) }
  if (summary) {
    const w = summary.windows
    out.push(`${w.ProductName} ${w.DisplayVersion}（${w.CurrentBuildNumber}.${w.UBR}）。` +
      `来宾检查记录为 ${summary.status}，免口令包格式为 ${summary.format}。`, '')
  } else out.push('未提供来宾验证摘要，仅汇总两组采样文件。', '')
  if (versions[0].stepsPerCycle) out.push(`已核对两版日志。每轮推进 ${versions[0].stepsPerCycle} 步，验证 1 次 MP3 静音播放和 1 次 C# 回调。`, '')
  out.push(`每版在同一播放器进程内重复 ${count} 轮，进入剧情后选择同一分支，显示脚本台词再返回标题。` +
    '内存单位为 MiB。标题取首帧后约 250 毫秒。除特别注明，内存和句柄仅统计播放器。', '',
    '![逐轮工作集、专用提交、GC 堆提交和句柄数](title-trends.svg)', '',
    'GC 堆提交取运行时最近一次回收的记录，首次 GC 前可能显示为零。', '',
    `## 最后 ${versions[0].tail.length} 轮中位数`, '',
    '绘制峰值取剧情各帧绘制完成后的最高采样值。贴图峰值按场景同时缓存的像素字节统计。' +
    '处理时间从进入剧情前到返回标题首帧完成，包含脚本和音频等待，排除其后的 250 毫秒。', '')
  table('指标', '基准版', '优化版', '优化版减基准版')
  function metric(label, get, unit = mib) {
    const [base, opt] = versions.map(v => median(v.tail.map(get)) / unit)
    row(label, fixed(base), fixed(opt), signed(opt - base))
  }
  metric('绘制时工作集峰值', c => c.before.maxWs)
  metric('绘制时专用提交峰值', c => c.before.maxPrivate)
  metric('场景贴图峰值', c => c.before.imagePeak)
  metric('场景图片解码次数', c => c.before.decodes, 1)
  metric('回标题前宿主工作集', c => c.before.hostWs)
  metric('回标题前两进程专用提交', c => c.before.totalPrivate)
  metric('卸载后专用提交', c => c.unloaded.playerPrivate)
  metric('标题工作集', c => c.title.playerWs)
  metric('标题专用提交', c => c.title.playerPrivate)
  metric('标题托管内存估算', c => c.title.managed)
  metric('最近一次 GC 报告的堆提交', c => c.title.heapCommitted)
  metric('本轮托管分配量', c => c.frame.alloc - c.enter.alloc)
  metric('处理时间（ms）', c => c.title.cycleMs, 1)

  const half = versions[0].half
  out.push('', `## 第 ${half[0].route} 至 ${count} 轮标题波动`, '',
    '极差为最大值减最小值。平均每轮变化取该区间首末差除以相邻轮次数。', '')
  table('版本', '计数项', '最小值', '最大值', '极差', '首末差', '平均每轮变化')
  for (const v of versions) {
    for (const [key, name] of [['playerWs', '工作集'], ['playerPrivate', '专用提交'],
      ['handles', '进程句柄数'], ['gdi', 'GDI 对象数'], ['user', 'USER 对象数'], ['formats', '文字格式数']]) {
      const bytes = key.startsWith('player')
      const list = v.half.map(r => r[key] / (bytes ? mib : 1))
      const min = Math.min(...list), max = Math.max(...list), delta = list.at(-1) - list[0]
      const fmt = bytes ? fixed : String
      row(v.label, name, fmt(min), fmt(max), fmt(max - min), fmt(delta),
        list.length === 1 ? '—' : signed(delta / (list.length - 1)))
    }
  }
  out.push('', '## 每轮标题专用提交', '', '变化量相对上一轮同一采样点。', '')
  table('轮次', '基准版', '变化量', '优化版', '变化量')
  for (let i = 0; i < count; i++) {
    row(i + 1, ...versions.flatMap(v => {
      const t = v.cycles[i].title
      return [memory(t.playerPrivate), i ? signed(t.titleDeltaPrivate / mib) : '—']
    }))
  }
  out.push('', '## 卸载检查', '', '以下按全部轮次统计。资源计数及贴图字节取卸载点最大值。' +
    '流游标计数包含已关闭源数据、仍由系统组件持有的游标。', '')
  table('版本', '贴图数', '贴图 MiB', '音轨数', '活动声部', '卸载时流游标', '重绘标题后流游标峰值', '回标题前有宿主的轮数', '卸载后仍有宿主的轮数')
  const hasHost = p => p.hostWs || p.hostPrivate
  for (const v of versions) {
    const max = key => Math.max(...v.cycles.map(c => c.unloaded[key]))
    row(v.label, max('images'), memory(max('imageBytes')), max('clips'), max('voices'), max('cursors'),
      Math.max(...v.cycles.map(c => c.title.cursors)),
      v.cycles.filter(c => hasHost(c.before)).length,
      v.cycles.filter(c => [c.unloaded, c.frame, c.title].some(hasHost)).length)
  }
  out.push('', '## 循环结束后的诊断', '',
    '所有正常轮次结束后才强制回收托管内存，再重建 Direct2D 渲染目标并重绘标题。' +
    '这些操作不计入上表。短时内存波动不能单独判定是否泄漏。', '')
  table('版本', '阶段', '工作集', '专用提交', '托管估算', 'GC 堆提交', '第 2 代 GC 次数', '句柄数', '流游标', '活动声部')
  for (const v of versions) v.diagnostics.forEach((r, i) =>
    row(v.label, ['自然结束', '强制 GC 后', '重建后'][i], memory(r.playerWs), memory(r.playerPrivate),
      memory(r.managed), memory(r.heapCommitted), r.gen2, r.handles, r.cursors, r.voices))
  out.push('', '[全部采样点及逐轮变化量](title-memory.csv) 中内存以字节计，时间以毫秒计。', '')
  return out.join('\n')
}

async function main() {
  const [, , dir, archives] = process.argv
  assert(dir && process.argv.length <= 4, '用法 node tests/native-clean-windows/title-report.cjs <结果目录> [ZIP 目录]')
  const file = path.join(dir, 'summary.json')
  const summary = fs.existsSync(file) ? read(file) : null
  if (summary) {
    assert(summary.status === 'PASS' && summary.format === 'VNPN/4' && summary.passphraseSupplied === false,
      '来宾验证或免口令检查未通过')
    assert(summary.dotnet?.installed === false && summary.dotnet.evidence?.length === 0, '未确认干净的 .NET 环境')
  }
  if (archives) {
    assert(summary, '无法核对缺少来宾摘要的测试包')
    for (const [name, expected] of [['baseline', summary.baselineSha256], ['night', summary.games.night.actualSha256]]) {
      const hash = createHash('sha256')
      for await (const chunk of fs.createReadStream(path.join(archives, name + '.zip'))) hash.update(chunk)
      assert.equal(hash.digest('hex').toUpperCase(), expected, name + ' 测试包摘要不匹配')
    }
  }
  const versions = [load(dir, 'baseline', '基准版', summary), load(dir, 'optimized', '优化版', summary)]
  assert.equal(versions[0].cycles.length, versions[1].cycles.length, '两版轮数不一致')
  assert.equal(versions[0].stepsPerCycle, versions[1].stepsPerCycle, '两版每轮剧情步数不一致')
  const report = render(versions, summary)
  const csv = [columns.join(',')]
  for (const r of versions.flatMap(v => v.rows)) csv.push(columns.map(key => r[key]).join(','))
  fs.writeFileSync(path.join(dir, 'title-memory.csv'), csv.join('\r\n') + '\r\n')
  fs.writeFileSync(path.join(dir, 'title-report.md'), report)
  fs.writeFileSync(path.join(dir, 'title-trends.svg'), chart(versions))
  console.log(`已生成两版各 ${versions[0].cycles.length} 轮报告，共 ${csv.length - 1} 个采样点。`)
}

main().catch(e => {
  console.error(e.message)
  process.exitCode = 1
})
