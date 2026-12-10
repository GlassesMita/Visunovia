<template>
  <div class="vnscript-inspector">
    <header class="vsi-head">
      <div class="vsi-title">
        <span class="vsi-badge" :title="'来自 .vnscript'">C#</span>
        <strong>{{ model.type || 'VNScript' }}</strong>
        <code v-if="model.script">{{ model.script }}</code>
      </div>
      <div class="vsi-actions">
        <span v-if="dirtyCount" class="vsi-dirty">{{ dirtyCount }} 项未保存</span>
        <button class="vsi-btn" :disabled="!dirtyCount" @click="revertAll">还原</button>
        <button class="vsi-btn primary" :disabled="!dirtyCount || busy" @click="apply">应用</button>
      </div>
    </header>

    <p v-if="error" class="vsi-banner error">{{ error }}</p>
    <p v-else-if="busy" class="vsi-banner">正在读取脚本…</p>

    <div v-if="!schema" class="vsi-empty">
      <p>未选择 VNScript</p>
      <span>选中带脚本的节点后，这里会列出它的字段。</span>
    </div>

    <template v-else>
      <section v-for="(group, index) in model.groups" :key="index" class="vsi-group">
        <h4 v-if="group.header">{{ group.header }}</h4>

        <div
          v-for="field in group.fields"
          :key="field.name"
          class="vsi-row"
          :class="{ 'is-dirty': isDirty(field.name), 'is-error': fieldErrors[field.name] }"
        >
          <label :for="`vsi-${field.name}`" :title="field.tooltip || field.name">
            {{ field.label }}
            <span v-if="field.tooltip" class="vsi-help" :title="field.tooltip">?</span>
          </label>

          <div class="vsi-control">
            <!-- 开关 -->
            <input
              v-if="field.control === 'toggle'"
              :id="`vsi-${field.name}`"
              type="checkbox"
              :checked="valueOf(field) === true"
              :disabled="field.readOnly"
              @change="setValue(field, ($event.target as HTMLInputElement).checked)"
            />

            <!-- 整数 / 数字 -->
            <input
              v-else-if="field.control === 'integer'"
              :id="`vsi-${field.name}`"
              type="number"
              step="1"
              :value="valueOf(field)"
              :disabled="field.readOnly"
              @input="setValue(field, Number(($event.target as HTMLInputElement).value))"
            />
            <input
              v-else-if="field.control === 'number'"
              :id="`vsi-${field.name}`"
              type="number"
              step="any"
              :value="valueOf(field)"
              :disabled="field.readOnly"
              @input="setValue(field, Number(($event.target as HTMLInputElement).value))"
            />

            <!-- 滑杆 -->
            <div v-else-if="field.control === 'slider'" class="vsi-slider">
              <input
                :id="`vsi-${field.name}`"
                type="range"
                :min="field.range?.min ?? 0"
                :max="field.range?.max ?? 1"
                step="any"
                :value="Number(valueOf(field))"
                :disabled="field.readOnly"
                @input="setValue(field, Number(($event.target as HTMLInputElement).value))"
              />
              <input
                type="number"
                step="any"
                :value="Number(valueOf(field))"
                :disabled="field.readOnly"
                @input="setValue(field, Number(($event.target as HTMLInputElement).value))"
              />
              <span class="vsi-range">{{ field.range?.min }} – {{ field.range?.max }}</span>
            </div>

            <!-- 单行 / 多行文本 -->
            <textarea
              v-else-if="field.control === 'textarea'"
              :id="`vsi-${field.name}`"
              :rows="field.lines?.min ?? 3"
              :value="String(valueOf(field) ?? '')"
              :disabled="field.readOnly"
              @input="setValue(field, ($event.target as HTMLTextAreaElement).value)"
            />
            <input
              v-else-if="field.control === 'text'"
              :id="`vsi-${field.name}`"
              type="text"
              :value="String(valueOf(field) ?? '')"
              :disabled="field.readOnly"
              @input="setValue(field, ($event.target as HTMLInputElement).value)"
            />

            <!-- 枚举 -->
            <select
              v-else-if="field.control === 'enum'"
              :id="`vsi-${field.name}`"
              :value="String(valueOf(field) ?? '')"
              :disabled="field.readOnly"
              @change="setValue(field, ($event.target as HTMLSelectElement).value)"
            >
              <option v-for="option in field.options ?? []" :key="option" :value="option">
                {{ option }}
              </option>
            </select>

            <!-- 资产引用 -->
            <div v-else-if="field.control === 'asset'" class="vsi-asset">
              <input
                :id="`vsi-${field.name}`"
                type="text"
                :value="String(valueOf(field) ?? '')"
                :disabled="field.readOnly"
                placeholder="Assets/…"
                @input="setValue(field, ($event.target as HTMLInputElement).value)"
              />
              <button
                class="vsi-btn"
                type="button"
                :disabled="field.readOnly"
                @click="emit('pick-asset', { field: field.name, kind: field.assetKind })"
              >
                选择…
              </button>
              <span class="vsi-tag">{{ field.assetKind }}</span>
            </div>

            <!-- 向量 -->
            <div v-else-if="field.control === 'vector2'" class="vsi-vector">
              <input
                type="number"
                step="any"
                :value="Number((valueOf(field) as any)?.X ?? 0)"
                :disabled="field.readOnly"
                @input="setValue(field, { ...(valueOf(field) as any), X: Number(($event.target as HTMLInputElement).value) })"
              />
              <input
                type="number"
                step="any"
                :value="Number((valueOf(field) as any)?.Y ?? 0)"
                :disabled="field.readOnly"
                @input="setValue(field, { ...(valueOf(field) as any), Y: Number(($event.target as HTMLInputElement).value) })"
              />
            </div>

            <!-- 颜色 -->
            <div v-else-if="field.control === 'color'" class="vsi-color">
              <input
                type="color"
                :value="toHex(valueOf(field) as any)"
                :disabled="field.readOnly"
                @input="setValue(field, fromHex(($event.target as HTMLInputElement).value, valueOf(field) as any))"
              />
              <span class="vsi-tag">{{ toHex(valueOf(field) as any) }}</span>
            </div>

            <span v-else class="vsi-tag">{{ field.type }}</span>
          </div>

          <p v-if="fieldErrors[field.name]" class="vsi-field-error">{{ fieldErrors[field.name] }}</p>
        </div>
      </section>

      <footer class="vsi-foot">
        <span>{{ model.fields.length }} 个字段</span>
        <span v-if="lastApplied">已应用 {{ lastApplied }} 项</span>
      </footer>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type { VnScriptValue } from '@/api'
