'use strict'

/**
 * Visunovia MCP 资源与提示层。
 *
 * 资源让客户端可以「订阅」工程状态：
 *   visunovia://project                 项目概览
 *   visunovia://project/characters      角色库
 *   visunovia://project/scenes          场景列表
 *   visunovia://project/assets          资源清单
 *   visunovia://project/theme           主题 CSS/JS
 *   visunovia://project/scripts         剧本脚本列表
 *   visunovia://scenes/{sceneId}/graph  节点图
 *   visunovia://scenes/{sceneId}/script 原始 .lor
 *   visunovia://scenes/{sceneId}/vns    反编译出的 .vns
 *   visunovia://characters/{id}         单个角色
 *
 * 提示（prompts）把「工程上下文 + 工具约定」打包给 LLM，避免每次手工拼提示词。
 */

const { ResourceTemplate } = require('@modelcontextprotocol/sdk/server/mcp.js')
const { z } = require('zod')
const {
  NODE_TYPES,
  EVENT_TYPES,
  LOGIC_SUBTYPES,
  callBackend,
  requireProject,
  listSceneEntries,
  requireScene,
  getGraph,
  graphConnections,
  countWords,
} = require('./mcp-tools.cjs')

function jsonContent(uri, value) {
  return {
    contents: [{
      uri,
      mimeType: 'application/json',
      text: JSON.stringify(value, null, 2),
    }],
  }
}

function textContent(uri, text, mimeType = 'text/plain') {
  return { contents: [{ uri, mimeType, text }] }
}

async function readProjectSummary(context) {
  const project = requireProject(context)
  const [scenes, characters, assets] = await Promise.all([
    listSceneEntries(context),
    callBackend(context, 'GET', '/mcp/characters').catch(() => ({ characters: [] })),
    callBackend(context, 'GET', '/resources').catch(() => null),
  ])
  const assetCounts = Object.fromEntries(Object.entries(assets || {}).map(([key, list]) => [key, Array.isArray(list) ? list.length : 0]))
  return {
    name: project.projectName,
    projectPath: project.projectPath,
    version: project.version,
    versionCode: project.versionCode,
    companyName: project.companyName,
    scenes: scenes.map((scene) => scene.id),
    characters: (characters?.characters || []).map((character) => ({
      id: character.id,
      displayId: character.displayId,
      note: character.note,
    })),
    assetCounts,
    nodeTypes: NODE_TYPES,
    eventTypes: EVENT_TYPES,
    logicSubTypes: LOGIC_SUBTYPES,
  }
}

function nodePreview(node) {
  const data = node?.data || {}
  switch (node?.type) {
    case 'DialogueNode':
      return String(data.text || '').slice(0, 80)
    case 'ChoiceNode': {
      const count = Number(data.optionCount) || 2
      return Array.from({ length: count }, (_, index) => `${index + 1}.${data[`choiceText_${index + 1}`] || ''}`).join(' | ').slice(0, 120)
    }
    case 'BranchNode':
      return `if ${data.condition || '(空条件)'}`
    case 'LogicNode':
      return `${data.subType || 'logic'} ${data.varName || data.variable || ''}`.trim()
    case 'EventNode':
      return String(data.subType || 'event')
    case 'LabelNode':
      return `label ${data.labelName || ''}`
    case 'JumpNode':
      return `jump ${data.targetLabel || ''}`
    case 'EndNode':
      return `end ${data.eventType || ''}`
    case 'StartNode':
      return 'start'
    default:
      return String(data.text || data.labelName || '').slice(0, 80)
  }
}

function summarizeGraph(graph, limit = 80) {
  const nodes = (graph.nodes || []).slice(0, limit).map((node) => ({
    id: node.id,
    type: node.type,
    preview: nodePreview(node),
  }))
  const connections = graphConnections(graph).slice(0, limit * 2).map((connection) =>
    `${connection?.from?.nodeId}.${connection?.from?.port} -> ${connection?.to?.nodeId}.${connection?.to?.port}`)
  return { sceneId: graph.id, nodes, connections, truncated: (graph.nodes || []).length > limit }
}

