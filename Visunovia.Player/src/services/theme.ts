// L3 · 服务层：自定义主题（UI/Theme/）。
import { ref } from 'vue'
import {
  createLegacyPlayerThemeScript,
  type LegacyPlayerThemeAction,
  type PlayerInterfaceScriptState,
} from '../../../Visunovia.Shared/playerInterfaceRuntime'

export const themeClass = ref('')

// 旧版 UI/Theme/theme.css 会被原样注入 <head>。浏览器对 <style> 里的
// @import / expression() / -moz-binding / javascript: 仍可能发起外部请求或
// 执行脚本，因此注入前做一次保守的字符串过滤：
//   - 删除整条 @import 规则；
//   - 中和 expression( / -moz-binding / javascript:；
//   - 保留普通 url(...)，旧主题引用本地图片/字体不能因此失效；
//   - data:text/html 的 url() 没有正常用途，直接拒绝整张样式表。
const LEGACY_DATA_HTML_URL = /url\s*\(\s*["']?\s*data\s*:\s*text\/html/i

/** 过滤旧版主题 CSS 中的外部导入与脚本执行面；纯函数，便于单元测试。 */
export function sanitizeLegacyCss(css: string): string {
  if (typeof css !== 'string' || !css) return ''
  if (LEGACY_DATA_HTML_URL.test(css)) return ''
  return css
    // 先去掉注释，避免 `expre/**/ssion(`、`@im/**/port` 之类的拆分绕过。
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@import\b[^;]*(?:;|$)/gi, '')
    .replace(/expression\s*\(/gi, 'blocked(')
    .replace(/-moz-binding/gi, '--blocked-binding')
    .replace(/javascript\s*:/gi, 'blocked:')
}

export class ThemeService {
  private script?: ReturnType<typeof createLegacyPlayerThemeScript>

  injectCss(css: string, resolveUrl?: (relativePath: string) => string): void {
    if (document.querySelector('style[data-visunovia-theme="css"]')) return
    let safeCss = sanitizeLegacyCss(css)
    if (!safeCss.trim()) return
    if (resolveUrl) {
      safeCss = safeCss.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, rawPath) => {
        const trimmed = String(rawPath || '').trim()
        if (!trimmed || /^(data:|https?:|blob:|\/|#)/i.test(trimmed)) return full
        const resolved = resolveUrl(trimmed)
        return resolved ? `url(${quote || '"'}${resolved}${quote || '"'})` : full
      })
    }
    const element = document.createElement('style')
    element.setAttribute('data-visunovia-theme', 'css')
    element.textContent = safeCss
    document.head.appendChild(element)
  }

  runLegacyScript(code: string, state: PlayerInterfaceScriptState, onAction: (action: LegacyPlayerThemeAction) => void): void {
    this.disposeScript()
    this.script = createLegacyPlayerThemeScript(code, state, ({ className, action }) => {
      this.script = undefined
      themeClass.value = className
      if (action) onAction(action)
    }, (error) => {
      this.script = undefined
      console.warn('[Visunovia Player] 旧版主题 JS 执行失败:', error)
    })
  }

  disposeScript(): void {
    this.script?.dispose()
    this.script = undefined
  }
}
