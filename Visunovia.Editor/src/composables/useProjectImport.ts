import { ref, onMounted } from 'vue'
import { parseProjectFromUrl, importProject, clearUrlParams, type ProjectParseResult, type SceneInfo } from '@/api/projectApi'
import { useNodeOperations } from './useNodeOperations'
import { useEditorStore } from '@/stores/useEditorStore'
import { useNodeGraphStore } from '@/stores/useNodeGraphStore'
import { useCharacterStore } from '@/stores/useCharacterStore'

export function useProjectImport() {
  const nodeOperations = useNodeOperations()
  const editorStore = useEditorStore()
  const nodeGraphStore = useNodeGraphStore()
  const characterStore = useCharacterStore()

  const isLoading = ref(false)
  const error = ref<string | null>(null)
  const projectScenes = ref<SceneInfo[]>([])
  const currentProjectPath = ref<string | null>(null)
  const importedSceneId = ref<string | null>(null)

  /**
   * 从 URL 参数导入项目
   */
  async function importFromUrl(): Promise<boolean> {
    const projectPath = parseProjectFromUrl()
    if (!projectPath) {
      return false
    }

    return await importProjectPath(projectPath)
  }

  /**
   * 从项目路径导入
   */
  async function importProjectPath(projectPath: string): Promise<boolean> {
    isLoading.value = true
    error.value = null
    projectScenes.value = []
    currentProjectPath.value = projectPath

    try {
      const result: ProjectParseResult = await importProject(projectPath)
      projectScenes.value = result.scenes

      await characterStore.refreshFromAssets()

      if (result.scenes.length === 0) {
        error.value = '未找到任何剧本文件'
        return false
      }

      // 优先打开项目入口，兼容没有入口字段的旧后端。
      const firstScene = result.scenes.find(scene => scene.id === result.entryScene) ?? result.scenes[0]
      if (firstScene && firstScene.content) {
        await loadSceneContent(firstScene)
        importedSceneId.value = firstScene.id
        clearUrlParams()
        return true
      }

      error.value = `场景 ${firstScene?.id ?? ''} 内容为空或无法读取`
      return false
    } catch (e: any) {
      error.value = e?.response?.data?.error
        || e?.response?.data?.message
        || (e instanceof Error ? e.message : '项目导入失败')
      console.error('[useProjectImport] Import failed:', e)
      return false
    } finally {
      isLoading.value = false
    }
  }

  /**
   * 加载指定场景的内容
   */
  async function loadScene(sceneInfo: SceneInfo): Promise<boolean> {
    isLoading.value = true
    error.value = null

    try {
      await loadSceneContent(sceneInfo)
      importedSceneId.value = sceneInfo.id
      return true
    } catch (e) {
      error.value = e instanceof Error ? e.message : '加载场景失败'
      return false
    } finally {
      isLoading.value = false
    }
  }

  /**
   * 将场景内容转换为蓝图并加载到编辑器
   */
  async function loadSceneContent(sceneInfo: SceneInfo): Promise<void> {
    const loaded = await nodeOperations.loadSceneGraph(sceneInfo.id)
    // loaded=false 可能是被更新的加载请求取代（竞态保护），不视为错误
    if (!loaded && nodeGraphStore.currentSceneId !== sceneInfo.id) {
      throw new Error(`无法加载场景图: ${sceneInfo.id}`)
    }
    editorStore.currentFileName = `${sceneInfo.id}.lor`
    nodeGraphStore.markClean()
  }

  /**
   * 清除导入状态
   */
  function clearImportState(): void {
    isLoading.value = false
    error.value = null
    projectScenes.value = []
    currentProjectPath.value = null
    importedSceneId.value = null
  }

  return {
    isLoading,
    error,
    projectScenes,
    currentProjectPath,
    importedSceneId,
    importFromUrl,
    importProjectPath,
    loadScene,
    clearImportState,
  }
}

