<template>
  <main class="stage-editor">
    <header class="stage-toolbar">
      <div><p class="eyebrow">项目主题 / UI</p><h1>舞台编辑器</h1></div>
      <nav class="mode-tabs" aria-label="主题编辑模式">
        <button :class="{ active: mode === 'visual' }" type="button" @click="mode = 'visual'">可视化</button>
        <button :class="{ active: mode === 'menus' }" type="button" @click="mode = 'menus'">标题与剧终</button>
        <button :class="{ active: mode === 'gallery' }" type="button" @click="mode = 'gallery'">画廊</button>
        <button :class="{ active: mode === 'css' }" type="button" @click="mode = 'css'">CSS</button>
        <button :class="{ active: mode === 'js' }" type="button" @click="mode = 'js'">JavaScript</button>
      </nav>
      <div class="toolbar-actions">
        <button v-if="mode !== 'gallery'" class="secondary-action" type="button" @click="resetTheme">恢复默认</button>
        <button class="primary-action" type="button" :disabled="isSaving || !isLoaded" @click="saveTheme">
          {{ isSaving ? '保存中' : mode === 'gallery' ? '保存画廊' : '保存主题' }}
        </button>
      </div>
    </header>

    <section v-if="mode === 'visual'" class="stage-workspace">
      <aside class="theme-controls">
        <h2>舞台主题包</h2>
        <div class="stage-pack-row">
          <button
            v-for="pack in stagePackOptions"
            :key="pack.id"
            class="stage-pack-chip"
            type="button"
            :title="pack.description"
            :disabled="!isLoaded || isSaving"
            :aria-pressed="activePresetId === pack.id"
            @click="applyStagePackPreset(pack.id)"
          >
            <span class="stage-pack-swatch" :style="presetSwatch(pack.stage?.tokens)" aria-hidden="true"></span>
            {{ pack.name }}
          </button>
        </div>
        <p class="advanced-note">选择预设会替换当前舞台 CSS。可继续调整，再保存到项目。</p>

        <h2>基础样式</h2>
        <label>
          舞台背景<input :value="settings.stageBackground" type="color" @input="updateStyle('stageBackground', $event)" />
        </label>
        <label>
          对话框背景<input :value="settings.dialogueBackground" type="color" @input="updateStyle('dialogueBackground', $event)" />
        </label>
        <label>
          主要文字<input :value="settings.textColor" type="color" @input="updateStyle('textColor', $event)" />
        </label>
        <label>
          强调色<input :value="settings.accentColor" type="color" @input="updateStyle('accentColor', $event)" />
        </label>
        <label>
          对话框圆角<input :value="settings.dialogueRadius" type="range" min="0" max="32" @input="updateStyle('dialogueRadius', $event)" />
          <output>{{ settings.dialogueRadius }} px</output>
        </label>
        <label>
          对话框不透明度<input :value="settings.dialogueOpacity" type="range" min="0" max="100" @input="updateStyle('dialogueOpacity', $event)" />
          <output>{{ settings.dialogueOpacity }}%</output>
        </label>
        <p class="advanced-note">资源以 <code>UI/</code> 为根：<code>url("Images/Cursor.cur")</code>。</p>
      </aside>
      <section class="stage-canvas player-stage vn-stage" data-vn-scope="stage" :class="previewThemeClass" aria-label="16:9 舞台预览">
        <component :is="'style'">{{ previewCss }}</component>
        <div class="safe-area" aria-hidden="true"></div>
        <div class="choice-preview vn-choices" aria-label="示例选项">
          <button class="vn-choice" type="button" @click="dialogueSample = '我会先去确认路况。'">前往车站</button>
          <button class="vn-choice" type="button" @click="dialogueSample = '那就在这里等天亮。'">留在原地</button>
        </div>
        <article class="dialogue-preview vn-dialogue vn-dialogue-window">
          <p class="speaker vn-namebox" data-role="执行经理"><span class="vn-namebox-bg" aria-hidden="true"></span><span class="vn-namebox-label">星野</span></p>
          <p class="dialogue-text vn-dialogue-text">{{ dialogueSample }}</p>
          <div class="quick-menu-preview vn-quick-menu" aria-hidden="true">
            <span class="vn-quick-button">历史</span>
            <span class="vn-quick-button">自动</span>
            <span class="vn-quick-button">存档</span>
          </div>
        </article>
      </section>
    </section>

    <section v-else-if="mode === 'menus'" class="stage-workspace">
      <aside class="theme-controls menu-controls">
        <label><span>使用自定义菜单</span><input v-model="useMenuLayout" type="checkbox" /></label>
        <div class="mode-tabs" aria-label="菜单预览">
          <button :class="{ active: menuScreen === 'title' }" type="button" @click="menuScreen = 'title'">标题</button>
          <button :class="{ active: menuScreen === 'ending' }" type="button" @click="menuScreen = 'ending'">剧终</button>
        </div>
        <fieldset :disabled="!useMenuLayout">
          <legend>配色</legend>
          <label>背景色<input v-model="menuLayout.palette.background" type="color" /></label>
          <label>文字色<input v-model="menuLayout.palette.text" type="color" /></label>
          <label>按钮强调色<input v-model="menuLayout.palette.accent" type="color" /></label>
        </fieldset>
        <fieldset v-if="menuScreen === 'title'" :disabled="!useMenuLayout">
          <legend>标题与按钮</legend>
          <label>标题<input v-model="menuLayout.title.heading" type="text" maxlength="120" placeholder="项目名称" /></label>
          <label>副标题<input v-model="menuLayout.title.subtitle" type="text" maxlength="180" placeholder="版本号" /></label>
          <label>对齐<select v-model="menuLayout.title.align"><option value="left">左</option><option value="center">中</option><option value="right">右</option></select></label>
          <label>垂直位置<select v-model="menuLayout.title.position"><option value="top">顶端</option><option value="center">居中</option><option value="bottom">底部</option></select></label>
          <div v-for="action in PLAYER_TITLE_ACTIONS" :key="action" class="menu-action-settings">
            <label>
              <input v-model="menuLayout.buttons[action].visible" type="checkbox" :disabled="action === 'start'" />
              <span>{{ menuActionLabels[action] }}</span>
            </label>
            <input
              v-model="menuLayout.buttons[action].label"
              type="text"
              maxlength="80"
              :aria-label="`${menuActionLabels[action]}按钮文案`"
              :placeholder="menuActionLabels[action]"
            />
          </div>
        </fieldset>
        <fieldset v-else :disabled="!useMenuLayout">
          <legend>剧终画面</legend>
          <label>标题<input v-model="menuLayout.ending.heading" type="text" maxlength="120" placeholder="剧终" /></label>
          <label>返回按钮<input v-model="menuLayout.ending.returnLabel" type="text" maxlength="80" placeholder="返回标题" /></label>
          <label>退出按钮<input v-model="menuLayout.ending.quitLabel" type="text" maxlength="80" placeholder="退出" /></label>
          <label>显示退出按钮<input v-model="menuLayout.ending.showQuit" type="checkbox" /></label>
        </fieldset>
      </aside>
      <section
        class="stage-canvas menu-canvas"
        :style="menuPreviewStyle"
        :data-align="menuScreen === 'title' && useMenuLayout ? menuLayout.title.align : 'center'"
        :data-position="menuScreen === 'title' && useMenuLayout ? menuLayout.title.position : 'center'"
        :aria-label="menuScreen === 'title' ? '标题画面预览' : '剧终画面预览'"
      >
        <template v-if="menuScreen === 'title'">
          <h2>{{ useMenuLayout && menuLayout.title.heading || projectName }}</h2>
          <p>{{ useMenuLayout && menuLayout.title.subtitle || '项目版本号' }}</p>
          <div class="menu-preview-buttons">
            <span v-for="action in menuPreviewActions" :key="action">{{ useMenuLayout && menuLayout.buttons[action].label || menuActionLabels[action] }}</span>
          </div>
        </template>
        <template v-else>
          <h2>{{ useMenuLayout && menuLayout.ending.heading || '剧终' }}</h2>
          <p>{{ projectName }}</p>
          <div class="menu-preview-buttons">
            <span>{{ useMenuLayout && menuLayout.ending.returnLabel || '返回标题' }}</span>
            <span v-if="!useMenuLayout || menuLayout.ending.showQuit">{{ useMenuLayout && menuLayout.ending.quitLabel || '退出' }}</span>
          </div>
        </template>
      </section>
    </section>

    <section v-else-if="mode === 'gallery'" class="source-workspace gallery-workspace">
      <div class="gallery-toolbar">
        <h2>画廊图片</h2>
        <button type="button" :disabled="!isLoaded" @click="addGalleryEntry">添加图片</button>
      </div>
      <p class="advanced-note">填写持久变量作为解锁条件。留空时，玩家打开画廊即可查看该图片。</p>
      <p v-if="!gallery.length">添加图片后，标题画面会提供画廊入口。</p>
      <div class="gallery-entries">
        <article v-for="entry in gallery" :key="entry.id" class="gallery-entry">
          <img v-if="entry.image.startsWith('Assets/')" :src="resolveAssetUrl(entry.image, 'Backgrounds')" :alt="entry.title || '画廊图片'" />
          <label>名称<input v-model="entry.title" type="text" maxlength="120" /></label>
          <label>图片路径<input v-model.trim="entry.image" type="text" placeholder="Assets/Backgrounds/image.png" /></label>
          <button type="button" @click="browseGalleryImage(entry.id)">选择项目图片</button>
          <label>解锁变量<input v-model.trim="entry.unlockKey" type="text" maxlength="120" placeholder="留空时直接显示" /></label>
          <button type="button" @click="gallery = gallery.filter(item => item.id !== entry.id)">移除</button>
        </article>
      </div>
      <ResourcePickerModal
        :visible="Boolean(galleryPickerId)"
        resource-type="image"
        :files="galleryFiles"
        @confirm="selectGalleryImage"
        @cancel="galleryPickerId = ''"
      />
    </section>

    <section v-else class="source-workspace">
      <div class="source-heading"><h2>{{ mode === 'css' ? 'theme.css' : 'dialogue.js' }}</h2><p v-if="mode === 'css'">资源路径相对于 <code>UI/</code>，例如 <code>url("Images/Cursor.cur")</code>。</p><p v-else>主题脚本使用 Player 的界面脚本沙箱。预览会应用 <code>visunoviaUI.setThemeClass(name)</code> 设置的 CSS 类。</p></div>
      <ThemeSourceEditor v-if="mode === 'css'" v-model="cssSource" language="css" label="主题 CSS 源码" />
      <ThemeSourceEditor v-else v-model="jsSource" language="javascript" label="主题 JavaScript 源码" />
    </section>
    <p v-if="previewScriptError" class="status-message error" role="status">{{ previewScriptError }}</p>
    <p v-else-if="message" class="status-message" :class="{ error: isError }" role="status">{{ message }}</p>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import ThemeSourceEditor from '@/components/ThemeSourceEditor.vue'
