<template>
  <aside class="card dsn-sidebar" aria-label="三步流程与当前规则章节">
    <!-- 上半区：固定高度三步下拉卡（哪怕以后有 500 个 Skill，这里也永远只有固定 3 格） -->
    <div class="dsn-steps-section">
      <div class="dsn-sec-title">三步流程与选用规则</div>

      <div
        v-for="col in stepCards"
        :key="col.stage"
        class="dsn-step-slot"
        :class="{
          'is-active': activeStage === col.stage,
          'is-fresh': col.isFreshUpdate,
        }"
        @click="emit('select-stage', col.stage)"
      >
        <div class="dsn-slot-top">
          <div class="dsn-slot-label">
            <span class="dsn-step-num">{{ col.stepNo }}</span>
            <strong>{{ col.title }}</strong>
          </div>

          <span v-if="col.isFreshUpdate" class="dsn-tag is-fresh">刚刚修改</span>
          <span v-else-if="col.isModified" class="dsn-tag is-mod">已调整</span>
        </div>

        <div class="dsn-slot-select" @click.stop>
          <BaseSelect
            :model-value="selectedByStage[col.stage]"
            :options="col.options"
            :searchable="col.options.length > 5"
            :aria-label="`选择${col.title}规则`"
            @update:model-value="val => emit('select-stage-skill', col.stage, String(val))"
          />
        </div>
      </div>
    </div>

    <!-- 下半区：当前步骤规则的章节目录（点击直接在右侧切换查看，内部独立滚动） -->
    <div v-if="currentSkill" class="dsn-chapters-section">
      <div class="dsn-sec-head">
        <span>当前规则目录</span>
        <button
          type="button"
          class="dsn-link-btn"
          @click="emit('open-add', activeStage)"
        >
          + 新建规则
        </button>
      </div>

      <div class="dsn-chapter-list">
        <button
          v-for="ch in chapters"
          :key="ch.path"
          type="button"
          class="dsn-chapter-btn"
          :class="{ 'is-active': activeFile === ch.path }"
          @click="emit('select-file', ch.path)"
        >
          <span class="dsn-ch-name" :title="ch.label">{{ ch.label }}</span>
          <span class="dsn-ch-right">
            <span v-if="ch.badge" class="dsn-ch-count">{{ ch.badge }}</span>
            <span v-if="ch.modified" class="dsn-mod-dot" title="此部分有修改" />
          </span>
        </button>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import BaseSelect from '~/components/BaseSelect.vue'
import {
  DRAMA_SKILL_COLUMNS,
  friendlySkillFileLabel,
  type DramaSkillItem,
  type DramaSkillStage,
} from '~/utils/dramaSkills'

const FRESH_WINDOW_MS = 15 * 60 * 1000

const props = defineProps<{
  skills: DramaSkillItem[]
  selectedByStage: Record<DramaSkillStage, string>
  activeStage: DramaSkillStage
  activeFile: string
  currentSkill: DramaSkillItem | null
  justUpdatedKeys: ReadonlySet<string>
}>()

const emit = defineEmits<{
  'select-stage': [stage: DramaSkillStage]
  'select-stage-skill': [stage: DramaSkillStage, id: string]
  'select-file': [relPath: string]
  'open-add': [stage: DramaSkillStage]
}>()

const STEP_NUMS: Record<DramaSkillStage, string> = {
  novel: '01',
  assets: '02',
  storyboard: '03',
}

function isFreshSkillUpdate(skill?: DramaSkillItem): boolean {
  if (!skill) return false
  if (props.justUpdatedKeys.has(`${skill.stage}:${skill.id}`)) return true
  if (!skill.recentChangedFiles?.length || !skill.lastModifiedAt) return false
  const age = Date.now() - Date.parse(skill.lastModifiedAt)
  return age >= 0 && age <= FRESH_WINDOW_MS
}

const stepCards = computed(() =>
  DRAMA_SKILL_COLUMNS.map((col) => {
    const stageSkills = props.skills.filter(s => s.stage === col.stage)
    const current = stageSkills.find(s => s.id === props.selectedByStage[col.stage]) || stageSkills[0]
    const options = stageSkills.map((s) => {
      const suffix = isFreshSkillUpdate(s)
        ? ' · 刚刚修改'
        : (s.hasBaselineDiff || s.recentChangedFiles?.length)
          ? ' · 已调整'
          : ''
      return { value: s.id, label: `${s.displayName}${suffix}` }
    })
    return {
      stage: col.stage,
      stepNo: STEP_NUMS[col.stage],
      title: col.title,
      options,
      isFreshUpdate: isFreshSkillUpdate(current),
      isModified: Boolean(current?.hasBaselineDiff || current?.recentChangedFiles?.length),
    }
  }),
)