async function sceneVariables(context, sceneId) {
  const graph = await getGraph(context, sceneId)
  const names = new Set()
  for (const node of graph.nodes || []) {
    const data = node?.data || {}
    for (const key of ['varName', 'variable']) {
      if (data[key]) names.add(String(data[key]))
    }
    for (let index = 1; index <= 6; index += 1) {
      const condition = String(data[`condition_${index}`] || '')
      for (const match of condition.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) names.add(match[0])
    }
    if (node?.type === 'BranchNode') {
      for (const match of String(data.condition || '').matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) names.add(match[0])
    }
  }
  return Array.from(names)
}

function buildProjectPrompt(summary) {
  return [
    `当前项目：${summary.name}（${summary.projectPath}）`,
    `场景：${summary.scenes.join(', ') || '(无)'}`,
    `角色：${summary.characters.map((character) => `${character.displayId || character.id}${character.note ? `(${character.note})` : ''}`).join(', ') || '(无)'}`,
    '',
    '可用工具：list_scenes / get_scene_graph / get_scene_statistics / lint_scene / check_project /',
    'create_dialogue_node / create_choice_node / create_branch_node / create_logic_node / create_event_node /',
    'create_character_control_node / connect_nodes / disconnect_nodes / apply_scene_patch /',
    'compile_vns / decompile_scene / save_script / list_assets / match_character。',
    '修改后务必调用 lint_scene 或 check_project 校验结构；批量写入优先用 compile_vns。',
  ].join('\n')
}

