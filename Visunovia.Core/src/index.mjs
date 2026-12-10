// Visunovia Core 公共入口。
//
// 编辑器（Visunovia.Editor）与播放器（Visunovia.Player）都只从这里取核心能力：
//   - schema:     节点类型、端口、数量上限
//   - expression: 条件表达式求值
//   - graph:      场景图规范化 / 静态校验
//   - runtime:    GameRuntime / SceneRunner / 角色控制
//   - theme:      主题包 token 契约 / 校验 / 继承解析 / CSS 渲染
//
// 本包保持纯 ESM、零第三方依赖、零宿主 API。

export * from './schema.mjs'
export * from './expression.mjs'
export * from './graph.mjs'
export * from './runtime.mjs'
export * from './theme.mjs'
export * from './themePacks.mjs'
