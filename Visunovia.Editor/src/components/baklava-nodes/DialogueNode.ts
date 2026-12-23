import { defineNode, NodeInterface } from '@baklavajs/core'
import { SelectInterface, TextInputInterface } from '@baklavajs/renderer-vue'
import { tSync } from '@/services/translationService'
import { AssetSelectInterface } from '@/components/baklava-interfaces/AssetSelectInterface'
import {
  ARROW_SYMBOL,
  createExecInPort,
  createExecOutPort,
  setNodeI18nTitle,
} from './BaseNode'

const speakerSlotOptions = [
  { value: '', text: tSync('dialogue.speakerSlot.none', 'No Speaker') },
  ...[1, 2, 3, 4, 5, 6].map((slot) => ({
    value: String(slot),
    text: `${tSync('characterControl.slot', 'Character Slot')} ${slot}`,
  })),
  { value: 'all', text: tSync('dialogue.speakerSlot.all', 'All Members') },
]

function createVoiceInput(slot: number) {
  return () => new AssetSelectInterface(`${tSync('resourceTypes.voice', 'Voice')} ${slot}`, '', 'voice', { voiceCharacterIdInputKey: 'unmanagedCharacter' })
}

export const NODE_COLOR = '#2196F3'

export default defineNode({
  type: 'DialogueNode',
  title: 'Dialogue',
  inputs: {
    execIn: createExecInPort(ARROW_SYMBOL),
    speakerSlot: () => new SelectInterface(tSync('dialogue.speakerSlot', 'Speaker Slot'), '', speakerSlotOptions),
    speakerEmotion: () => new TextInputInterface(tSync('dialogue.speakerEmotion', '表情（差分）'), ''),
    unmanagedCharacter: () => new TextInputInterface(tSync('characterControl.unmanagedCharacter', 'Slot 6 Character Name'), '').setHidden(true),
    // VNS 的角色绑定要和其它输入一起参与保存、预览、复制及撤销快照。
    speakerCharacterId: () => new NodeInterface<string | undefined>('speakerCharacterId', undefined).setPort(false).setHidden(true),
    voiceCount: () => new SelectInterface(tSync('dialogue.voiceCount', 'Voice Count'), '0', [0, 1, 2, 3, 4, 5].map(count => ({ value: String(count), text: String(count) }))),
    voice1: createVoiceInput(1),
    voice2: createVoiceInput(2),
    voice3: createVoiceInput(3),
    voice4: createVoiceInput(4),
    voice5: createVoiceInput(5),
    text: () => new TextInputInterface(tSync('props.text', 'Text'), ''),
    textKey: () => new TextInputInterface(tSync('props.localizationKey', 'Localization Key'), ''),
    speakerKey: () => new TextInputInterface(tSync('dialogue.speakerKey', 'Speaker Localization Key'), ''),
  },
  outputs: {
    execOut: createExecOutPort(ARROW_SYMBOL),
  },
  onCreate() {
    // 字段可见性由 nodePresentation 统一决定：说话槽位/文本常驻，
    // 语音、本地化键等收进「高级设置」。这样 voiceCount=0 时不会挂载
    // 5 个语音选择器（避免无谓的资源目录扫描与 800px 高的卡片）。
    setNodeI18nTitle(this, 'nodes.dialogue', 'Dialogue')
    const { speakerSlot, unmanagedCharacter, speakerCharacterId } = this.inputs
    // 作者手动指定槽位或槽 6 的姓名后，旧的动态绑定不能再覆盖新选择。
    for (const input of [speakerSlot, unmanagedCharacter]) {
      input.events.beforeSetValue.subscribe(this, value => {
        if (input.value !== value && speakerCharacterId.value) speakerCharacterId.value = undefined
      })
    }
  },
})
