import { defineDynamicNode, NodeInterface } from '@baklavajs/core'
import { CheckboxInterface, TextInputInterface } from '@baklavajs/renderer-vue'
import { CHOICE_OPTION_LIMITS } from '@core'
import { tSync } from '@/services/translationService'
import {
  createExecBranchPort,
  createExecInPort,
  setNodeI18nTitle,
} from './BaseNode'

export const NODE_COLOR = '#C2185B'

/**
 * Choice 选项数量上限（推荐值，超过时显示警告但不阻止）
 * 供外部 Bound 组件调用以确定最大可安装选项数
 */
export const MAX_RECOMMENDED_OPTIONS = 3

/**
 * 动态端口的防御性硬上限：手改 JSON 写出 100000 这类异常值时不要把画布撑爆。
 * 作者可用的正常上限来自 Core 的 `CHOICE_OPTION_LIMITS.max`（与播放器、VNS 编译器同一常量）。
 */
const HARD_OPTION_CEILING = 64

/**
 * 读历史数据里已经声明过的最大选项序号。
 *
 * S-1：把上限统一到 Core 之后，不能因为「新上限」把旧工程里已经填好的选项
 * 直接删掉——BaklavaJS 的动态节点在 onUpdate 时移除接口会连带删除连线，
 * 这些数据就永久丢了。加载场景时 `restoreNodePropertiesSync` 会先把整份
 * properties 挂到 node.data，再逐个写接口，所以这里能提前看到 >上限 的选项。
 * 这类图保留全部端口（运行时会对超限图明确报错），新编辑的图则限制在上限内。
 */
function declaredLegacyOptionCount(data: Record<string, unknown> | undefined): number {
  if (!data) return 0
  let highest = 0
  for (const key of Object.keys(data)) {
    const match = /^(?:choiceText_(\d+)(?:Key)?|condition_(\d+))$/.exec(key)
    if (!match) continue
    const index = Number(match[1] ?? match[2])
    if (Number.isFinite(index)) highest = Math.max(highest, index)
  }
  return highest
}

export default defineDynamicNode({
  type: 'ChoiceNode',
  title: 'Choice',

  inputs: {
    execIn: createExecInPort(),

    /**
     * 选项数量控制器
     * 使用 TextInputInterface 而非 NumberInterface，因为 BaklavaJS 的 NumberInterface
     * 步长硬编码为 0.1，无法配置为整数增量。
     * TextInputInterface 接受用户输入字符串，内部解析为整数（向下取整）。
     * 默认值为 "2"。
     */
    optionCount: () => new TextInputInterface('Option Count', '2'),

    // N-3：条件不满足时整项隐藏（默认置灰显示，用作「还差什么」的提示）
    hideUnavailable: () => new CheckboxInterface(tSync('choice.hideUnavailable', '隐藏不可选项'), false),

    // N-3：限时选项（秒，0=不限时）；倒计时归零按 defaultOption 推进
    timeoutSeconds: () => new TextInputInterface(tSync('choice.timeout', '限时(秒，0=不限)'), '0'),

    // N-3：超时/无操作时选中的选项序号（1 起）
    defaultOption: () => new TextInputInterface(tSync('choice.defaultOption', '超时默认项'), '1'),
  },

  onCreate() {
    setNodeI18nTitle(this, 'nodes.choice', 'Choice')
  },

  /**
   * 动态更新节点的输入输出端口配置
   * 根据 optionCount 属性生成对应数量的选项：
   *   每个选项包含一个 TextInputInterface（选项文本）和一个 execOut 端口
   *
   * @param params - 当前节点属性快照，至少包含 optionCount 字段
   * @returns 动态生成的 inputs 与 outputs 端口映射
   */
  onUpdate({ optionCount }) {
    // 解析 optionCount 为正整数：
    // - 支持字符串或数字，Math.floor 向下取整（2.5 → 2）
    // - 0 / 非数字回退到 fallback（2），与 Core 的 parseNodeCount / 播放器一致；
    //   负数同样回退，1 是合法下限
    const parsed = Math.floor(Number(optionCount))
    const requested = Number.isFinite(parsed) && parsed >= 1
      ? parsed
      : CHOICE_OPTION_LIMITS.fallback

    // 已有 >上限 的历史数据：保留全部选项，绝不因为上限删除用户数据。
    // 运行时会返回明确 error，而不是像旧版那样悄悄只执行前 N 个。
    const legacy = declaredLegacyOptionCount((this as unknown as { data?: Record<string, unknown> }).data)
    const preserveLegacy = requested > CHOICE_OPTION_LIMITS.max && legacy > CHOICE_OPTION_LIMITS.max
    const count = preserveLegacy
      ? Math.min(HARD_OPTION_CEILING, Math.max(requested, legacy))
      : Math.min(CHOICE_OPTION_LIMITS.max, requested)

    // 用户把数量改到上限之外、且没有历史超限数据：把输入框写回实际数量，
    // 避免「输入框显示 12、实际只有 8 个端口、保存成 12」的再次漂移。
    if (!preserveLegacy && count !== requested && this.inputs?.optionCount) {
      this.inputs.optionCount.value = String(count)
    }

    const inputs: Record<string, () => NodeInterface<any>> = {}
    const outputs: Record<string, () => NodeInterface<any>> = {}

    // 生成指定数量的选项
    for (let i = 1; i <= count; i++) {
      // 每个选项对应一个 TextInput（选项文本）和一个 execOut 端口
      inputs[`choiceText_${i}`] = () =>
        new TextInputInterface(`${tSync('choice.option', 'Option')} ${i}`, '')

      inputs[`choiceText_${i}Key`] = () =>
        new TextInputInterface(`${tSync('props.localizationKey', 'Localization Key')} ${i}`, '')

      // N-3：每个选项的可选条件（与 BranchNode 同一套表达式，留空=始终可选）
      inputs[`condition_${i}`] = () =>
        new TextInputInterface(`${tSync('choice.condition', 'Condition')} ${i}`, '')

      // 输出端口带序号标签：连线时能一眼看出走的是第几个选项
      outputs[`execOut_${i}`] = createExecBranchPort(`${tSync('choice.option', '选项')} ${i}`)
    }

    return { inputs, outputs }
  },
})