import {
  applyInspectorPatch,
  buildInspectorModel,
  collectInspectorValues,
} from '@/script/vnscriptInspector.mjs'

interface SchemaMember {
  name: string
  kind: string
  header?: string | null
  tooltip?: string | null
  readOnly?: boolean
  value?: unknown
  range?: { min: number; max: number } | null
  asset?: string | null
  options?: string[] | null
}

interface Schema {
  script?: string
  type?: string
  members?: SchemaMember[]
}

const props = defineProps<{
  schema?: Schema | null
  busy?: boolean
  error?: string | null
}>()

const emit = defineEmits<{
  (event: 'patch', values: Record<string, VnScriptValue>): void
  (event: 'pick-asset', payload: { field: string; kind: string | null }): void
}>()

const model = computed(() => buildInspectorModel(props.schema ?? null))
const draft = reactive<Record<string, unknown>>({})
const baseline = reactive<Record<string, unknown>>({})
const fieldErrors = reactive<Record<string, string>>({})
const lastApplied = ref(0)

function hydrate() {
  const current = collectInspectorValues(model.value)
  for (const key of Object.keys(draft)) delete draft[key]
  for (const key of Object.keys(baseline)) delete baseline[key]
  for (const key of Object.keys(fieldErrors)) delete fieldErrors[key]
  for (const [key, value] of Object.entries(current)) {
    draft[key] = value
    baseline[key] = JSON.parse(JSON.stringify(value ?? null))
  }
  lastApplied.value = 0
}

watch(() => props.schema, hydrate, { immediate: true, deep: false })

function valueOf(field: { name: string }): unknown {
  return draft[field.name]
}

function isDirty(name: string): boolean {
  return JSON.stringify(draft[name] ?? null) !== JSON.stringify(baseline[name] ?? null)
}

const dirtyCount = computed(() => model.value.fields.filter((field) => isDirty(field.name)).length)

function setValue(field: { name: string }, value: unknown) {
  draft[field.name] = value
  delete fieldErrors[field.name]
}

