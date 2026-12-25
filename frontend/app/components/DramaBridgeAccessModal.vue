<template>
  <Teleport to="body">
    <div v-if="open" class="overlay" @click.self="emit('close')">
      <div
        class="dialog dba-modal"
        role="dialog"
        aria-modal="true"
        aria-label="团队零代码 Agent 接入指南"
        @keydown.esc.stop.prevent="emit('close')"
      >
        <div class="dialog-head dba-head">
          <div>
            <div class="dialog-title">团队零代码 Agent 接入（Antigravity / Codex / Claude Code）</div>
            <div class="dialog-sub">无需项目源码、无需 Git、无需安装 Python —— 同事打开任意空文件夹粘贴指令即可开工。</div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" @click="emit('close')">
            <X :size="15" />
          </button>
        </div>

        <div class="dialog-body dba-body">
          <div class="dba-steps">
            <div class="dba-step">
              <span class="dba-step-num">1</span>
              <div>
                <strong>新建任意空文件夹并打开 Agent</strong>
                <p>电脑只需装有 Node.js（≥ 20）。不会装环境的同事可先复制下方「环境自检话术」发给 AI，让 AI 一步步引导装好。</p>
                <button type="button" class="btn btn-sm dba-inline-btn" @click="copyEnvCheckPrompt">
                  <Copy :size="13" /> 复制首次环境自检话术
                </button>
              </div>
            </div>

            <div class="dba-step">
              <span class="dba-step-num">2</span>
              <div>
                <strong>一键连接空文件夹（自动拉取网站全部 Skill 与执行脚本）</strong>
                <p v-if="isLocalSite">无需先选画风或小说，点下方按钮复制后粘给空文件夹里的 AI，AI 会自动拉取单文件纯 Node 桥接器与本站全套 Skill，之后直接打字就能改规则或开新剧。</p>
                <p v-else>无需先选画风或小说，点下方按钮复制后粘给空文件夹里的 AI，AI 会自动拉取单文件纯 Node 桥接器与本站全套只读规则，之后可直接聊剧本、提资产、转分镜并推送剧集制作包。</p>
                <button type="button" class="btn btn-sm btn-primary dba-inline-btn" :disabled="quickConnecting" @click="copyQuickConnect">
                  <Copy :size="13" /> {{ quickConnecting ? '正在签发绑定码并复制…' : '一键复制「连接空文件夹」指令' }}
                </button>
              </div>
            </div>

            <div class="dba-step">
              <span class="dba-step-num">3</span>
              <div v-if="isLocalSite">
                <strong>双向实时同步：聊剧本 / 改规则都能直接推回网页</strong>
                <p>支持「先聊剧本再推送」；本地开发环境支持跟 AI 对话改规则并自动推回网页查看对比。</p>
              </div>
              <div v-else>
                <strong>一文件夹一沙盒：本地文件夹内可自由调规则，线上公共库只读保护</strong>
                <p>拉取后可在当前本地文件夹内让 AI 自由调整规则（改动仅保存在该文件夹，换新文件夹拉取仍是线上最新标准严规则）；禁止通过 Agent 推回改写线上公共库，最终剧集成果通过 <code>push-pack</code> 推回线上项目。</p>
              </div>
            </div>
          </div>

          <div class="dba-token-box">
            <div class="dba-token-top">
              <div>
                <strong>个人备用接入码与设备管理</strong>
                <div class="dba-token-meta">
                  <template v-if="loading">正在读取接入状态…</template>
                  <template v-else-if="status?.activeCount">
                    当前账号{{ status.username ? `（${status.username}）` : '' }}已绑定
                    <strong>{{ status.activeCount }}</strong> 台设备
                    <span v-if="status.latestPrefix">· 最新前缀 <code>{{ status.latestPrefix }}</code></span>
                  </template>
                  <template v-else>当前尚未绑定远程设备（复制一次开工指令给 AI 后会自动完成绑定）</template>
                </div>
              </div>
              <div class="dba-token-actions">
                <button type="button" class="btn btn-sm" :disabled="rotating" @click="generateFreshToken(false)">
                  <KeyRound :size="13" /> 生成备用接入码
                </button>
                <button
                  v-if="status?.activeCount"
                  type="button"
                  class="btn btn-sm btn-danger"
                  :disabled="rotating"
                  @click="confirmRevokeOpen = true"
                >
                  <RotateCcw :size="13" /> 吊销全部设备
                </button>
              </div>
            </div>

            <div v-if="newlyIssuedToken" class="dba-issued">
              <div class="dba-issued-tip">备用个人接入码（仅本次显示，点击即可复制手动绑定命令）：</div>
              <div class="dba-issued-row">
                <code class="dba-code">{{ manualBindCommand }}</code>
                <button type="button" class="btn btn-sm btn-primary" @click="copyManualBind">
                  <Copy :size="13" /> 复制
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <ConfirmDialog
      :open="confirmRevokeOpen"
      title="确认吊销全部已绑定设备并重置？"
      message="重置后，你之前在其他电脑/文件夹绑定的长效凭证会立即失效；下次在该电脑从网页复制一次开工指令即可重新自动绑定。"
      :loading="rotating"
      @cancel="confirmRevokeOpen = false"
      @confirm="generateFreshToken(true)"
    />
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Copy, KeyRound, RotateCcw, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import { toastError } from '~/composables/useToast'
import {
  copyQuickConnectWorkspacePrompt,
  fetchDramaBridgeTokenStatusApi,
  rotateDramaBridgePersonalTokenApi,
  type DramaBridgeTokenStatus,
} from '~/utils/dramaSkills'
import { isLocalStudioOrigin } from '~/utils/dramaSkillPrompts'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const loading = ref(false)
const rotating = ref(false)
const quickConnecting = ref(false)
const confirmRevokeOpen = ref(false)
const status = ref<DramaBridgeTokenStatus | null>(null)
const newlyIssuedToken = ref('')

