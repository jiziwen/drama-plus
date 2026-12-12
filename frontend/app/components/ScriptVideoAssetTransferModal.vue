<template>
  <div class="transfer">
    <div class="vp-modal-body body">
      <div class="heading">
        <strong>{{ projectTitle }}</strong>
        <span>{{ importing ? '只更新项目资产和选定的关联，保留剧本、分镜、视频与项目画风。' : '包含图片、提示词、音色、音频和关联底图。大包自动分卷。' }}</span>
      </div>
      <template v-if="!importing">
        <div v-if="!plan" class="choices">
          <button v-for="option in scopes" :key="option.value" class="btn" type="button"
            :aria-pressed="scope === option.value" :disabled="busy" @click="switchScope(option.value)">{{ option.label }}</button>
        </div>
        <template v-if="plan">
          <strong>共 {{ plan.parts.length }} 包，请按编号下载并依次导入</strong>
          <div class="rows">
            <div v-for="(part,i) in plan.parts" :key="part.filename" class="row">
              <span class="title">{{ part.filename }}<small>{{ part.assetCount }} 项资产 · {{ part.imageCount }} 张图 · {{ part.audioCount }} 段音频</small></span>
              <button type="button" class="btn" :disabled="busy" @click="download(i)">{{ downloaded.has(i) ? '再次下载' : '下载' }}</button>
            </div>
          </div>
        </template>
        <template v-else-if="scope !== 'all'">
          <div class="choices">
            <input v-model.trim="search" type="search" class="input" :placeholder="scope === 'episodes' ? '搜索集号或标题' : '搜索名称或类型'">
            <button type="button" class="btn btn-sm" :disabled="busy" @click="selected = [...new Set([...selected, ...rows.map(row => row.id)])]">全选结果</button>
            <button type="button" class="btn btn-sm" :disabled="busy" @click="selected = []">清空</button>
          </div>
          <div class="rows">
            <label v-for="row in rows" :key="row.id" class="row">
              <input v-model="selected" type="checkbox" :value="row.id" :disabled="busy">
              <span class="title">{{ row.label }}</span>
            </label>
            <p v-if="!rows.length">没有符合条件的{{ scope === 'assets' ? '资产' : '分集' }}</p>
          </div>
        </template>
        <p v-else>将导出全部 {{ assets.length }} 项资产及其分集关联，不包含剧本正文、分镜或视频。</p>
      </template>
      <template v-else>
        <input ref="picker" type="file" hidden accept=".zip" @change="selectFile">
        <div class="choices">
          <button type="button" class="btn" :disabled="busy" @click="picker?.click()">{{ file ? '重新选择' : '选择 ZIP 数据包' }}</button>
          <span>{{ file?.name || '也可选择完整 ZIP 制作包，仅导入其中的资产。多包按编号依次导入。' }}</span>
        </div>
        <template v-if="preview">
          <strong>新增 {{ preview.assets.createCount }} 项 · 匹配 {{ preview.assets.reuseCount }} 项 · 随包图片 {{ preview.assets.bundledImageCount }} · 音频 {{ preview.assets.bundledAudioCount }}</strong>
          <label v-if="preview.matched.length">
            <input v-model="restore" :disabled="busy" type="checkbox">
            按集号补充 {{ preview.matched.length }} 集关联（第 {{ preview.matched.join('、') }} 集）
          </label>
          <p v-if="preview.missing.length">未找到第 {{ preview.missing.join('、') }} 集，仅加入项目资产库。</p>
          <p v-for="warning in preview.warnings" :key="warning">{{ warning }}</p>
          <p>默认仅补缺。勾选「覆盖」会用包内提供的图片、提示词、音色、音频和底图关联替换对应内容。</p>
          <input v-model.trim="search" class="input" type="search" placeholder="搜索资产名称或类型">
          <div class="rows">
            <div v-for="row in previewRows" :key="row.kind + ':' + row.name" class="row">
              <small>{{ packAssetKindLabel(row.kind) }}</small>
              <span class="title">{{ row.name }}</span>
              <small>{{ row.hasBundledImage ? '图片' : '' }} {{ row.hasBundledAudio ? '音频' : '' }}</small>
              <label v-if="row.existingId"><input v-model="overwrite" type="checkbox" :value="row.existingId" :disabled="busy"> 覆盖</label>
              <span v-else>新增</span>
            </div>
          </div>
        </template>
      </template>
      <p v-if="error" role="alert">{{ error }}</p>
    </div>
    <footer>
      <span aria-live="polite">{{ status }}</span>
      <button type="button" class="btn" :disabled="busy" @click="emit('close')">{{ plan ? '完成' : '取消' }}</button>
      <button v-if="plan" type="button" class="btn" :disabled="busy" @click="plan = null; error = ''">重新选择</button>
      <button v-else-if="importing" type="button" class="btn btn-primary" :disabled="busy || !preview" @click="commit">确认导入</button>
      <button v-else type="button" class="btn btn-primary" :disabled="busy || !(scope === 'all' ? assets.length : selected.length)" @click="prepare">打包导出</button>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import {
  commitAssetTransfer, downloadAssetTransfer, packAssetKindLabel, planAssetTransfer, previewAssetTransfer,
  type PackCommitSummary, type TransferPlan, type TransferPreview, type TransferScope,
} from '~/utils/scriptVideoPackImport'

