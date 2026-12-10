import type { AbstractNode, NodeInterface } from '@baklavajs/core'
import { AssetSelectInterface } from '@/components/baklava-interfaces/AssetSelectInterface'
import { SpriteSelectInterface } from '@/components/baklava-interfaces/SpriteSelectInterface'
import { RESOURCE_TYPE_EXTENSIONS, type ResourceType } from '@/stores/useResourceRegistry'
import type { ProjectAssetKind } from '@/utils/projectAssetDrag'
import { getFieldLevel, getVoiceCount } from './nodePresentation'

interface NodeAssetTarget {
  key: string
  input: NodeInterface<string> & { setValue?: (value: string) => void }
  kinds: readonly ProjectAssetKind[]
  storedPath: (path: string) => string | null
}

const resourceKinds: Partial<Record<ResourceType, ProjectAssetKind>> = {
  image: 'image', audio: 'audio', bgm: 'audio', voice: 'audio', video: 'video', font: 'font', data: 'text',
}

function getNodeAssetTarget(node: AbstractNode, key: string, input: NodeInterface<string>): NodeAssetTarget | null {
  if (input.port && input.connectionCount > 0) return null

  if (input instanceof AssetSelectInterface) {
    const firstUnusedVoice = node.type === 'DialogueNode' && key === 'voice1' && getVoiceCount(node) === 0
    if (!firstUnusedVoice && getFieldLevel(node, key, input) === 'hidden') return null

    const kinds: ProjectAssetKind[] = input.assetKind === 'background'
      ? key === 'moviePath' ? ['video'] : ['image', 'video']
      : ['audio']
    return { key, input, kinds, storedPath: path => input.pathForDroppedAsset(path) }
  }

  if (input instanceof SpriteSelectInterface && String(node.inputs.slot?.value) !== '6') {
    return { key, input, kinds: ['image'], storedPath: path => input.pathForDroppedAsset(path) }
  }

  if (node.type === 'ResourceNode' && key === 'resourcePath') {
    const resourceType = String(node.inputs.resourceType?.value ?? '') as ResourceType
    const kind = Object.hasOwn(resourceKinds, resourceType) ? resourceKinds[resourceType] : undefined
    if (!kind) return null
    const extensions = RESOURCE_TYPE_EXTENSIONS[resourceType]
    return {
      key, input, kinds: [kind],
      storedPath: path => extensions.includes(path.slice(path.lastIndexOf('.')).toLowerCase()) ? path : null,
    }
  }

  return null
}

export function getNodeAssetTargets(node: AbstractNode, inputId?: string): NodeAssetTarget[] {
  return Object.entries(node.inputs).flatMap(([key, input]) => {
    if (inputId && input.id !== inputId) return []
    const target = getNodeAssetTarget(node, key, input)
    return target ? [target] : []
  })
}
