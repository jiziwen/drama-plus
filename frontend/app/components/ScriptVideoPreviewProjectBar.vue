<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { ArrowDown, ArrowUp, Check, ChevronDown, Plus, Trash2 } from "lucide-vue-next";
import BaseSelect from "~/components/BaseSelect.vue";
import { scriptVideoRequest } from "~/utils/scriptVideoClient";
import { playbackDurationLabel, type ProjectPlaybackDuration } from "~/utils/scriptVideoPlaybackDuration";
import type { ScriptVideoEpisodeProgress } from "~/utils/scriptVideoPreview";

type ProjectOption = { id: string; title: string; revision?: number };

const props = withDefaults(defineProps<{
  projects: ProjectOption[];
  projectId: string;
  deletingProjectId?: string;
  deletingEpisodeId?: string;
  reorderingEpisode?: boolean;
  episodes: {
    id: string;
    number: number;
    title: string;
    confirmed: boolean;
    progress?: ScriptVideoEpisodeProgress;
  }[];
  episodeId: string;
  selectingEpisode?: boolean;
}>(), {
  selectingEpisode: false,
});

const emit = defineEmits<{
  project: [id: string];
  deleteProject: [id: string];
  episode: [id: string];
  moveEpisode: [id: string, direction: -1 | 1];
  deleteEpisode: [id: string];
  addEpisode: [];
}>();

const projectPicker = ref<HTMLElement>();
const projectTrigger = ref<HTMLButtonElement>();
const projectMenuOpen = ref(false);
const projectMenuId = useId();
const projectLabelId = useId();
const deleteDialog = ref<HTMLDialogElement>();
const deleteTitleId = useId();
const deleteMessageId = useId();
const pendingProject = ref<ProjectOption | null>(null);
const selectedProject = computed(() => props.projects.find(project => project.id === props.projectId));
const playback = ref<ReturnType<typeof playbackDurationLabel>>();
watch([() => selectedProject.value?.id, () => selectedProject.value?.revision, projectMenuOpen],
  ([id, , open], [previousId], onCleanup) => {
    if (id !== previousId) playback.value = undefined;
    if (!import.meta.client || !id || id === 'loading') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const stats = await scriptVideoRequest<ProjectPlaybackDuration>(
          `/projects/${encodeURIComponent(id)}/playback-duration`, 'GET', undefined, controller.signal,
        );
        if (controller.signal.aborted) return;
        playback.value = playbackDurationLabel(stats);
        if (stats.pending) timer = setTimeout(refresh, 1200);
      } catch {
        if (controller.signal.aborted) return;
        playback.value = { short: '时长暂不可用', detail: '读取项目时长失败，重新打开项目列表可重试' };
      }
    };
    timer = setTimeout(refresh, id !== previousId || open ? 0 : 450);
    onCleanup(() => { clearTimeout(timer); controller.abort(); });
  }, { immediate: true });
const confirmedCount = computed(
  () => props.episodes.filter((episode) => episode.confirmed).length,
);
const episodeProgressColors: Record<ScriptVideoEpisodeProgress, string> = {
  '制作中-分镜': 'tag-warning',
  '制作中-视频制作': 'tag-info',
  '已完成': 'tag-success',
};
const episodeOptions = computed(() => props.episodes.map((episode, index) => {
  const caption = [
    `第${episode.number}集`,
    episode.title,
  ].filter(Boolean).join(' · ');
  return {
    value: episode.id,
    label: episode.progress ? episode.progress + ' · ' + caption : caption,
    caption,
    progress: episode.progress,
    disabled: false,
    canMoveUp: index > 0,
    canMoveDown: index < props.episodes.length - 1,
    moveUpLabel: `上移第${episode.number}集${episode.title ? ' · ' + episode.title : ''}`,
    moveDownLabel: `下移第${episode.number}集${episode.title ? ' · ' + episode.title : ''}`,
    deleteLabel: `删除第${episode.number}集${episode.title ? ' · ' + episode.title : ''}`,
  };
}));
const episodeSelectionLabel = computed(() => {
  const selected = episodeOptions.value.find(episode => episode.value === props.episodeId);
  return selected ? '选择分集，' + selected.label : '选择分集';
});

