/**
 * 兼容入口：自动布局的实现在 `nodeLayout.ts`。
 *
 * 画布组件历史上按 `@/graph/autoLayout` 引用，这里保留同名导出，
 * 避免两套布局算法并存导致行为不一致。
 */
export { computeLayeredLayout, formatSceneGraphLayout } from './nodeLayout'
export type {
  LayoutConnectionInput as LayoutConnection,
  LayoutNodeInput as LayoutNode,
  LayeredLayoutOptions as LayoutOptions,
  LayoutNodeSize as LayoutSize,
} from './nodeLayout'
