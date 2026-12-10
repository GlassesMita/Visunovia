import { createApp } from 'vue'
import { createPinia } from 'pinia'
import * as PIXI from 'pixi.js'
import App from './App.vue'
import router from './router'
import { initializeBackendBaseUrl } from './utils/backendUrl'
import { installEditorConsole } from './services/editorConsole'
import { useNodeGraphStore } from './stores/useNodeGraphStore'
import './style.css'
import './baklava/styles.css'
import './styles/stage-scope.css'
import './styles/skins/unity.css'
import './styles/skins/studio.css'

async function bootstrap() {
	await installEditorConsole()
	await initializeBackendBaseUrl()

	const app = createApp(App)
	app.config.globalProperties.$pixi = PIXI
	window.PIXI = PIXI

	const pinia = createPinia()
	app.use(pinia)
	// 暴露 Pinia 实例供 Playwright 测试读取 store 状态
	;(window as any).__pinia = pinia

	// DATA-2：登记未保存修改的卸载守卫（页面隐藏/关闭前冲刷自动保存）
	useNodeGraphStore(pinia).installUnloadGuard()

	app.use(router)

	app.mount('#app')
}

bootstrap()