function registerVisunoviaResources(server, context) {
  const uris = []

  const addStatic = (name, uri, config, read) => {
    uris.push(uri)
    server.registerResource(name, uri, config, async (resourceUri, variables, extra) => {
      void extra
      const href = typeof resourceUri === 'string' ? resourceUri : resourceUri.href
      return read(href, variables)
    })
  }

  addStatic('project', 'visunovia://project', {
    title: '项目概览',
    description: '当前项目的名称、路径、版本、场景/角色/资源统计与可用节点类型。',
    mimeType: 'application/json',
  }, async (uri) => jsonContent(uri, await readProjectSummary(context)))

  addStatic('project-characters', 'visunovia://project/characters', {
    title: '角色库',
    description: '当前项目的角色清单（ID、显示名、备注、立绘与头像配置）。',
    mimeType: 'application/json',
  }, async (uri) => jsonContent(uri, await callBackend(context, 'GET', '/mcp/characters')))

  addStatic('project-scenes', 'visunovia://project/scenes', {
    title: '场景列表',
    description: '当前项目的 .lor 场景列表及文件路径。',
    mimeType: 'application/json',
  }, async (uri) => jsonContent(uri, { scenes: await listSceneEntries(context) }))

  addStatic('project-assets', 'visunovia://project/assets', {
    title: '资源清单',
    description: '背景、立绘、BGM、音效、语音资源清单。',
    mimeType: 'application/json',
  }, async (uri) => jsonContent(uri, await callBackend(context, 'GET', '/resources')))

  addStatic('project-theme', 'visunovia://project/theme', {
    title: '项目主题',
    description: '项目自定义主题 CSS/JS 文件及其内容。',
    mimeType: 'application/json',
  }, async (uri) => {
    const project = requireProject(context)
    return jsonContent(uri, await callBackend(context, 'GET', '/project/theme', undefined, { projectPath: project.projectPath }))
  })

  addStatic('project-scripts', 'visunovia://project/scripts', {
    title: '剧本脚本列表',
    description: 'Assets/Scripts 下的 .vns 剧本脚本。',
    mimeType: 'application/json',
  }, async (uri) => jsonContent(uri, await callBackend(context, 'GET', '/scripts')))

  // ---- 场景模板 ----

  const sceneList = async () => {
    try {
      return await listSceneEntries(context)
    } catch {
      return []
    }
  }

  const sceneCompletion = async (value) => {
    const prefix = String(value || '').toLowerCase()
    return (await sceneList())
      .map((scene) => scene.id)
      .filter((id) => id.toLowerCase().startsWith(prefix))
      .slice(0, 50)
  }

  const graphTemplate = new ResourceTemplate('visunovia://scenes/{sceneId}/graph', {
    list: async () => ({
      resources: (await sceneList()).map((scene) => ({
        uri: `visunovia://scenes/${encodeURIComponent(scene.id)}/graph`,
        name: `${scene.id} 节点图`,
        description: `场景 ${scene.id} 的完整节点、连线与配置`,
        mimeType: 'application/json',
      })),
    }),
    complete: { sceneId: sceneCompletion },
  })
  uris.push(graphTemplate.uriTemplate.toString())
  server.registerResource('scene-graph', graphTemplate, {
    title: '场景节点图',
    description: '单个场景的完整节点图。',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const sceneId = decodeURIComponent(String(variables.sceneId || ''))
    const graph = await getGraph(context, await requireScene(context, sceneId))
    return jsonContent(uri.href, graph)
  })

  const scriptTemplate = new ResourceTemplate('visunovia://scenes/{sceneId}/script', {
    list: async () => ({
      resources: (await sceneList()).map((scene) => ({
        uri: `visunovia://scenes/${encodeURIComponent(scene.id)}/script`,
        name: `${scene.id} .lor`,
        description: `场景 ${scene.id} 的原始 .lor 文件`,
        mimeType: 'application/json',
      })),
    }),
    complete: { sceneId: sceneCompletion },
  })
  uris.push(scriptTemplate.uriTemplate.toString())
  server.registerResource('scene-script', scriptTemplate, {
    title: '场景 .lor 原文',
    description: '场景对应的原始 .lor 文件内容。',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const sceneId = await requireScene(context, decodeURIComponent(String(variables.sceneId || '')))
    const scenes = await listSceneEntries(context)
    const entry = scenes.find((scene) => scene.id === sceneId)
    if (!entry?.lorFilePath) throw new Error(`无法定位场景 "${sceneId}" 的文件路径`)
    const content = await callBackend(context, 'GET', '/project/scene', undefined, { path: entry.lorFilePath })
    return textContent(uri.href, String(content?.content || ''), 'application/json')
  })

  const vnsTemplate = new ResourceTemplate('visunovia://scenes/{sceneId}/vns', {
    list: async () => ({
      resources: (await sceneList()).map((scene) => ({
        uri: `visunovia://scenes/${encodeURIComponent(scene.id)}/vns`,
        name: `${scene.id} .vns`,
        description: `场景 ${scene.id} 反编译出的剧本脚本`,
        mimeType: 'text/plain',
      })),
    }),
    complete: { sceneId: sceneCompletion },
  })
  uris.push(vnsTemplate.uriTemplate.toString())
  server.registerResource('scene-vns', vnsTemplate, {
    title: '场景剧本脚本',
    description: '节点图反编译得到的 .vns 文本。',
    mimeType: 'text/plain',
  }, async (uri, variables) => {
    const sceneId = await requireScene(context, decodeURIComponent(String(variables.sceneId || '')))
    const graph = await getGraph(context, sceneId)
    let decompiler = null
    try { decompiler = require('../../Visunovia.Editor/src/script/vnsDecompile.mjs') } catch { /* handled below */ }
    if (!decompiler) throw new Error('当前安装缺少剧本反编译模块，请重新构建编辑器。')
    const result = decompiler.decompileSceneGraph(graph)
    return textContent(uri.href, result.source)
  })

  // ---- 角色模板 ----

  const characterTemplate = new ResourceTemplate('visunovia://characters/{characterId}', {
    list: async () => {
      try {
        const result = await callBackend(context, 'GET', '/mcp/characters')
        return {
          resources: (result?.characters || []).map((character) => ({
            uri: `visunovia://characters/${encodeURIComponent(character.id)}`,
            name: character.displayId || character.id,
            description: character.note || `角色 ${character.id}`,
            mimeType: 'application/json',
          })),
        }
      } catch {
        return { resources: [] }
      }
    },
    complete: {
      characterId: async (value) => {
        try {
          const result = await callBackend(context, 'GET', '/mcp/characters')
          const prefix = String(value || '').toLowerCase()
          return (result?.characters || [])
            .map((character) => character.id)
            .filter((id) => id.toLowerCase().startsWith(prefix))
            .slice(0, 50)
        } catch {
          return []
        }
      },
    },
  })
  uris.push(characterTemplate.uriTemplate.toString())
  server.registerResource('character', characterTemplate, {
    title: '角色详情',
    description: '单个角色的完整配置。',
    mimeType: 'application/json',
  }, async (uri, variables) => {
    const characterId = decodeURIComponent(String(variables.characterId || ''))
    const result = await callBackend(context, 'GET', '/mcp/characters')
    const character = (result?.characters || []).find((item) => item.id === characterId)
    if (!character) {
      throw new Error(`角色 "${characterId}" 不存在。可用角色: ${(result?.characters || []).map((item) => item.id).join(', ') || '(无)'}`)
    }
    return jsonContent(uri.href, character)
  })

  return uris
}