function closeProjectMenu() {
  projectMenuOpen.value = false;
  projectTrigger.value?.focus();
}
function dismissProjectMenu(event: PointerEvent | FocusEvent) {
  if (!projectMenuOpen.value || deleteDialog.value?.open) return;
  const target = event instanceof FocusEvent ? event.relatedTarget : event.target;
  if (target instanceof Node && !projectPicker.value?.contains(target)) {
    projectMenuOpen.value = false;
  }
}
function escapeProjectMenu(event: KeyboardEvent) {
  if (!projectMenuOpen.value) return;
  event.stopPropagation();
  closeProjectMenu();
}
function selectProject(id: string) {
  closeProjectMenu();
  emit('project', id);
}
async function requestProjectDeletion(project: ProjectOption) {
  if (props.deletingProjectId) return;
  pendingProject.value = project;
  await nextTick();
  deleteDialog.value?.showModal();
}
function confirmProjectDeletion() {
  const project = pendingProject.value;
  if (!project || props.deletingProjectId) return;
  deleteDialog.value?.close();
  closeProjectMenu();
  emit('deleteProject', project.id);
}
function requestEpisode(requested: string | number) {
  if (typeof requested !== 'string' || !requested || props.selectingEpisode) return;
  emit('episode', requested);
}
function requestEpisodeMove(id: string, direction: -1 | 1) {
  if (props.selectingEpisode || props.deletingEpisodeId || props.reorderingEpisode) return;
  emit('moveEpisode', id, direction);
}
function requestEpisodeDeletion(id: string, close: () => void) {
  if (props.selectingEpisode || props.deletingEpisodeId) return;
  close();
  emit('deleteEpisode', id);
}

onMounted(() => document.addEventListener('pointerdown', dismissProjectMenu));
onBeforeUnmount(() => document.removeEventListener('pointerdown', dismissProjectMenu));
</script>

<template>
  <section class="project-bar" aria-label="项目与分集">
    <div class="project-controls" :class="{ 'project-controls-with-status': episodeId && $slots['episode-status'] }">
      <div
        ref="projectPicker"
        class="picker project-picker"
        @focusout="dismissProjectMenu"
        @keydown.esc="escapeProjectMenu"
      >
        <span>项目</span>
        <button
          ref="projectTrigger"
          class="project-trigger"
          type="button"
          aria-label="选择创作项目"
          :aria-describedby="projectLabelId"
          :title="playback?.detail"
          :aria-controls="projectMenuId"
          :aria-expanded="projectMenuOpen"
          :disabled="!projects.length"
          @click="projectMenuOpen = !projectMenuOpen"
        >
          <span :id="projectLabelId" class="project-caption">
            <span>{{ selectedProject?.title || '暂无项目' }}</span>
            <small v-if="playback">{{ playback.short }}</small>
          </span>
          <ChevronDown :size="13" aria-hidden="true" />
        </button>
        <ul v-show="projectMenuOpen" :id="projectMenuId" class="project-options" aria-label="创作项目">
          <li v-if="playback" class="project-playback-detail">{{ playback.detail }}</li>
          <li v-for="project in projects" :key="project.id" class="project-option">
            <button
              type="button"
              class="project-choice"
              :aria-current="project.id === projectId ? 'true' : undefined"
              :title="project.title"
              @click="selectProject(project.id)"
            >
              <span>{{ project.title }}</span>
              <Check v-if="project.id === projectId" :size="13" aria-hidden="true" />
            </button>
            <button
              type="button"
              class="project-delete"
              :aria-label="`删除项目 ${project.title}`"
              :title="`删除项目 ${project.title}`"
              :disabled="!!deletingProjectId"
              @click="requestProjectDeletion(project)"
            >
              <Trash2 :size="14" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </div>
      <div class="picker episode-picker">
        <span>分集</span>
        <BaseSelect
          :model-value="episodeId"
          :options="episodeOptions"
          :placeholder="episodes.length ? '请选择分集' : '暂无分集'"
          :aria-label="episodeSelectionLabel"
          menu-class="vp-workspace-menu"
          :menu-min-width="320"
          :searchable="false"
          :disabled="!selectedProject || !episodes.length || selectingEpisode"
          @update:model-value="requestEpisode"
        >
          <template #label="{ option }">
            <span class="episode-option-label" :title="option.label">
              <span v-if="option.progress" class="tag episode-progress" :class="episodeProgressColors[option.progress]">{{ option.progress }}</span>
              <span class="episode-option-caption">{{ option.caption }}</span>
            </span>
          </template>
          <template #option-action="{ option, tabIndex, close }">
            <div class="episode-row-actions">
              <button
                type="button"
                role="menuitem"
                class="episode-move"
                :aria-label="option.moveUpLabel"
                :title="option.moveUpLabel"
                :tabindex="tabIndex"
                :disabled="!option.canMoveUp || !!deletingEpisodeId || !!reorderingEpisode"
                @click.stop="requestEpisodeMove(option.value, -1)"
              >
                <ArrowUp :size="13" aria-hidden="true" />
              </button>
              <button
                type="button"
                role="menuitem"
                class="episode-move"
                :aria-label="option.moveDownLabel"
                :title="option.moveDownLabel"
                :tabindex="tabIndex"
                :disabled="!option.canMoveDown || !!deletingEpisodeId || !!reorderingEpisode"
                @click.stop="requestEpisodeMove(option.value, 1)"
              >
                <ArrowDown :size="13" aria-hidden="true" />
              </button>
              <button
                type="button"
                role="menuitem"
                class="episode-delete"
                :aria-label="option.deleteLabel"
                :title="option.deleteLabel"
                aria-haspopup="dialog"
                :tabindex="tabIndex"
                :disabled="!!deletingEpisodeId"
                @click.stop="requestEpisodeDeletion(option.value, close)"
              >
                <Trash2 :size="14" aria-hidden="true" />
              </button>
            </div>
          </template>
        </BaseSelect>
      </div>
      <slot name="episode-status" />
      <button class="btn btn-sm add-episode" type="button" aria-label="新增分集"
        :title="`新增分集（共 ${episodes.length} 集，已确认 ${confirmedCount} 集）`"
        :disabled="!selectedProject || selectingEpisode" @click="emit('addEpisode')">
        <Plus :size="14" />新增分集
      </button>
    </div>
    <slot name="workflow" />
    <slot name="actions" />
    <dialog
      ref="deleteDialog"
      class="project-delete-dialog"
      :aria-labelledby="deleteTitleId"
      :aria-describedby="deleteMessageId"
      @close="pendingProject = null"
    >
      <h2 :id="deleteTitleId">删除项目</h2>
      <p :id="deleteMessageId">确定删除「{{ pendingProject?.title }}」吗？此操作会一并移除该项目下的分集、资产和生成记录。</p>
      <div class="delete-actions">
        <button type="button" class="btn" autofocus @click="deleteDialog?.close()">取消</button>
        <button type="button" class="btn btn-danger" :disabled="!!deletingProjectId" @click="confirmProjectDeletion">确认删除</button>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.project-bar,