const chapters = computed(() => {
  const sk = props.currentSkill
  if (!sk) return []
  const changedSet = new Set([...(sk.recentChangedFiles || []), ...(sk.baselineChangedFiles || [])])
  const files = sk.files || []
  const out: Array<{ path: string; label: string; badge?: string; modified: boolean }> = []

  if (files.includes('SKILL.md')) {
    out.push({
      path: 'SKILL.md',
      label: '核心规则全文',
      modified: changedSet.has('SKILL.md'),
    })
  }
  if (files.includes('TUNING.md')) {
    out.push({
      path: 'TUNING.md',
      label: '置顶补充要求',
      badge: sk.activeRuleCount > 0 ? `${sk.activeRuleCount} 条` : undefined,
      modified: changedSet.has('TUNING.md'),
    })
  }
  for (const f of files) {
    if (f === 'SKILL.md' || f === 'TUNING.md') continue
    out.push({
      path: f,
      label: friendlySkillFileLabel(f),
      modified: changedSet.has(f),
    })
  }
  return out
})
</script>

<style scoped>
.dsn-sidebar {
  padding: 12px; display: flex; flex-direction: column; gap: 12px;
  height: 100%; min-height: 0; overflow: hidden;
}
.dsn-steps-section { display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; }
.dsn-sec-title, .dsn-sec-head {
  font-size: 11.5px; font-weight: 700; color: var(--text-2); padding: 0 2px;
}
.dsn-sec-head {
  display: flex; align-items: center; justify-content: space-between;
  padding-top: 10px; border-top: 1px solid var(--border);
}
.dsn-link-btn {
  border: 0; background: none; padding: 0; cursor: pointer;
  font-size: 11.5px; font-weight: 600; color: var(--accent-text, var(--accent));
}
.dsn-link-btn:hover { text-decoration: underline; }
.dsn-step-slot {
  padding: 9px 10px; border-radius: 10px; border: 1px solid var(--border);
  background: var(--surface-soft, var(--bg-1)); display: flex; flex-direction: column; gap: 7px;
  cursor: pointer; transition: border-color .15s ease, background .15s ease;
}
.dsn-step-slot:hover { border-color: var(--border-hover, var(--accent)); }
.dsn-step-slot.is-active { border-color: var(--accent); background: var(--accent-bg); }
.dsn-step-slot.is-fresh { border-color: #10b981; box-shadow: 0 0 0 1.5px rgba(16, 185, 129, 0.25); }
.dsn-slot-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.dsn-slot-label { display: flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--text-0); }
.dsn-step-num {
  font-size: 10.5px; font-weight: 800; padding: 1px 6px; border-radius: 6px;
  background: var(--surface-raised, var(--bg-0)); color: var(--text-2); border: 1px solid var(--border);
}
.dsn-step-slot.is-active .dsn-step-num { background: var(--accent); color: #fff; border-color: var(--accent); }
.dsn-tag { font-size: 10.5px; font-weight: 600; padding: 1px 7px; border-radius: 999px; }
.dsn-tag.is-fresh { background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.4); }
.dsn-tag.is-mod { color: var(--accent-text, var(--accent)); background: var(--surface-raised, var(--bg-0)); border: 1px solid var(--border); }
.dsn-slot-select { width: 100%; }
.dsn-chapters-section { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 7px; }
.dsn-chapter-list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; padding-right: 2px; }
.dsn-chapter-btn {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  width: 100%; padding: 7px 9px; border-radius: 8px; border: 1px solid transparent;
  background: transparent; color: var(--text-1); font-size: 12.5px; text-align: left; cursor: pointer;
}
.dsn-chapter-btn:hover { background: var(--bg-hover); color: var(--text-0); }
.dsn-chapter-btn.is-active {
  background: var(--surface-raised, var(--bg-2)); border-color: var(--border);
  color: var(--accent-text, var(--text-0)); font-weight: 600;
}
.dsn-ch-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dsn-ch-right { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
.dsn-ch-count { font-size: 10.5px; color: var(--text-3); }
.dsn-mod-dot { width: 7px; height: 7px; border-radius: 999px; background: #10b981; }
</style>