function registerVisunoviaPrompts(server, context) {
  const names = []

  const add = (name, config, build) => {
    names.push(name)
    server.registerPrompt(name, config, async (args) => {
      let summary
      try {
        summary = await readProjectSummary(context)
      } catch {
        summary = { name: '(未打开项目)', projectPath: '', scenes: [], characters: [] }
      }
      return {
        description: config.description,
        messages: [{ role: 'user', content: { type: 'text', text: await build(args || {}, summary) } }],
      }
    })
  }

  add('write_scene', {
    title: '编写新场景',
    description: '基于一句话梗概，用 MCP 工具写出一个完整可运行的 Visunovia 场景。',
    argsSchema: {
      premise: z.string().min(1).describe('场景梗概'),
      sceneId: z.string().optional().describe('目标场景 ID；省略时自动命名'),
      tone: z.string().optional().describe('语气/风格，例如 悬疑、治愈、快节奏'),
      characters: z.string().optional().describe('希望出场的角色，逗号分隔'),
    },
  }, async (args, summary) => [
    buildProjectPrompt(summary),
    '',
    '任务：写一个完整场景。',
    `梗概：${args.premise}`,
    args.sceneId ? `目标场景 ID：${args.sceneId}` : '目标场景 ID：请自拟一个简短的英文/拼音 ID。',
    args.tone ? `风格：${args.tone}` : '',
    args.characters ? `出场角色：${args.characters}` : '',
    '',
    '要求：',
    '1. 优先用 compile_vns 一次性写出 .vns 并编译成场景；若编译报错，按 diagnostics 修正后重试。',
    '2. 场景必须有明确的起点与结束（EndNode），每个分支都要能走到结束。',
    '3. 角色台词使用角色库中的 ID/显示名；旁白不需要 speakerSlot。',
    '4. 完成后调用 lint_scene，确认 errorCount=0，并把仍存在的 warning 解释清楚。',
  ].filter(Boolean).join('\n'))

  add('continue_scene', {
    title: '续写场景',
    description: '读取现有场景结构，从指定节点继续写后续剧情，并保持连线与变量一致。',
    argsSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      nodeId: z.string().optional().describe('从哪个节点之后续写；省略时从场景末尾续写'),
      direction: z.string().optional().describe('续写方向或要求'),
    },
  }, async (args, summary) => {
    const sceneId = await requireScene(context, args.sceneId)
    const graph = await getGraph(context, sceneId)
    const variables = await sceneVariables(context, sceneId)
    const summaryGraph = summarizeGraph(graph, 120)
    return [
      buildProjectPrompt(summary),
      '',
      `场景 "${sceneId}" 当前结构：`,
      JSON.stringify(summaryGraph, null, 2),
      `已使用变量：${variables.join(', ') || '(无)'}`,
      args.nodeId ? `续写起点：节点 ${args.nodeId} 之后` : '续写起点：场景末尾（没有后继连线的节点）',
      args.direction ? `续写要求：${args.direction}` : '',
      '',
      '要求：先读取目标节点的 data 与输出端口，再用 create_dialogue_node / create_choice_node / create_event_node /',
      'connect_nodes 增量续写，不要整体覆盖已有节点；最后调用 lint_scene 校验。',
    ].filter(Boolean).join('\n')
  })

  add('review_scene', {
    title: '审查场景',
    description: '对场景做结构、节奏、分支与变量一致性审查，并给出可直接执行的修复建议。',
    argsSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      focus: z.string().optional().describe('重点关注：节奏/分支/变量/角色一致性/资源缺失'),
    },
  }, async (args, summary) => {
    const sceneId = await requireScene(context, args.sceneId)
    const graph = await getGraph(context, sceneId)
    let lint = null
    try {
      const lintModule = require('../../Visunovia.Editor/src/graph/sceneLint.mjs')
      const [characters, scenes] = await Promise.all([
        callBackend(context, 'GET', '/mcp/characters').catch(() => ({ characters: [] })),
        listSceneEntries(context),
      ])
      lint = lintModule.lintScene({ id: sceneId, nodes: graph.nodes || [], connections: graphConnections(graph) }, {
        characters: (characters?.characters || []).map((character) => character.id),
        sceneIds: scenes.map((scene) => scene.id),
      })
    } catch { /* 缺少共享模块时只做结构摘要 */ }
    return [
      buildProjectPrompt(summary),
      '',
      `请审查场景 "${sceneId}"。`,
      `结构摘要：\n${JSON.stringify(summarizeGraph(graph, 200), null, 2)}`,
      lint ? `结构检查问题：\n${JSON.stringify(lint, null, 2)}` : '',
      args.focus ? `重点关注：${args.focus}` : '',
      '',
      '输出格式：',
      '1. 阻断性问题（必须修，附节点 ID 与修复工具调用建议）；',
      '2. 体验问题（分支密度、选项可读性、节奏、重复台词）；',
      '3. 可选优化；',
      '4. 如确认要修，直接调用 apply_scene_patch 或对应 create/connect 工具落地，并在修改后重新 lint。',
    ].filter(Boolean).join('\n')
  })

  add('plan_branch', {
    title: '设计分支',
    description: '在指定节点处设计一组有代价、有回收的选择分支，并落地为 ChoiceNode/条件节点。',
    argsSchema: {
      sceneId: z.string().min(1).describe('场景 ID'),
      nodeId: z.string().optional().describe('分支插入位置的前置节点'),
      goal: z.string().optional().describe('分支想达成的叙事/玩法目标'),
    },
  }, async (args, summary) => {
    const sceneId = await requireScene(context, args.sceneId)
    const graph = await getGraph(context, sceneId)
    const variables = await sceneVariables(context, sceneId)
    return [
      buildProjectPrompt(summary),
      '',
      `场景 "${sceneId}" 结构：\n${JSON.stringify(summarizeGraph(graph, 160), null, 2)}`,
      `现有变量：${variables.join(', ') || '(无)'}`,
      args.nodeId ? `分支插入点：节点 ${args.nodeId} 之后` : '分支插入点：场景中适合扩展的对话节点（请自行选择）',
      args.goal ? `分支目标：${args.goal}` : '',
      '',
      '要求：',
      '1. 给出 2-4 个选项，每个选项有明确代价与后续回收；',
      '2. 使用 create_choice_node 创建，选项 connectTo 指向真实节点；',
      '3. 需要条件时用 create_branch_node 或 create_logic_node(conditional)；',
      '4. 不要产生不可达节点，完成后 lint_scene。',
    ].filter(Boolean).join('\n')
  })

  return names
}

module.exports = {
  registerVisunoviaResources,
  registerVisunoviaPrompts,
  readProjectSummary,
  summarizeGraph,
  nodePreview,
}