const serverOrigin = computed(() =>
  typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://shuiqing.tech',
)
const isLocalSite = computed(() => isLocalStudioOrigin(serverOrigin.value))

const manualBindCommand = computed(() =>
  newlyIssuedToken.value
    ? `node drama-bridge.mjs bind --server "${serverOrigin.value}" --token "${newlyIssuedToken.value}"`
    : '',
)

async function loadStatus() {
  loading.value = true
  try {
    status.value = await fetchDramaBridgeTokenStatusApi()
  } catch (err) {
    toastError(err, '读取接入状态失败')
  } finally {
    loading.value = false
  }
}

watch(() => props.open, (isOpen) => {
  if (!isOpen) return
  newlyIssuedToken.value = ''
  loadStatus()
})

async function generateFreshToken(revokeExisting: boolean) {
  rotating.value = true
  try {
    const res = await rotateDramaBridgePersonalTokenApi(revokeExisting)
    newlyIssuedToken.value = res.token
    confirmRevokeOpen.value = false
    await loadStatus()
    toast.success(revokeExisting ? '已吊销旧设备并生成新接入码' : '已生成新的备用接入码')
  } catch (err) {
    toastError(err, '生成接入码失败')
  } finally {
    rotating.value = false
  }
}

async function copyEnvCheckPrompt() {
  const text = '请帮我检查当前电脑是否已安装 Node.js（需要 v20 或更高版本）。如果已经装好请告诉我可以直接粘贴小李短剧的开工指令；如果还没安装，请一步步引导（或帮我自动安装）Node.js LTS 版本，不需要安装 Python 或任何项目代码。'
  await navigator.clipboard.writeText(text)
  toast.success('环境自检话术已复制！粘给 Antigravity 或 Codex 即可')
}

async function copyQuickConnect() {
  if (quickConnecting.value) return
  quickConnecting.value = true
  try {
    await copyQuickConnectWorkspacePrompt()
    toast.success('空文件夹连接指令已复制！粘给 AI 即可自动同步全站 Skill')
    emit('close')
  } catch (err) {
    toastError(err, '复制连接指令失败')
  } finally {
    quickConnecting.value = false
  }
}

async function copyManualBind() {
  if (!manualBindCommand.value) return
  await navigator.clipboard.writeText(manualBindCommand.value)
  toast.success('手动绑定命令已复制')
}
</script>

<style scoped>
.dba-modal { width: 580px; max-width: calc(100vw - 32px); }
.dba-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dba-body { display: flex; flex-direction: column; gap: 14px; }
.dba-steps { display: flex; flex-direction: column; gap: 10px; }
.dba-step { display: flex; gap: 11px; padding: 11px 13px; border-radius: var(--radius-md, 10px); border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); }
.dba-step-num { width: 22px; height: 22px; border-radius: 999px; background: var(--accent); color: #fff; font-size: 12px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; margin-top: 1px; }
.dba-step strong { display: block; font-size: 13px; color: var(--text-0); margin-bottom: 3px; }
.dba-step p { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-2); }
.dba-inline-btn { margin-top: 7px; }
.dba-token-box { padding: 12px 13px; border-radius: var(--radius-md, 10px); border: 1px solid var(--border); background: var(--bg-0); display: flex; flex-direction: column; gap: 10px; }
.dba-token-top { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.dba-token-top strong { font-size: 13px; color: var(--text-0); }
.dba-token-meta { font-size: 12px; color: var(--text-2); margin-top: 3px; }
.dba-token-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dba-issued { padding: 10px; border-radius: 8px; border: 1px dashed var(--accent); background: var(--accent-bg); display: flex; flex-direction: column; gap: 6px; }
.dba-issued-tip { font-size: 11.5px; color: var(--text-1); }
.dba-issued-row { display: flex; align-items: center; gap: 8px; }
.dba-code { flex: 1; min-width: 0; padding: 6px 8px; border-radius: 6px; background: var(--bg-0); border: 1px solid var(--border); font-size: 11.5px; color: var(--text-0); overflow-x: auto; white-space: nowrap; }
</style>
