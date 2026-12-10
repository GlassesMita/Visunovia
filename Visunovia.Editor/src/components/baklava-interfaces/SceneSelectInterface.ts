import { NodeInterface } from '@baklavajs/core'
import { defineComponent, h, onBeforeUnmount, onMounted, ref } from 'vue'
import NativeFreeSelect from '@/components/NativeFreeSelect.vue'
import { getCurrentProject, getProjectScenes, type SceneListItem } from '@/api/projectApi'

const SceneSelectComponent = defineComponent({
  name: 'SceneSelectInterfaceComponent',
  props: {
    intf: {
      type: Object,
      required: true,
    },
  },
  setup(props: any) {
    const scenes = ref<SceneListItem[]>([])
    const loading = ref(false)
    const error = ref('')

    async function loadScenes() {
      loading.value = true
      error.value = ''
      try {
        const currentProject = await getCurrentProject()
        scenes.value = currentProject.data?.projectPath
          ? await getProjectScenes(currentProject.data.projectPath)
          : []
      } catch (err) {
        scenes.value = []
        error.value = err instanceof Error ? err.message : '读取场景列表失败'
      } finally {
        loading.value = false
      }
    }

    function selectScene(sceneId: string) {
      if (typeof props.intf.setValue === 'function') {
        props.intf.setValue(sceneId)
      } else {
        props.intf.value = sceneId
      }
    }

    onMounted(() => {
      loadScenes()
      window.addEventListener('visunovia:project-changed', loadScenes)
      window.addEventListener('visunovia:scene-list-changed', loadScenes)
    })

    onBeforeUnmount(() => {
      window.removeEventListener('visunovia:project-changed', loadScenes)
      window.removeEventListener('visunovia:scene-list-changed', loadScenes)
    })

    return () => h('div', { class: 'vn-scene-select' }, [
      h(NativeFreeSelect, {
        modelValue: props.intf.value || '',
        options: [
          { value: '', label: loading.value ? '读取场景中...' : '请选择场景' },
          ...scenes.value.map(scene => ({ value: scene.id, label: scene.id })),
        ],
        disabled: loading.value,
        'onUpdate:modelValue': selectScene,
        onChange: selectScene,
      }),
      error.value ? h('div', { class: 'vn-scene-select-error' }, error.value) : null,
    ])
  },
})

export class SceneSelectInterface extends NodeInterface<string> {
  constructor(name: string, value = '') {
    super(name, value)
    this.setComponent(SceneSelectComponent)
  }
}