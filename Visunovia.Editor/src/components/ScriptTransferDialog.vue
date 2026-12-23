<template>
  <dialog ref="dialog" class="script-transfer" aria-labelledby="script-transfer-title"
    data-modal-overlay @cancel.prevent="choose('cancel')">
    <h3 id="script-transfer-title">{{ title }}有未保存的修改</h3>
    <p>切换窗口会重新打开磁盘上的文件。是否先保存所有修改？</p>
    <footer>
      <button type="button" autofocus @click="choose('cancel')">取消</button>
      <button type="button" @click="choose('discard')">放弃修改</button>
      <button type="button" @click="choose('save')">{{ title === 'VNScript' ? '保存并编译' : '全部保存' }}</button>
    </footer>
  </dialog>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'

defineProps<{ title: string; choose: (choice: 'save' | 'discard' | 'cancel') => void }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
</script>

<style scoped>
.script-transfer {
  max-width: min(410px, 85vw);
  padding: 20px;
  border: 1px solid var(--vn-border);
  background: var(--vn-surface);
  color: var(--vn-text);
}
.script-transfer::backdrop { background: #0008; }
h3 { margin: 0; font-size: 15px; }
p { font-size: 13px; }
footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
button { padding: 6px 12px; border: 1px solid var(--vn-border); color: inherit; background: var(--vn-control-bg); }
button:last-child { background: var(--vn-accent); color: var(--md-sys-color-on-primary); }
</style>
