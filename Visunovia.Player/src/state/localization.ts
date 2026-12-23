import { game } from './gameState'

export const UI_LANGUAGES = ['zh-CN', 'en-US', 'ja-JP', 'zh-TW'] as const

const labels: Record<string, string> = {
  'zh-CN': '简体中文',
  'en-US': 'English',
  'ja-JP': '日本語',
  'zh-TW': '繁體中文',
}

const messages = {
  bootFailed: ['无法加载', 'Unable to load', '読み込めません', '無法載入'],
  retry: ['重试', 'Retry', '再試行', '重試'],
  loading: ['正在读取游戏数据…', 'Loading game data…', 'ゲームデータを読み込み中…', '正在讀取遊戲資料…'],
  start: ['开始游戏', 'Start game', 'ゲーム開始', '開始遊戲'],
  loadProgress: ['读取进度', 'Load game', 'ロード', '讀取進度'],
  saveProgress: ['保存进度', 'Save game', 'セーブ', '儲存進度'],
  settings: ['设置', 'Settings', '設定', '設定'],
  about: ['关于', 'About', '情報', '關於'],
  quit: ['退出游戏', 'Quit game', 'ゲーム終了', '結束遊戲'],
  formatVersion: ['引擎格式 v{version}', 'Engine format v{version}', 'エンジン形式 v{version}', '引擎格式 v{version}'],
  close: ['关闭', 'Close', '閉じる', '關閉'],
  return: ['返回', 'Back', '戻る', '返回'],
  returnToTitle: ['回到标题', 'Return to title', 'タイトルに戻る', '回到標題'],
  end: ['剧 终', 'The End', '完', '劇 終'],
  gameMenu: ['游戏菜单', 'Game menu', 'ゲームメニュー', '遊戲選單'],
  returnToGame: ['返回游戏', 'Resume game', 'ゲームに戻る', '返回遊戲'],
  history: ['历史记录', 'History', '履歴', '歷史記錄'],
  gallery: ['画廊', 'Gallery', 'ギャラリー', '畫廊'],
  galleryLocked: ['尚未解锁', 'Locked', '未解放', '尚未解鎖'],
  emptyHistory: ['暂无历史记录。', 'No dialogue yet.', '履歴がありません。', '暫無歷史記錄。'],
  replayVoice: ['重播语音', 'Replay voice', 'ボイス再生', '重播語音'],
  historyShort: ['历史', 'History', '履歴', '歷史'],
  skip: ['跳过', 'Skip', 'スキップ', '跳過'],
  auto: ['自动', 'Auto', 'オート', '自動'],
  save: ['存档', 'Save', 'セーブ', '存檔'],
  load: ['读档', 'Load', 'ロード', '讀檔'],
  hide: ['隐藏', 'Hide', '非表示', '隱藏'],
  showUi: ['显示界面 (H)', 'Show interface (H)', '画面を表示 (H)', '顯示介面 (H)'],
  menu: ['菜单', 'Menu', 'メニュー', '選單'],
  rollback: ['回退', 'Rollback', '戻る', '回退'],
  rollbackHint: ['回退一句 (PageUp / 滚轮上)', 'Previous line (PageUp / scroll up)', '前の台詞に戻る (PageUp / 上スクロール)', '回退一句 (PageUp / 向上捲動)'],
  continue: ['继续', 'Continue', '続ける', '繼續'],
  choiceRemaining: ['剩余 {seconds} 秒', '{seconds} seconds left', '残り {seconds} 秒', '剩餘 {seconds} 秒'],
  choiceLocked: ['条件未满足', 'Requirements not met', '条件を満たしていません', '條件未滿足'],
  autosave: ['自动存档', 'Autosave', 'オートセーブ', '自動存檔'],
  loadSlot: ['读取', 'Load', 'ロード', '讀取'],
  saveSlot: ['保存', 'Save', '保存', '儲存'],
  emptySlot: ['空槽位 {slot}', 'Empty slot {slot}', '空きスロット {slot}', '空欄 {slot}'],
  confirmDelete: ['确认删除？', 'Confirm deletion?', '削除しますか？', '確認刪除？'],
  delete: ['删除', 'Delete', '削除', '刪除'],
  textSpeed: ['文字速度', 'Text speed', '文字速度', '文字速度'],
  instant: ['立即', 'Instant', '即時', '立即'],
  textSpeedUnit: ['{speed}ms/字', '{speed} ms per character', '{speed} ms/字', '{speed}ms/字'],
  autoSpeed: ['自动播放间隔', 'Auto-advance delay', 'オート送り間隔', '自動播放間隔'],
  bgmVolume: ['音乐音量', 'Music volume', '音楽の音量', '音樂音量'],
  sfxVolume: ['音效音量', 'Sound effects volume', '効果音の音量', '音效音量'],
  voiceVolume: ['语音音量', 'Voice volume', 'ボイスの音量', '語音音量'],
  window: ['窗口', 'Window', 'ウィンドウ', '視窗'],
  fullscreen: ['全屏切换', 'Toggle fullscreen', '全画面切替', '切換全螢幕'],
  language: ['语言', 'Language', '言語', '語言'],
  skipUnread: ['允许跳过未读对白', 'Allow skipping unread dialogue', '未読の台詞をスキップ', '允許跳過未讀對白'],
  selfVoicing: ['朗读对白与界面', 'Read dialogue and controls aloud', '台詞と操作を読み上げる', '朗讀對白與介面'],
  languageFailed: ['无法切换语言。', 'Could not change language.', '言語を変更できませんでした。', '無法切換語言。'],
  savePositionMissing: ['无法恢复场景「{scene}」中的存档位置。请读取较早的存档。', 'Could not restore your position in “{scene}”. Try an earlier save.', 'シーン「{scene}」の位置を復元できません。以前のセーブをお試しください。', '無法恢復場景「{scene}」中的存檔位置。請讀取較早的存檔。'],
  loadFailed: ['读档失败：{reason}', 'Could not load the save. {reason}', 'セーブを読み込めません。{reason}', '讀檔失敗：{reason}'],
  saveFailed: ['存档失败：{reason}', 'Could not save. {reason}', 'セーブできません。{reason}', '存檔失敗：{reason}'],
} satisfies Record<string, [string, string, string, string]>

export function languageName(code: string): string {
  return labels[code] ?? code
}

export function playerText(key: keyof typeof messages, values: Record<string, string | number> = {}): string {
  const language = game.language.toLowerCase()
  const index = UI_LANGUAGES.findIndex((code) => code.toLowerCase() === language)
  const familyIndex = UI_LANGUAGES.findIndex((code) => code.toLowerCase().split('-')[0] === language.split('-')[0])
  const text = game.uiCatalog[`ui.${key}`] || messages[key][index < 0 ? Math.max(0, familyIndex) : index]
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(values[name] ?? placeholder))
}
