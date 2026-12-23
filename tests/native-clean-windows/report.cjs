'use strict'

// node tests/native-clean-windows/report.cjs <results> [<folder containing the four ZIPs>]
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const fixtures = {
  sample:   { label: '放学后的方程式', routes: 2, calls: 0, scenes: ['start', 'second'] },
  scripted: { label: '方程式 + Weather', routes: 2, calls: 2, scenes: ['start', 'second'] },
  canteen:  { label: '夜班餐车', routes: 4, calls: 0, scenes: ['start', 'platform', 'signals'] },
  night:    { label: '西梅汁之夜', routes: 3, calls: 3, scenes: ['start'] },
}
const phases = ['before', 'unloaded', 'frame', 'after250ms']
const columns = ['game', 'run', 'id', 'route', 'kind', 'from', 'to', 'phase', 'ms',
  'images', 'clips', 'playerWs', 'playerPrivate', 'hostWs', 'hostPrivate', 'totalPrivate']

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

// Check.Run records one save/return on the first choice and another after the
// first scripted dialogue. Restoring that line does not restart the AOT host.
function expectedEvents({ routes, calls, scenes }) {
  const events = []
  function add(route, kind, from, to, live) {
    events.push({ route, kind, from, to, live })
  }
  add(0, 'initial', '', '', false)
  for (let route = 1; route <= routes; route++) {
    if (route === 1) add(route, 'title', 'start', '', false)
    if (calls) {
      add(route, 'script', 'start', '', true)
      if (route === 1) add(route, 'title', 'start', '', true)
    }
    const live = calls > 0 && route > 1
    for (let i = 1; i < scenes.length; i++) add(route, 'scene', scenes[i - 1], scenes[i], live)
    add(route, 'end', scenes.at(-1), '', live)
  }
  return events
}

function checkSamples(file, events) {
  const rows = readJson(file)
  assert(Array.isArray(rows), file + ' 缺少采样数组')
  let index = 0, lastTime = 0
  for (const [i, event] of events.entries()) {
    const { route, kind, from, to, live } = event
    const point = kind === 'initial' || kind === 'script'
    for (const phase of point ? ['current'] : phases) {
      const row = rows[index++]
      const label = file + ' 第 ' + index + ' 行'
      assert(row, label + ' 缺少 ' + kind + ' ' + phase)
      assert.deepEqual([row.id, row.route, row.kind, row.from, row.to, row.phase],
        [i + 1, route, kind, from, to, phase], label + ' 路线、转换或采样阶段不符')
      assert(Number.isFinite(row.ms) && row.ms >= lastTime, label + ' 时间戳异常')
      lastTime = row.ms
      for (const key of ['images', 'clips', 'playerWs', 'playerPrivate', 'hostWs', 'hostPrivate'])
        assert(Number.isSafeInteger(row[key]) && row[key] >= 0, label + ' ' + key + ' 无效')
      assert(row.playerWs > 0 && row.playerPrivate > 0, label + ' 播放器内存无效')
      const active = live && (point || kind === 'scene' || phase === 'before')
      assert(active ? row.hostWs > 0 && row.hostPrivate > 0 : row.hostWs === 0 && row.hostPrivate === 0,
        label + (active ? ' 未采到预期的 AOT 宿主' : ' 不应存在活动 AOT 宿主'))
      if (phase === 'unloaded') assert(row.images === 0 && row.clips === 0, label + ' 场景资源未释放')
      row.totalPrivate = row.playerPrivate + row.hostPrivate
    }
  }
  assert.equal(index, rows.length, file + ' 存在多余采样点')
  return rows
}

