<template>
  <div class="stb-root">
    <div class="stb-banner">
      <div>
        <strong>⚡ 置顶调优开关（最高优先级）</strong>
        <p>这里勾选的要求会置顶覆盖下方原包规则；你在聊天里让 AI 加的习惯也会自动同步到这里。</p>
      </div>
    </div>

    <div class="stb-add-row">
      <input
        v-model="draftRule"
        type="text"
        class="input stb-add-input"
        maxlength="500"
        placeholder="用大白话输入一条新要求，回车立即保存生效（例如：每集结尾必须卡在悬念钩子上）…"
        :disabled="busy"
        @keydown.enter.prevent="submitNewRule"
      />
      <button type="button" class="btn btn-primary" :disabled="!draftRule.trim() || busy" @click="submitNewRule">
        <Plus :size="14" /> 添加
      </button>
    </div>

    <div v-if="!rules.length" class="stb-empty">
      当前还没有额外置顶要求（完全按核心规则全文执行）。可在上方输入一句，或直接在聊天里吩咐 AI 修改。
    </div>

    <div v-else class="stb-list">
      <div v-for="(rule, idx) in rules" :key="idx" class="stb-item" :class="{ 'is-off': !rule.enabled }">
        <input
          type="checkbox"
          class="stb-check"
          :checked="rule.enabled"
          :disabled="busy"
          @change="onToggle(idx)"
        />
        <div class="stb-main">
          <span v-if="rule.fromChat" class="stb-chat-badge">AI 对话沉淀</span>
          <input
            :value="rule.text"
            type="text"
            class="stb-inline-input"
            :disabled="busy"
            @blur="onEdit(idx, ($event.target as HTMLInputElement).value)"
            @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
          />
        </div>
        <button
          type="button"
          class="btn btn-sm btn-ghost stb-del"
          :disabled="busy"
          aria-label="删除此条调优规则"
          @click="onRemove(idx)"
        >
          <Trash2 :size="13" />
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Plus, Trash2 } from 'lucide-vue-next'
import type { DramaSkillRule } from '~/utils/dramaSkills'

const props = defineProps<{
  rules: DramaSkillRule[]
  busy: boolean
}>()

const emit = defineEmits<{
  'save-rules': [next: DramaSkillRule[], toastMsg?: string]
}>()

const draftRule = ref('')

function submitNewRule() {
  const clean = draftRule.value.trim()
  if (!clean || props.busy) return
  const next = [{ text: clean, enabled: true, fromChat: false }, ...props.rules.map(r => ({ ...r }))]
  draftRule.value = ''
  emit('save-rules', next, '已保存置顶规则，右侧「原来 vs 现在」可随时对照撤回')
}

function onToggle(idx: number) {
  const next = props.rules.map((r, i) => (i === idx ? { ...r, enabled: !r.enabled } : { ...r }))
  emit('save-rules', next)
}

function onEdit(idx: number, raw: string) {
  const clean = raw.trim()
  const prev = props.rules[idx]
  if (!prev || !clean || clean === prev.text) return
  const next = props.rules.map((r, i) => (i === idx ? { ...r, text: clean } : { ...r }))
  emit('save-rules', next, '已更新该条规则')
}

function onRemove(idx: number) {
  const next = props.rules.filter((_, i) => i !== idx).map(r => ({ ...r }))
  emit('save-rules', next, '已移除该条规则')
}
</script>

<style scoped>
.stb-root { display: flex; flex-direction: column; gap: 12px; }
.stb-banner {
  padding: 11px 14px; border-radius: 11px; border: 1px solid var(--border);
  background: var(--surface-soft, var(--bg-1));
}
.stb-banner strong { display: block; font-size: 13px; color: var(--text-0); margin-bottom: 3px; }
.stb-banner p { margin: 0; font-size: 12px; color: var(--text-2); line-height: 1.5; }
.stb-add-row { display: flex; gap: 8px; }
.stb-add-input { flex: 1; }
.stb-empty {
  padding: 20px 14px; border-radius: 11px; border: 1px dashed var(--border);
  text-align: center; font-size: 12.5px; color: var(--text-3);
}
.stb-list { display: flex; flex-direction: column; gap: 8px; }
.stb-item {
  display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  border-radius: 10px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1));
}
.stb-item.is-off { opacity: 0.6; }
.stb-check { width: 16px; height: 16px; accent-color: var(--accent); cursor: pointer; flex-shrink: 0; }
.stb-main { flex: 1; display: flex; align-items: center; gap: 7px; min-width: 0; }
.stb-chat-badge {
  font-size: 10.5px; padding: 1px 7px; border-radius: 999px;
  background: var(--accent-bg); color: var(--accent-text, var(--accent)); border: 1px solid var(--accent); flex-shrink: 0;
}
.stb-inline-input {
  flex: 1; min-width: 0; border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: var(--text-0); font-size: 13px; padding: 4px 6px; outline: none;
}
.stb-item.is-off .stb-inline-input { text-decoration: line-through; color: var(--text-3); }
.stb-inline-input:focus { border-color: var(--accent); background: var(--surface-input, var(--bg-0)); }
.stb-del { color: var(--text-3); padding: 4px 6px; }
.stb-del:hover { color: #ef4444; }
</style>
