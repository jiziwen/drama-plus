<template>
  <Teleport to="body">
    <div v-if="open" class="overlay" @click.self="emit('close')">
      <div
        class="dialog dps-modal"
        role="dialog"
        aria-modal="true"
        aria-label="安装小李短剧万能推送 Skill"
        @keydown.esc.stop.prevent="emit('close')"
      >
        <div class="dialog-head dps-head">
          <div>
            <div class="dialog-title">安装万能推送 Skill（drama-plus-push）</div>
            <div class="dialog-sub">
              装一次，以后不用选套装！随便怎么和 AI 聊完剧本、资产或分镜，说一句「推到小李短剧」即可无损格式转换并直推到「04 剧本转视频」。
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" aria-label="关闭" @click="emit('close')">
            <X :size="15" />
          </button>
        </div>

        <div class="dialog-body dps-body">
          <!-- 核心卖点 3 条大白话 -->
          <div class="dps-highlights">
            <div class="dps-hl-item">
              <strong>只改格式，不动内容</strong>
              <span>100% 保留你聊好的剧情、台词、人设和镜头创意，绝不擅自改写。</span>
            </div>
            <div class="dps-hl-item">
              <strong>不挑工具与创作 Skill</strong>
              <span>支持 Agy / Codex / Claude Code / Cursor，不管之前用什么规则写的都能推。</span>
            </div>
            <div class="dps-hl-item">
              <strong>安全直推剧本转视频</strong>
              <span>仅推送项目剧本、资产和分镜，自动对齐项目资产名，不改动线上规则库。</span>
            </div>
          </div>

          <!-- 方式 1：最傻瓜一键复制安装口令 -->
          <div class="dps-card is-primary">
            <div class="dps-card-head">
              <span class="dps-badge">推荐 · 10 秒装好</span>
              <strong>方式 1：一键复制安装口令（发给 AI 自动装成全局 Skill）</strong>
            </div>
            <p class="dps-card-desc">
              点下方按钮复制，直接粘贴发给 Agy / Codex / Claude Code。AI 会自动把 <code>drama-plus-push</code> 装进全局 Skill 目录并绑定你的当前账号——以后在电脑任意文件夹、任何新对话窗口都能直接推送。
            </p>
            <div class="dps-card-actions">
              <button
                type="button"
                class="btn btn-primary"
                :disabled="copying"
                @click="handleCopyInstall"
              >
                <LoaderCircle v-if="copying" :size="14" class="animate-spin" />
                <Copy v-else :size="14" />
                <span>{{ copying ? '正在签发绑定码并复制…' : '一键复制安装口令（发给 AI 即装）' }}</span>
              </button>
            </div>
          </div>

          <!-- 方式 2：下载 .zip 压缩包 -->
          <div class="dps-card">
            <div class="dps-card-head">
              <span class="dps-badge is-muted">手动安装 / 发群分发</span>
              <strong>方式 2：下载万能推送 Skill 压缩包（.zip）</strong>
            </div>
            <p class="dps-card-desc">
              内含 <code>SKILL.md</code>、格式适配表与纯 Node 单文件桥接器 <code>drama-bridge.mjs</code>。下载后可直接发给同事，或直接拖给 AI 说“帮我把这个压缩包装成全局 Skill”。
            </p>
            <label class="dps-check">
              <input v-model="embedToken" type="checkbox" :disabled="downloading" />
              <span>同时内嵌我的当前账号凭证（个人解压即用免绑定；发群分享给同事时请勿勾选）</span>
            </label>
            <div class="dps-card-actions">
              <button
                type="button"
                class="btn"
                :disabled="downloading"
                @click="handleDownloadZip"
              >
                <LoaderCircle v-if="downloading" :size="14" class="animate-spin" />
                <Download v-else :size="14" />
                <span>{{ downloading ? '正在打包下载…' : embedToken ? '下载个人开箱即用包 (.zip)' : '下载通用分享包 (.zip)' }}</span>
              </button>
            </div>
          </div>

          <div class="dps-usage">
            <Send :size="14" class="dps-usage-icon" />
            <div>
              <strong>装好后怎么用？</strong>
              <span>以后不管你在哪聊完剧本、角色资产或分镜，直接跟 AI 说：<em>「帮我把刚才聊好的剧本 / 资产 / 分镜推送到小李短剧」</em>，AI 会自动确认项目名并推送入库。</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Copy, Download, LoaderCircle, Send, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import {
  copyInstallPushSkillPrompt,
  downloadDramaPushSkillZipApi,
} from '~/utils/dramaSkills'

defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const copying = ref(false)
const downloading = ref(false)
const embedToken = ref(false)

async function handleCopyInstall() {
  if (copying.value) return
  copying.value = true
  try {
    await copyInstallPushSkillPrompt()
    toast.success('安装口令已复制！粘贴发给 Agy / Codex / Claude Code 即可自动装好并绑定')
  } catch (err) {
    toastError(err, '生成安装口令失败')
  } finally {
    copying.value = false
  }
}

async function handleDownloadZip() {
  if (downloading.value) return
  downloading.value = true
  try {
    await downloadDramaPushSkillZipApi(embedToken.value)
    toast.success(embedToken.value ? '已下载带个人凭证的开箱即用 Skill 包' : '已下载通用万能推送 Skill 压缩包')
  } catch (err) {
    toastError(err, '下载 Skill 压缩包失败')
  } finally {
    downloading.value = false
  }
}
</script>

<style scoped>
.dps-modal {
  width: min(680px, 92vw);
  max-height: 86vh;
  display: flex;
  flex-direction: column;
}
.dps-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dps-body { display: flex; flex-direction: column; gap: 14px; overflow-y: auto; }
.dps-highlights {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.dps-hl-item {
  padding: 10px 11px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dps-hl-item strong { font-size: 12px; color: var(--text-0); }
.dps-hl-item span { font-size: 11px; line-height: 1.45; color: var(--text-2); }
.dps-card {
  padding: 13px 15px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.dps-card.is-primary {
  border-color: color-mix(in srgb, var(--accent) 48%, var(--border));
  background: color-mix(in srgb, var(--accent) 7%, var(--bg-subtle));
}
.dps-card-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; color: var(--text-0); }
.dps-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent);
}
.dps-badge.is-muted {
  background: var(--surface-raised);
  color: var(--text-2);
  border: 1px solid var(--border);
}
.dps-card-desc { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-2); }
.dps-card-desc code { font-size: 11px; padding: 1px 5px; border-radius: 4px; background: var(--surface-raised); color: var(--text-1); }
.dps-check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--text-2);
  cursor: pointer;
}
.dps-card-actions { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
.dps-usage {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border-radius: 9px;
  border: 1px dashed var(--border);
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-2);
}
.dps-usage-icon { color: var(--accent); margin-top: 2px; flex-shrink: 0; }
.dps-usage strong { color: var(--text-0); margin-right: 4px; }
.dps-usage em { font-style: normal; color: var(--accent); font-weight: 500; }
@media (max-width: 640px) {
  .dps-highlights { grid-template-columns: 1fr; }
}
</style>