const props = defineProps<{
  projectId: string
  projectTitle: string
  importing: boolean
  assets: readonly { id: string; name: string; kind: string }[]
  episodes: readonly { id: string; number: number; title: string }[]
}>()
const emit = defineEmits<{ close: []; imported: [summary: PackCommitSummary]; busy: [value: boolean] }>()
const scopes = [{ value: 'all', label: '全部资产' }, { value: 'episodes', label: '按分集' }, { value: 'assets', label: '指定资产' }] as const
const scope = ref<TransferScope['scope']>('all')
const selected = ref<string[]>([])
const search = ref('')
const plan = ref<TransferPlan | null>(null)
const downloaded = ref(new Set<number>())
const picker = ref<HTMLInputElement>()
const file = ref<File>()
const preview = ref<TransferPreview>()
const restore = ref(true)
const overwrite = ref<string[]>([])
const error = ref('')
const progress = ref('')
const busy = computed(() => !!progress.value)
const status = computed(() => {
  if (busy.value) return progress.value
  if (props.importing) return preview.value ? '已选覆盖 ' + overwrite.value.length + ' 项' : '支持资产包或制作包 ZIP'
  if (plan.value) return '已请求下载 ' + downloaded.value.size + ' / ' + plan.value.parts.length
  return scope.value === 'all' ? '全部资产' : '已选 ' + selected.value.length + (scope.value === 'episodes' ? ' 集' : ' 项')
})
const matches = (s: string) => s.toLowerCase().includes(search.value.toLowerCase())
const rows = computed(() => (scope.value === 'episodes'
  ? props.episodes.map(ep => ({ id: ep.id, label: '第 ' + ep.number + ' 集 · ' + ep.title }))
  : props.assets.map(a => ({ id: a.id, label: packAssetKindLabel(a.kind) + ' · ' + a.name }))
).filter(row => matches(row.label)))
const previewRows = computed(() => preview.value?.assets.items.filter(a => matches(packAssetKindLabel(a.kind) + a.name)))
const selection = computed<TransferScope>(() => scope.value === 'all' ? { scope: 'all' } : { scope: scope.value, ids: selected.value })

function switchScope(next: TransferScope['scope']) {
  if (scope.value === next) return
  scope.value = next
  selected.value = []
  search.value = error.value = ''
}
async function run(label: string, fn: () => Promise<void>) {
  if (busy.value) return
  progress.value = label
  error.value = ''
  emit('busy', true)
  try { await fn() } catch (e) {
    error.value = (e as Error).message || '操作失败，请重试'
  } finally {
    progress.value = ''
    emit('busy', false)
  }
}
async function savePart(i: number) {
  await downloadAssetTransfer(props.projectId, selection.value, plan.value!.revision, i)
  downloaded.value.add(i)
}
function download(i: number) {
  return run('正在下载…', () => savePart(i))
}
function prepare() {
  return run('正在打包…', async () => {
    downloaded.value.clear()
    plan.value = await planAssetTransfer(props.projectId, selection.value)
    if (plan.value.parts.length === 1) await savePart(0)
  })
}
function selectFile(event: Event) {
  const input = event.target as HTMLInputElement
  const next = input.files?.[0]
  input.value = ''
  if (!next) return
  file.value = next
  preview.value = undefined
  overwrite.value = []
  search.value = ''
  return run('正在检查数据包…', async () => {
    if (next.size > 128 * 1024 * 1024) throw new Error('单包不能超过 128 MB')
    preview.value = await previewAssetTransfer(props.projectId, next)
  })
}
function commit() {
  if (!file.value || !preview.value) return
  return run('正在导入…', async () => {
    const s = await commitAssetTransfer(props.projectId, file.value!, overwrite.value, restore.value)
    toast.success(`新增 ${s.createdAssets} 项，复用 ${s.reusedAssets} 项，关联 ${s.linkedEpisodes} 集`)
    if (s.warnings.length) toast.warning(s.warnings.join('；'))
    emit('imported', s)
  })
}
</script>

<style scoped>
.transfer,.body,.rows { display:flex; flex-direction:column; min-height:0 }
.body { padding:20px 24px; overflow:auto; gap:14px; color:var(--text-2); font-size:13px; overflow-wrap:anywhere }
strong,.title { color:var(--text-1) }
.heading { display:grid; gap:5px }
.heading strong { font-size:16px }
.choices,.row,footer { display:flex; align-items:center; gap:10px; flex-wrap:wrap }
.choices .input,.title,footer span { flex:1; min-width:110px }
.rows { overflow:auto; max-height:38vh; min-height:90px; border:1px solid var(--border); border-radius:var(--radius-md) }
.row { padding:10px 12px; border-bottom:1px solid var(--border) }
.row:last-child { border:0 }
.row:hover,.row:has(:checked),[aria-pressed=true] { background:var(--bg-subtle); color:var(--accent) }
[aria-pressed=true] { border-color:var(--accent) }
input[type=checkbox] { accent-color:var(--accent); vertical-align:middle }
small { display:block; color:var(--text-3); margin-top:2px }
label { cursor:pointer }
p { margin:0; line-height:1.6 }
[role=alert] { color:var(--danger,#ef7777) }
footer { padding:14px 24px; border-top:1px solid var(--border); color:var(--text-2); font-size:12px }
</style>
