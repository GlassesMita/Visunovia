// richText.mjs 的类型声明（渲染进程 TS 使用）
export declare function escapeHtml(value: unknown): string
export declare function normalizeRichTextEscapes(value: unknown): string
export declare function renderRichText(
  value: unknown,
  visibleLimit?: number,
): { html: string; consumed: number }
export declare function countVisibleChars(value: unknown): number
export declare function toPlainText(value: unknown): string
