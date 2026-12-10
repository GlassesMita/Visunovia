<template>
  <aside class="node-details-drawer" aria-label="节点 Inspector">
    <header class="node-details-header">
      <h3>Inspector</h3>
      <button type="button" class="node-details-close" title="关闭 Inspector" aria-label="关闭 Inspector" @click="$emit('close')"><X :size="16" aria-hidden="true" /></button>
    </header>
    <div class="node-details-body">
      <InspectorPanel />
    </div>
  </aside>
</template>

<script setup lang="ts">
import { X } from 'lucide-vue-next'
import InspectorPanel from '@/components/panels/InspectorPanel.vue'

defineEmits<{ close: [] }>()
</script>

<style scoped>
.node-details-drawer {
  width: clamp(340px, 32vw, 480px);
  min-width: clamp(340px, 32vw, 480px);
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-left: 1px solid var(--vn-border);
  background: var(--vn-surface);
  box-shadow: -8px 0 24px rgba(0, 0, 0, 0.28);
}

.node-details-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 40px;
  padding: 0 10px 0 14px;
  border-bottom: 1px solid var(--vn-border);
  color: var(--vn-text-muted);
  background: var(--vn-surface);
}

.node-details-header h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.node-details-close {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 0;
  color: var(--vn-text-muted);
  background: transparent;
  cursor: pointer;
}

.node-details-close:hover {
  color: var(--vn-text);
  background: var(--vn-hover-strong);
}

.node-details-body {
  min-height: 0;
  flex: 1;
  overflow: auto;
}
</style>