import ResourcePickerModal from '@/components/modals/ResourcePickerModal.vue'
import { getCurrentProject, getProjectFolderTree, getProjectTheme, getProjectThemeResource, saveProjectGallery, saveProjectTheme, type FolderNode, type PlayerGalleryEntry } from '@/api/projectApi'
import { normalizePlayerUiLayout, PLAYER_TITLE_ACTIONS, type PlayerTitleAction } from '@core'
import { buildStageThemeCss, setStagePack, stagePacks } from '@/theme'
import { resolveAssetUrl, toAssetPath } from '@/utils/assetPaths'
import { createLegacyPlayerThemeScript } from '../../../Visunovia.Shared/playerInterfaceRuntime'

type Mode = 'visual' | 'menus' | 'gallery' | 'css' | 'js'
const mode = ref<Mode>('visual')
const stagePackOptions = computed(() => stagePacks.value)
const defaultSettings = { stageBackground: '#17212b', dialogueBackground: '#101820', textColor: '#f1f5f9', accentColor: '#7dd3fc', dialogueRadius: 12, dialogueOpacity: 92 }
const styleVariables = {
  stageBackground: '--vn-stage-background',
  dialogueBackground: '--vn-dialogue-background',
  textColor: '--vn-dialogue-text',
  accentColor: '--vn-dialogue-accent',
  dialogueRadius: '--vn-dialogue-radius',
  dialogueOpacity: '--vn-dialogue-opacity',
}
const cssSource = ref(createThemeCss())
const jsSource = ref('')
const settings = computed(() => readStyleSettings(cssSource.value))
const activePresetId = computed(() => cssSource.value.match(/^\/\* Visunovia stage preset: ([a-z0-9-]+) \*\//)?.[1])
const previewCss = ref('')
const previewThemeClass = ref('theme-default')
const previewScriptError = ref('')
const dialogueSample = ref('末班车已经离站。接下来去哪儿？')
const isLoaded = ref(false)
const isSaving = ref(false)
const isError = ref(false)
const message = ref('')
const projectRoot = ref('')
const projectName = ref('游戏标题')
let projectVersion = ''
const menuScreen = ref<'title' | 'ending'>('title')
const menuLayout = ref(normalizePlayerUiLayout({})!)
const useMenuLayout = ref(false)
const menuActionLabels: Record<PlayerTitleAction, string> = { start: '开始游戏', load: '读取进度', settings: '设置', gallery: '画廊', about: '关于', quit: '退出' }
const gallery = ref<PlayerGalleryEntry[]>([])
const galleryPickerId = ref('')
const galleryFiles = ref<Array<{ name: string; path: string }>>([])
const menuPreviewActions = computed(() => PLAYER_TITLE_ACTIONS.filter(
  action => (action !== 'gallery' || gallery.value.length > 0) && (!useMenuLayout.value || menuLayout.value.buttons[action].visible),
))
const menuPreviewStyle = computed(() => {
  if (!useMenuLayout.value) return {}
  const { background, text, accent } = menuLayout.value.palette
  return { '--menu-preview-bg': background, '--menu-preview-text': text, '--menu-preview-accent': accent }
})

watch(cssSource, async (css, _previousCss, onCleanup) => {
  let current = true
  onCleanup(() => { current = false })
  const scopedCss = toStagePreviewCss(css)
  previewCss.value = scopedCss
  if (/url\(/i.test(css)) {
    const resolved = await resolvePreviewCss(scopedCss)
    if (current) previewCss.value = resolved
  }
}, { immediate: true })
watch(jsSource, (source, _previousSource, onCleanup) => {
  previewThemeClass.value = 'theme-default'
  previewScriptError.value = ''
  if (!source.trim()) return

  let current = true
  const script = createLegacyPlayerThemeScript(source, {
    screen: 'stage', title: projectName.value, version: projectVersion, booted: true,
  }, ({ className }) => {
    if (!current) return
    previewThemeClass.value = className || 'theme-default'
  }, (error) => {
    if (!current) return
    const errors = {
      unavailable: '无法启动主题脚本预览。',
      runtime: '主题脚本运行失败。',
      timeout: '主题脚本执行超时，预览已中止。',
    }
    previewScriptError.value = errors[error]
  })
  onCleanup(() => {
    current = false
    script.dispose()
  })
})

onMounted(async () => {
  try {
    const theme = await getProjectTheme()
    cssSource.value = theme?.css.content || createThemeCss()
    projectRoot.value = theme?.projectPath || ''
    const existingLayout = normalizePlayerUiLayout(theme?.layout)
    if (existingLayout) menuLayout.value = existingLayout
    useMenuLayout.value = Boolean(existingLayout)
    gallery.value = theme?.gallery || []
    const project = await getCurrentProject().catch(() => null)
    projectName.value = project?.data?.projectName || projectName.value
    projectVersion = project?.data?.version || ''
    jsSource.value = theme?.js.content || ''
    isLoaded.value = true
  } catch (error) { showError(error, '无法读取项目主题') }
})

function presetSwatch(tokens: Record<string, string> = {}) {
  return { backgroundColor: tokens.background, borderColor: tokens['dialogue-border'], color: tokens['dialogue-accent'] }
}

function declarationPattern(variable: string) {
  return new RegExp(`(^|[;\\s])(${variable}\\s*:\\s*)([^;}]+)`)
}

function readStyleSettings(css: string) {
  const result = { ...defaultSettings }
  const read = (key: keyof typeof styleVariables, fallback?: string) => {
    const declaration = css.match(declarationPattern(styleVariables[key]))?.[3]?.trim()
    return declaration || (fallback ? css.match(declarationPattern(fallback))?.[3]?.trim() : '') || ''
  }
  const colors = {
    stageBackground: read('stageBackground'),
    dialogueBackground: read('dialogueBackground', '--vn-stage-dialogue-bg'),
    textColor: read('textColor', '--vn-stage-text'),
    accentColor: read('accentColor', '--vn-stage-dialogue-accent'),
  }
  for (const key of Object.keys(colors) as (keyof typeof colors)[]) {
    const value = colors[key]
    if (/^#[0-9a-f]{6}$/i.test(value)) result[key] = value.toLowerCase()
    if (/^#[0-9a-f]{3}$/i.test(value)) result[key] = value.toLowerCase().replace(/[0-9a-f]/g, digit => digit.repeat(2))
    const rgb = value.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*[,)]/i)
    if (rgb) result[key] = `#${rgb.slice(1).map(channel => Math.min(255, Number(channel)).toString(16).padStart(2, '0')).join('')}`
  }
  const radius = Number.parseFloat(read('dialogueRadius', '--vn-stage-dialogue-radius'))
  if (Number.isFinite(radius)) result.dialogueRadius = radius
  const opacity = read('dialogueOpacity', '--vn-stage-dialogue-opacity')
  const amount = Number.parseFloat(opacity)
  if (Number.isFinite(amount)) result.dialogueOpacity = opacity.endsWith('%') ? amount : amount * 100
  return result
}

function createThemeCss() {
  return `:root {
  --vn-stage-background: ${defaultSettings.stageBackground};
  --vn-dialogue-background: ${defaultSettings.dialogueBackground};
  --vn-dialogue-text: ${defaultSettings.textColor};
  --vn-dialogue-accent: ${defaultSettings.accentColor};
  --vn-dialogue-radius: ${defaultSettings.dialogueRadius}px;
  --vn-dialogue-opacity: ${defaultSettings.dialogueOpacity}%;
}

.player-stage { background: var(--vn-stage-background); }
.vn-dialogue, .vn-dialogue-window {
  background: color-mix(in srgb, var(--vn-dialogue-background) var(--vn-dialogue-opacity), transparent);
  color: var(--vn-dialogue-text);
  border-radius: var(--vn-dialogue-radius);
}
.vn-dialogue .speaker, .vn-namebox { color: var(--vn-dialogue-accent); }
`
}

function toStagePreviewCss(css: string) {
  const scoped = css.replace(/(?::root|\.(?:player-stage|vn-stage))(?![\w-])/g, ':scope')
  return `@scope (.stage-canvas) {\n${scoped}\n}`
}

async function resolvePreviewCss(css: string) {
  let resolved = css
  const references = [...css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)]
  for (const reference of references) {
    const resourcePath = reference[2].trim()
    if (!resourcePath || /^(data:|https?:|#)/i.test(resourcePath)) continue
    try {
      const resource = await getProjectThemeResource(resourcePath)
      resolved = resolved.replace(reference[0], `url("${resource.dataUrl}")`)
    } catch {
      // Missing assets remain unchanged in the source and preview.
    }
  }
  return resolved
}
function updateStyle(key: keyof typeof styleVariables, event: Event) {
  const input = event.target as HTMLInputElement
  const unit = key === 'dialogueRadius' ? 'px' : key === 'dialogueOpacity' ? '%' : ''
  const value = `${input.value}${unit}`
  const variable = styleVariables[key]
  const pattern = declarationPattern(variable)
  const css = cssSource.value
  if (pattern.test(css)) cssSource.value = css.replace(pattern, (_match, separator, name) => `${separator}${name}${value}`)
  else if (/:root\s*\{/.test(css)) cssSource.value = css.replace(/:root\s*\{/, `$&\n  ${variable}: ${value};`)
  else cssSource.value = `:root {\n  ${variable}: ${value};\n}\n\n${css}`
}

function applyStagePackPreset(id: string) {
  const pack = stagePackOptions.value.find((candidate) => candidate.id === id)
  if (!pack) return
  try {
    cssSource.value = buildStageThemeCss(id)
    isError.value = false
    message.value = `已应用「${pack.name}」，保存后写入项目。`
  } catch (error) {
    showError(error, '无法应用舞台主题包')
  }
}

function addGalleryEntry() {
  gallery.value.push({ id: `image-${crypto.randomUUID()}`, title: '', image: '', unlockKey: '' })
}

async function browseGalleryImage(id: string) {
  if (!projectRoot.value) return
  try {
    const tree = await getProjectFolderTree(projectRoot.value)
    const imageFiles: Array<{ name: string; path: string }> = []
    const scan = (node: FolderNode) => {
      if (node.isDirectory) node.children?.forEach(scan)
      else if (/\.(png|jpe?g|webp|avif|gif|bmp|svg)$/i.test(node.name)) {
        const path = toAssetPath(node.path)
        if (path.startsWith('Assets/')) imageFiles.push({ name: node.name, path })
      }
    }
    scan(tree)
    galleryFiles.value = imageFiles
    galleryPickerId.value = id
  } catch (error) {
    showError(error, '无法读取项目图片')
  }
}

function selectGalleryImage(path: string) {
  const entry = gallery.value.find(item => item.id === galleryPickerId.value)
  if (entry) entry.image = toAssetPath(path)
  galleryPickerId.value = ''
}

async function saveTheme() {
  isSaving.value = true
  message.value = ''
  const savingGallery = mode.value === 'gallery'
  try {
    if (savingGallery) await saveProjectGallery(gallery.value)
    else {
      await saveProjectTheme(cssSource.value, jsSource.value, {
        layout: useMenuLayout.value ? normalizePlayerUiLayout(menuLayout.value) : null,
      })
      if (activePresetId.value) void setStagePack(activePresetId.value).catch(() => {})
    }
    isError.value = false
    message.value = savingGallery ? '已保存项目画廊。' : '已保存项目主题。'
  } catch (error) {
    showError(error, '保存主题失败')
  } finally {
    isSaving.value = false
  }
}

function resetTheme() {
  if (mode.value === 'menus') {
    menuLayout.value = normalizePlayerUiLayout({})!
    useMenuLayout.value = false
  } else {
    cssSource.value = createThemeCss()
    jsSource.value = ''
  }
  message.value = ''
}
function showError(error: unknown, fallback: string) { isError.value = true; message.value = error instanceof Error ? error.message : fallback }
</script>

<style scoped>
.stage-editor { min-height: 100vh; background: var(--vn-bg); color: var(--vn-text); font-family: "Cascadia Code", "Microsoft YaHei UI", sans-serif; }
.stage-toolbar { min-height: 72px; padding: 12px 20px; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; border-bottom: 1px solid var(--vn-border); background: var(--vn-surface); box-sizing: border-box; } .eyebrow { margin: 0 0 2px; color: var(--vn-accent); font-size: 12px; } h1, h2 { margin: 0; } h1 { font-size: 20px; font-weight: 650; } h2 { font-size: 15px; } .mode-tabs { display: flex; gap: 2px; padding: 3px; background: var(--vn-control-bg); border: 1px solid var(--vn-border); border-radius: 0; } .mode-tabs button { border: 0; background: transparent; color: var(--vn-text-muted); } .mode-tabs button.active { background: var(--vn-selection); color: var(--vn-text); } .toolbar-actions { justify-self: end; display: flex; gap: 8px; } .secondary-action { background: transparent; color: var(--vn-text); } .primary-action { background: var(--vn-accent); border-color: var(--vn-accent); color: var(--md-sys-color-on-primary); } button:disabled { opacity: .55; cursor: wait; }
.stage-toolbar button, .stage-pack-chip {
  min-height: 34px;
  font: inherit;
  cursor: pointer;
}
.stage-toolbar button {
  padding: 0 14px;
  border: 1px solid var(--vn-border-strong);
  border-radius: 0;
}
.stage-workspace { min-height: calc(100vh - 72px); display: grid; grid-template-columns: 260px minmax(0, 1fr); } .theme-controls { padding: 20px; border-right: 1px solid var(--vn-border); background: var(--vn-bg-elevated); } .theme-controls h2 { margin-bottom: 20px; } label { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 8px; margin-bottom: 18px; color: var(--vn-text-muted); font-size: 13px; } input[type="color"] { width: 38px; height: 28px; padding: 0; border: 0; background: transparent; } input[type="range"] { grid-column: 1 / -1; width: 100%; accent-color: var(--vn-accent); } output { color: var(--vn-accent); font-size: 12px; } .advanced-note { margin-top: 32px; color: var(--vn-text-muted); font-size: 12px; line-height: 1.6; } code { color: var(--vn-text); }
.stage-pack-row { display: grid; gap: 6px; margin-top: -8px; }
.stage-pack-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 9px;
  text-align: start;
  font-size: 12px;
  color: var(--vn-text);
  background: var(--vn-surface);
  border: 1px solid var(--vn-border);
  border-radius: 0;
}
.stage-pack-chip:hover { background: var(--vn-surface-muted); }
.stage-pack-chip[aria-pressed="true"] { background: var(--vn-selection); border-color: var(--vn-focus-ring); }
.stage-pack-swatch {
  flex: 0 0 18px;
  height: 13px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  box-shadow: inset 0 -3px currentColor;
}
.stage-pack-row + .advanced-note { margin: 10px 0 24px; }
.stage-canvas {
  position: relative;
  display: flex;
  align-items: end;
  justify-content: center;
  aspect-ratio: 16 / 9;
  max-height: calc(100vh - 72px);
  margin: auto;
  width: min(100%, 1365px, calc((100vh - 72px) * 16 / 9));
  overflow: hidden;
  box-shadow: inset 0 0 0 1px var(--vn-border);
  container-type: inline-size;
}
.safe-area {
  position: absolute;
  inset: 6%;
  border: 1px dashed color-mix(in srgb, var(--vn-stage-text) 23%, transparent);
  pointer-events: none;
}
.choice-preview {
  position: absolute;
  top: 43%;
  inset-inline: 10%;
  display: grid;
  justify-items: center;
  gap: clamp(4px, 1.2cqi, 12px);
  transform: translateY(-50%);
}
.choice-preview :where(.vn-choice) {
  width: min(64%, 360px);
  min-height: 0;
  padding: clamp(3px, 1.2cqi, 12px) 10px;
  font-family: inherit;
  font-size: min(var(--vn-stage-font-size), 3.8cqi);
  text-align: center;
  cursor: pointer;
}
.dialogue-preview {
  position: relative;
  width: min(88%, 1100px);
  margin: 0 0 6%;
  padding: clamp(13px, 4cqi, 34px) clamp(10px, 3cqi, 30px) clamp(5px, 1.5cqi, 14px);
  box-sizing: border-box;
}
.dialogue-preview :where(.speaker) {
  position: absolute;
  inset-block-start: -0.85em;
  inset-inline-start: clamp(10px, 3cqi, 26px);
  margin: 0;
  padding: 0.25em 1em;
  font-size: min(17px, 4cqi);
  font-weight: 700;
  line-height: 1.2;
}
.dialogue-text {
  margin: 0;
  min-height: 2.4em;
  font-size: min(var(--vn-stage-font-size), 4cqi);
  line-height: 1.55;
}
.quick-menu-preview {
  display: flex;
  justify-content: flex-end;
  gap: clamp(2px, 1cqi, 6px);
  font-size: min(13px, 3.4cqi);
}
.quick-menu-preview :where(.vn-quick-button) { padding: 0.2em 0.75em; }
.menu-controls { overflow: auto; }
.menu-controls fieldset {
  display: grid;
  gap: 9px;
  margin: 16px 0;
  padding: 12px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
}
.menu-controls fieldset > label, .gallery-entry label { margin: 0; grid-template-columns: 1fr; }
.menu-controls input[type="text"], .menu-controls select, .gallery-entry input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 5px 7px;
  color: var(--vn-text);
  background: var(--vn-control-bg);
  border: 1px solid var(--vn-border);
  border-radius: 0;
}
.menu-action-settings { display: grid; gap: 3px; }
.menu-action-settings label { grid-template-columns: auto 1fr; margin: 0; }
.menu-canvas {
  display: flex;
  flex-direction: column;
  place-content: center;
  place-items: center;
  gap: .4em;
  box-sizing: border-box;
  padding: 7%;
  background: var(--menu-preview-bg, #281619);
  color: var(--menu-preview-text, #f6ecee);
}
.menu-canvas[data-align="left"] { align-items: flex-start; }
.menu-canvas[data-align="right"] { align-items: flex-end; text-align: right; }
.menu-canvas[data-position="top"] { justify-content: flex-start; }
.menu-canvas[data-position="bottom"] { justify-content: flex-end; }
.menu-canvas h2 { max-width: 100%; margin: 0; font-size: 7cqi; overflow-wrap: anywhere; }
.menu-canvas p { margin: 0; font-size: 2.5cqi; opacity: .75; }
.menu-preview-buttons { display: grid; gap: .55cqi; padding-top: 1cqi; }
.menu-preview-buttons span {
  min-width: 18cqi;
  padding: .55cqi 1.6cqi;
  border: 1px solid var(--menu-preview-accent, #d7a6ab);
  border-radius: 5px;
  font-size: clamp(9px, 2cqi, 18px);
  text-align: center;
}
.gallery-toolbar { display: flex; justify-content: space-between; align-items: center; }
.gallery-workspace .advanced-note { margin: 10px 0 18px; }
.gallery-entries { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; }
.gallery-entry {
  display: grid;
  gap: 10px;
  align-content: start;
  padding: 14px;
  border: 1px solid var(--vn-border);
  border-radius: 0;
  background: var(--vn-surface);
}
.gallery-entry img { width: 100%; aspect-ratio: 16 / 9; object-fit: contain; }
.gallery-workspace button {
  padding: 6px 12px;
  color: var(--vn-text);
  background: var(--vn-control-bg);
  border: 1px solid var(--vn-border);
  border-radius: 0;
  cursor: pointer;
}
.source-workspace { padding: 24px; } .source-heading { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 14px; } .source-heading p { margin: 0; color: var(--vn-text-muted); font-size: 13px; } .status-message { position: fixed; right: 20px; bottom: 20px; padding: 10px 14px; background: #1d8d5d; color: #ffffff; border-radius: 0; } .status-message.error { background: #b34a4a; }
@media (max-width: 760px) { .stage-toolbar { grid-template-columns: 1fr; gap: 10px; } .toolbar-actions { justify-self: start; } .stage-workspace { grid-template-columns: 1fr; } .theme-controls { border-right: 0; border-bottom: 1px solid var(--vn-border); } .stage-canvas { width: 100%; max-height: none; } .source-heading { display: block; } .source-heading p { margin-top: 8px; } }
</style>