function median(values) {
  const sorted = values.sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function makeReport(summary, groups, results) {
  const win = summary.windows
  const transitions = groups.filter(g => g.event.kind === 'scene')
    .reduce((count, g) => count + results.get(g.name), 0)
  const lines = [
    '# Windows ' + summary.format + ' 免口令包验证与内存实测', '',
    win.ProductName + ' ' + win.DisplayVersion + '（' + win.CurrentBuildNumber + '.' + win.UBR +
      '）。未检测到系统安装的现代 .NET。四个 ZIP 的 SHA-256 均与开发机文件一致。', '',
    '下表路线和 OnEvent 次数按单轮统计。每包启动三个独立进程，全部实测共记录 ' + transitions + ' 次剧情切场，另列回标题数据。' +
      '首轮共 ' + summary.totals.stops + ' 次剧情停顿、' + summary.totals.audio + ' 次音频检查和 ' + summary.totals.screenshots +
      ' 张截图。见 [来宾原始记录](summary.json)。', '',
    '| 样例 | C# 运行时 | 路线 | OnEvent | 重启读档 | 内存测试进程数 |',
    '| --- | --- | ---: | ---: | --- | ---: |',
  ]
  for (const [name, runs] of results) {
    const game = summary.games[name]
    lines.push('| ' + [fixtures[name].label, game.scriptCalls ? 'NativeAOT' : '无脚本',
      game.routes, game.scriptCalls, '通过', runs].join(' | ') + ' |')
  }
  const changes = groups.filter(g => g.event.kind === 'scene').flatMap(g =>
    g.points[0].map((before, i) => (g.points[3][i].playerWs - before.playerWs) / 1048576))
  lines.push('', '从切场前到新场景首帧后约 250 毫秒，播放器工作集变化范围为 ' +
    Math.min(...changes).toFixed(3) + ' 到 ' + Math.max(...changes).toFixed(3) + ' MiB。此范围覆盖全部实测切场，不能据此推断长期内存趋势。', '',
    '内存单位为 MiB。各列按相同游戏、路线、事件和阶段取三轮中位数。' +
    '[Windows 进程工作集](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex)含共享页，分进程列出。专用提交按每个采样点先合计两进程的 PrivateUsage，再取中位数。' +
    '宿主一栏的 0 表示该采样点没有活动宿主。资源释放后，系统或运行时可能保留内存。', '',
    '每格从左至右依次为切换前、卸载后、目标首帧、首帧后约 250 毫秒。所有卸载点的场景贴图和音轨计数均为零。' +
    '原始字节数和相对时间见 [memory.csv](memory.csv)。测试使用真实隐藏窗口、静音播放和可信样例的脚本授权，不强制 GC 或缩减工作集。')
  function value(group, key) {
    return group.points.map(samples => (median(samples.map(s => s[key])) / 1048576).toFixed(2)).join(' → ')
  }
  function table(title, kinds, note) {
    lines.push('', '## ' + title, '', note, '',
      '| 样例 / 路线 | 事件 | 脚本宿主 | 播放器工作集 | 宿主工作集 | 专用提交合计 |',
      '| --- | --- | --- | ---: | ---: | ---: |')
    for (const group of groups) {
      const { name, event: { route, kind, from, to, live } } = group
      if (!kinds.includes(kind)) continue
      const event = { initial: '标题绘制前', script: '脚本台词', scene: from + ' → ' + to,
        end: '结局返回', title: live ? '脚本后存档返回' : '选项存档返回' }[kind]
      const host = !fixtures[name].calls ? '无脚本' : live
        ? (kind === 'title' || kind === 'end' ? '返回时退出' : '运行中')
        : (kind === 'scene' || kind === 'end' ? '已退出' : '未启动')
      lines.push('| ' + [fixtures[name].label + (route ? ' / ' + route : ''), event, host, value(group, 'playerWs'),
        live ? value(group, 'hostWs') : '0', value(group, 'totalPrivate')].join(' | ') + ' |')
    }
  }
  table('剧情切场', ['scene'], 'Weather 第 1 条路线在脚本执行后返回标题再读档，宿主已退出。第 2 条路线保留宿主。' +
    '《西梅汁之夜》只有一个场景，返回标题单独统计。')
  table('返回标题', ['title', 'end'], '存档回标题和结局回标题分别列出。卸载后均未记录到活动宿主。')
  table('启动与脚本执行', ['initial', 'script'], '每格为单一阶段的测量值。脚本采样在回调返回并显示台词后进行。')
  return lines.join('\n') + '\n'
}

async function main() {
  const [, , directory, archives = path.resolve(__dirname, '../../build/native-player-poc/auto')] = process.argv
  assert(directory && process.argv.length <= 4, '用法 node tests/native-clean-windows/report.cjs <结果目录> [ZIP 目录]')
  const summary = readJson(path.join(directory, 'summary.json'))
  assert.equal(summary.status, 'PASS', '来宾验证未通过')
  assert(summary.format === 'VNPN/4' && summary.passphraseSupplied === false, '未确认免口令包格式')
  assert.equal(summary.dotnet?.installed, false, '未确认干净的 .NET 环境')
  assert.deepEqual(summary.dotnet.evidence, [], '发现 .NET 安装记录')
  const csv = [columns.join(',')], groups = [], results = new Map()
  for (const [name, fixture] of Object.entries(fixtures)) {
    const game = summary.games[name]
    assert(game?.status === 'PASS' && game.restored === true, name + ' 播放或重启读档未通过')
    assert(game.routes === fixture.routes && game.scriptCalls === fixture.calls && game.scenes === fixture.scenes.length,
      name + ' 路线、场景或脚本次数不符')
    assert(game.hostVerified && game.runtime === (fixture.calls ? 'aot' : 'none'),
      name + ' 运行时不符')
    assert(game.runExit === 0 && game.restoreExit === 0 && game.audio > 0 && !game.audioUnavailable,
      name + ' 进程退出码或音频验证异常')
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(path.join(archives, name + '.zip'))) hash.update(chunk)
    const sha = hash.digest('hex')
    assert(game.archiveVerified === true && game.expectedSha256.toLowerCase() === sha && game.actualSha256.toLowerCase() === sha,
      name + ' 来宾 ZIP 与本机不一致')
    const events = expectedEvents(fixture)
    assert.equal(game.memoryRuns, 3, name + ' 必须完成三轮独立进程测量')
    assert.equal(game.sceneTransitions, game.memoryRuns * events.filter(e => e.kind === 'scene').length,
      name + ' 摘要中的跨场景次数不符')
    const runs = []
    for (let run = 1; run <= 3; run++) {
      const file = path.join(directory, name, run === 1 ? 'memory.json' : 'memory-' + run + '.json')
      const log = fs.readFileSync(path.join(directory, name, run === 1 ? 'run.log' : 'run-' + run + '.log'), 'utf8')
      assert(log.includes(summary.format + ' NativeAOT package opened') && log.includes('PASS ' + name + ' routes=' + fixture.routes + ' ') &&
        log.includes('Non-IL NativeAOT') === Boolean(fixture.calls) &&
        (log.match(/^AOT invoke [^\r\n]*\.OnEvent\r?$/gm) || []).length === fixture.calls,
      name + ' 第 ' + run + ' 轮脚本或播放日志异常')
      const rows = checkSamples(file, events)
      runs.push(rows)
      for (const row of rows) {
        const data = { ...row, game: name, run }
        csv.push(columns.map(key => data[key]).join(','))
      }
    }
    results.set(name, runs.length)
    // Each run has the exact same event sequence, validated above.
    for (const [index, row] of runs[0].entries()) {
      if (row.phase === 'before' || row.phase === 'current')
        groups.push({ name, event: events[row.id - 1], points: [] })
      groups.at(-1).points.push(runs.map(run => run[index]))
    }
  }
  assert.equal(summary.memoryRuns, 12)
  assert.equal(summary.sceneTransitions, 36)
  assert.equal(csv.length - 1, 375)
  const report = makeReport(summary, groups, results)
  fs.writeFileSync(path.join(directory, 'memory.csv'), csv.join('\r\n') + '\r\n')
  fs.writeFileSync(path.join(directory, 'report.md'), report)
  console.log('验证通过，共 ' + (csv.length - 1) + ' 个采样点。已生成 report.md 和 memory.csv。')
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