.project-controls,
.picker {
  display: flex;
  align-items: center;
  gap: 8px;
}
.project-bar {
  flex: none;
  gap: 9px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
}
.project-controls {
  flex: 1 2 490px;
  max-width: 585px;
  min-width: 0;
}
.project-controls-with-status { flex-basis: 618px; max-width: 713px; }
.episode-picker { flex: 1.3 1 0; }
.episode-picker :deep(.base-select) { flex: 1; }
.picker {
  min-width: 0;
  position: relative;
}
.project-picker {
  display: grid;
  flex: 1 1 0;
  min-width: 208px;
  grid-template-columns: auto minmax(0, 1fr);
}
.picker > span {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
  white-space: nowrap;
}
.project-trigger {
  appearance: none;
  flex: 1 1 0;
  min-width: 0;
  height: 33px;
  padding: 0 25px 0 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--button-bg);
  color: var(--text-0);
  font: inherit;
  font-size: 12px;
  text-overflow: ellipsis;
  cursor: pointer;
}
.project-trigger:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.project-trigger:focus-visible,
.project-option button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.project-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-right: 8px;
}
.project-trigger svg,
.project-choice svg {
  flex: none;
  color: var(--text-2);
}
.project-trigger span,
.project-choice span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-caption {
  display: grid;
  text-align: left;
  line-height: 15px;
}
.project-caption small {
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--accent);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 13px;
}
.project-playback-detail {
  white-space: pre-line;
  padding: 5px 6px 8px;
  margin-bottom: 4px;
  border-bottom: 1px solid var(--border);
  color: var(--text-2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.55;
}
.episode-picker :deep(.base-select-trigger) {
  min-height: 33px;
  height: 33px;
  padding: 0 8px 0 10px;
  border-color: var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
}
.episode-option-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
.episode-progress {
  flex: none;
  padding: 2px 5px;
  white-space: nowrap;
}
.episode-option-caption {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.project-options {
  position: absolute;
  z-index: 20;
  grid-column: 2 / 3;
  inset: calc(100% + 4px) 0 auto 0;
  min-width: min(252px, 80vw);
  max-height: min(280px, 38vh);
  overflow-y: auto;
  margin: 0;
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--bg-2);
  box-shadow: var(--shadow-lg);
  list-style: none;
}
.project-option {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-right: 4px;
  border-radius: var(--vp-corner-radius, 7px);
}
.project-option:hover,
.project-option:focus-within {
  background: var(--bg-hover);
}
.project-choice,
.project-delete,
.episode-move,
.episode-delete {
  display: flex;
  align-items: center;
  border: 0;
  border-radius: var(--vp-corner-radius, 7px);
  background: transparent;
  cursor: pointer;
}
.project-choice {
  flex: 1;
  justify-content: space-between;
  gap: 5px;
  min-width: 0;
  min-height: 32px;
  padding: 0 6px;
  color: var(--text-0);
  font: inherit;
  font-size: 12px;
  text-align: left;
}
.project-choice[aria-current] {
  color: var(--accent-text);
}
.project-delete {
  flex: none;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--action-danger);
  opacity: 0;
  pointer-events: none;
}
.episode-row-actions {
  position: absolute;
  right: 4px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--bg-2);
  box-shadow: -8px 0 10px var(--bg-2);
  flex: none;
  opacity: 0;
  pointer-events: none;
}
.episode-move {
  flex: none;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--text-1);
}
.episode-delete {
  flex: none;
  justify-content: center;
  width: 26px;
  height: 24px;
  padding: 0;
  color: var(--action-danger);
}
.project-option:hover .project-delete,
.project-option:focus-within .project-delete,
.base-select-option-row:hover > .episode-row-actions,
.base-select-option-row:focus-within > .episode-row-actions,
.base-select-option:focus-visible + .episode-row-actions {
  opacity: 1;
  pointer-events: auto;
}
.episode-move:hover:not(:disabled),
.episode-move:focus-visible {
  color: var(--accent-text);
  background: var(--accent-bg);
}
.project-delete:hover,
.project-delete:focus-visible,
.episode-delete:hover,
.episode-delete:focus-visible {
  background: var(--action-danger-bg);
}
.project-option .project-delete:disabled,
.episode-move:disabled,
.episode-delete:disabled {
  color: var(--text-3);
  opacity: 0.28;
  cursor: not-allowed;
}
.project-delete-dialog {
  width: min(420px, calc(100% - 32px));
  margin: auto;
  padding: 24px;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--bg-2);
  color: var(--text-0);
  box-shadow: var(--shadow-lg);
}
.project-delete-dialog::backdrop {
  background: var(--scrim);
}
.project-delete-dialog h2 {
  font-size: 17px;
}
.project-delete-dialog p {
  margin: 8px 0 16px;
  color: var(--text-2);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.delete-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.add-episode {
  flex: none;
  white-space: nowrap;
}
@media (hover: none) {
  .project-delete {
    opacity: 1;
    pointer-events: auto;
  }
}
@media (any-pointer: coarse) {
  .episode-row-actions {
    position: static;
    transform: none;
    padding: 0;
    background: transparent;
    box-shadow: none;
    opacity: 1;
    pointer-events: auto;
  }
  .episode-move,
  .episode-delete {
    width: 32px;
    height: 36px;
  }
}
@media (max-width: 920px) {
  .project-bar {
    flex-wrap: wrap;
    gap: 6px 8px;
  }
  .project-controls { max-width: none; flex-basis: 100%; }
  .project-picker { flex: 1 1 208px; }
}
@media (max-width: 600px) {
  .project-controls {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr) auto;
    gap: 5px;
  }
  .project-controls-with-status { grid-template-columns: minmax(0, 1fr) auto auto; }
  .project-picker { grid-column: 1 / -1; min-width: 0; }
  .project-controls:not(.project-controls-with-status) .episode-picker { grid-column: 1 / -2; }
  .project-controls-with-status .episode-picker :deep(.base-select-trigger .episode-progress) { display: none; }
  .picker {
    display: block;
  }
  .picker > span {
    display: none;
  }
  .project-trigger {
    width: 100%;
  }
  .project-trigger,
  .episode-picker :deep(.base-select-trigger),
  .project-bar .btn-sm,
  .project-choice {
    min-height: 32px;
  }
  .project-bar .btn-sm { padding-inline: 7px; font-size: 11px; }
  .project-options {
    min-width: 0;
    max-height: min(300px, 45dvh);
    overscroll-behavior: contain;
  }
  .project-delete {
    width: 36px;
    height: 36px;
  }
}
</style>