function apply() {
  for (const key of Object.keys(fieldErrors)) delete fieldErrors[key]

  const patch: Record<string, unknown> = {}
  for (const field of model.value.fields) {
    if (isDirty(field.name)) patch[field.name] = draft[field.name]
  }
  if (Object.keys(patch).length === 0) return

  const result = applyInspectorPatch(model.value, patch)
  for (const error of result.errors) {
    fieldErrors[error.name] = error.message
  }

  const accepted = Object.fromEntries(result.applied.map((name) => [name, result.values[name] as VnScriptValue]))
  const touched = Object.keys(accepted)
  if (touched.length === 0) return

  for (const [name, value] of Object.entries(accepted)) {
    draft[name] = value
    baseline[name] = JSON.parse(JSON.stringify(value ?? null))
  }

  lastApplied.value = touched.length
  emit('patch', accepted)
}

function revertAll() {
  for (const field of model.value.fields) {
    draft[field.name] = JSON.parse(JSON.stringify(baseline[field.name] ?? null))
    delete fieldErrors[field.name]
  }
}

function toHex(color: { R?: number; G?: number; B?: number } | null): string {
  const channel = (value: number | undefined) =>
    Math.round(Math.min(Math.max(Number(value ?? 1), 0), 1) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(color?.R)}${channel(color?.G)}${channel(color?.B)}`
}

function fromHex(hex: string, previous: { A?: number } | null) {
  const text = hex.replace('#', '')
  return {
    R: parseInt(text.slice(0, 2), 16) / 255,
    G: parseInt(text.slice(2, 4), 16) / 255,
    B: parseInt(text.slice(4, 6), 16) / 255,
    A: Number(previous?.A ?? 1),
  }
}
</script>

<style scoped>
.vnscript-inspector {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 12px;
  color: var(--vn-text);
}

.vsi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--vn-border);
}

.vsi-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.vsi-title code {
  opacity: 0.6;
  font-size: 11px;
}

.vsi-badge {
  padding: 1px 5px;
  background: var(--vn-selection);
  color: var(--vn-text);
  font-size: 10px;
  letter-spacing: 0.5px;
}

.vsi-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.vsi-dirty {
  color: var(--vn-warning);
  font-size: 11px;
}

.vsi-btn {
  padding: 3px 10px;
  border: 1px solid var(--vn-border);
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.vsi-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.vsi-btn.primary:not(:disabled) {
  border-color: var(--vn-accent);
  background: var(--vn-selection);
  color: var(--vn-text);
}

.vsi-banner {
  margin: 0;
  padding: 6px 8px;
  background: var(--vn-bg-elevated);
}

.vsi-banner.error {
  background: color-mix(in srgb, var(--vn-danger) 22%, transparent);
  color: var(--vn-danger);
}

.vsi-empty {
  padding: 24px 8px;
  text-align: center;
  opacity: 0.6;
}

.vsi-group h4 {
  margin: 10px 0 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.4px;
  opacity: 0.75;
}

.vsi-row {
  display: grid;
  grid-template-columns: minmax(96px, 38%) 1fr;
  align-items: center;
  gap: 8px;
  padding: 3px 4px;
  border-left: 2px solid transparent;
}

.vsi-row.is-dirty {
  border-left-color: var(--vn-warning);
}

.vsi-row.is-error {
  border-left-color: var(--vn-danger);
}

.vsi-row > label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.85;
}

.vsi-help {
  margin-left: 4px;
  opacity: 0.45;
  cursor: help;
}

.vsi-control input[type='text'],
.vsi-control input[type='number'],
.vsi-control select,
.vsi-control textarea {
  width: 100%;
  padding: 3px 6px;
  border: 1px solid var(--vn-border);
  background: var(--vn-control-bg);
  color: inherit;
  font: inherit;
}

.vsi-control textarea {
  resize: vertical;
}

.vsi-slider {
  display: grid;
  grid-template-columns: 1fr 72px;
  align-items: center;
  gap: 6px;
}

.vsi-range {
  grid-column: 1 / -1;
  font-size: 10px;
  opacity: 0.5;
}

.vsi-asset,
.vsi-vector,
.vsi-color {
  display: flex;
  align-items: center;
  gap: 6px;
}

.vsi-vector input {
  width: 50%;
}

.vsi-tag {
  padding: 1px 5px;
  background: var(--vn-bg-elevated);
  font-size: 10px;
  opacity: 0.7;
  white-space: nowrap;
}

.vsi-field-error {
  grid-column: 2;
  margin: 2px 0 0;
  color: var(--vn-danger);
  font-size: 11px;
}

.vsi-foot {
  display: flex;
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid var(--vn-border);
  font-size: 11px;
  opacity: 0.55;
}
</style>
