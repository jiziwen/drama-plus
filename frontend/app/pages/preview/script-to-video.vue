<template>
  <div ref="workspace" class="video-preview-page">
    <h1 class="vp-page-title">剧本转视频</h1>
    <ScriptVideoPreviewProjectBar
      :projects="projects"
      :project-id="selectedProjectId"
      :deleting-project-id="deletingProjectId"
      :episodes="episodeOptions"
      :episode-id="episodeOpen ? selectedEpisodeId : ''"
      :deleting-episode-id="deletingEpisodeId"
      :reordering-episode="reorderingEpisode"
      :selecting-episode="episodeNavigationBusy"
      @project="selectProject"
      @delete-project="deleteProject"
      @episode="selectEpisode"
      @move-episode="moveEpisode"
      @delete-episode="requestEpisodeDeletion"
      @add-episode="addEpisode"
    >
      <template #episode-status>
        <BaseSelect v-if="episodeOpen" v-model="episodeProgressSelection" class="vp-episode-status"
          :options="episodeProgressOptions" :searchable="false" :disabled="episodeNavigationBusy"
          variant="inspector" aria-label="修改分集状态" title="修改分集状态" menu-class="vp-workspace-menu" />
      </template>
      <template #workflow>
        <nav v-if="episodeOpen" class="vp-workflow" aria-label="剧本转视频流程">
          <button v-for="item in stages" :key="item.id" type="button" :class="{ active: stage === item.id }"
            :aria-current="stage === item.id ? 'step' : undefined" @click="navigateStage(item.id)">
            <Images v-if="item.id === 'materials'" :size="14" aria-hidden="true" />
            <MonitorPlay v-else :size="14" aria-hidden="true" />{{ item.label }}
          </button>
        </nav>
      </template>
      <template #actions>
        <div class="vp-workspace-actions">
          <div v-if="episodeOpen" class="vp-preview-notice"
            :class="{ 'vp-preview-notice--running': noticeMotionKey, 'vp-preview-notice--error': currentSaveError || draftWarning || (currentAIError && !currentTextRun) }">
            <LoaderCircle v-if="loadingProjects || savingProjects.has(currentProject.id) || busy || currentTextRun"
              :size="13" class="animate-spin" aria-hidden="true" />
            <ShieldCheck v-else :size="13" aria-hidden="true" />
            <span class="vp-notice-copy">
              <span role="status" :title="workspaceStatus">{{ workspaceStatus }}</span>
              <i v-if="noticeMotionKey" :key="noticeMotionKey" class="vp-notice-sweep" aria-hidden="true" />
            </span>
            <button v-if="currentSaveError" type="button" @click="retrySave">重试同步</button>
            <button v-if="currentAIError && !loadingProjects && !loadError" type="button" @click="dialog = 'ai-error'">查看错误详情</button>
            <button v-if="currentTextRun && !(stage === 'production' && editorTab === 'revise' && activeRevisionState)"
              type="button" :disabled="currentTextRun.cancelRequested" @click="cancelTextGeneration">
              {{ currentTextRun.cancelRequested ? '正在取消…' : '取消生成' }}
            </button>
            <button v-else-if="currentExtractionJob?.status === 'running'"
              type="button" :disabled="assetExtractionCanceling" @click="cancelAssetExtraction(currentExtractionJob.id)">
              {{ assetExtractionCanceling ? '取消中…' : '取消提取' }}
            </button>
          </div>
          <button v-if="!episodeOpen && !noProjects" type="button" class="btn btn-sm vp-quick-import"
            :disabled="loadingProjects || episodeNavigationBusy || !!loadError" aria-haspopup="dialog" @click="openScriptImport">
            <FileText :size="14" />导入剧本
          </button>
          <button
            v-if="episodeOpen"
            type="button"
            class="btn btn-sm vp-project-assets"
            :class="{ 'is-generating': projectGeneratingAssetsCount > 0 || !!assetImportProgress }"
            :aria-label="assetImportProgress ? `项目资产（${assetImportProgress.label}）` : projectGeneratingAssetsCount ? `项目资产（${projectGeneratingAssetsCount} 项生成中）` : '项目资产'"
            :title="assetImportProgress ? `项目资产 · ${assetImportProgress.label}` : projectGeneratingAssetsCount ? `项目资产 · ${projectGeneratingAssetsCount} 项生成中` : '项目资产'"
            aria-haspopup="dialog"
            @click="dialog = 'assets'"
          >
            <LoaderCircle v-if="assetImportProgress || projectGeneratingAssetsCount" :size="14" class="animate-spin" aria-hidden="true" />
            <Images v-else :size="14" aria-hidden="true" />
            <span>项目资产</span>
            <em v-if="assetImportProgress" class="vp-project-assets-status" role="status">
              {{ assetImportProgress.phase === 'uploading' && assetImportProgress.total ? `导入中 ${assetImportProgress.done}/${assetImportProgress.total}` : '导入中…' }}
            </em>
            <em v-else-if="projectGeneratingAssetsCount" class="vp-project-assets-status" role="status">生成中 {{ projectGeneratingAssetsCount }}</em>
          </button>
          <button
            ref="workspaceActionsTrigger"
            type="button"
            class="btn btn-sm vp-project-settings-btn"
            aria-haspopup="dialog"
            @click="openProjectSettingsDialog('general')"
          >
            <SlidersHorizontal :size="14" aria-hidden="true" />
            <span>项目设置</span>
          </button>
        </div>
      </template>
    </ScriptVideoPreviewProjectBar>

    <div v-if="noProjects" class="vp-empty vp-panel">
      <h2>暂无项目</h2>
      <p>创建一个剧本转视频项目，然后导入单集或多集剧本即可开始制作。</p>
      <button type="button" class="btn btn-primary" @click="openProjectDialog()">新建项目</button>
    </div>
    <div v-else-if="!episodeOpen" class="vp-empty vp-panel" role="status">
      <p>{{ loadingProjects ? '正在加载项目…' : loadError || (selectingEpisode ? '正在进入分集…' : episodeAccessNotice || (episodeOptions.length ? '请选择要制作的分集。' : '暂无分集。可新增分集或导入剧本。')) }}</p>
    </div>
    <div
      v-if="episodeOpen && stage === 'materials'"
      class="vp-materials vp-panel"
      :inert="loadingProjects || !!loadError || deletingProjectId === currentProject.id"
    >
      <section class="vp-script-editor">
        <div class="vp-section-header">
          <div>
            <h2>第 {{ currentEpisode.number }} 集剧本</h2>
          </div>
          <div class="vp-material-head-actions">
            <button type="button" class="btn btn-sm"
              :disabled="episodeNavigationBusy || savingProjects.has(currentProject.id)"
              @click="retrySave">
              {{ savingProjects.has(currentProject.id) ? '正在同步…' : '立即保存' }}
            </button>
            <button
              type="button"
              class="btn btn-sm"
              :disabled="busy || episodeNavigationBusy"
              aria-haspopup="dialog"
              @click="openScriptImport"
            >
              <FileText :size="13" aria-hidden="true" />导入剧本
            </button>
          </div>
        </div>
        <input
          v-model="episodeTitle"
          class="input vp-project-title"
          aria-label="分集标题"
        /><textarea
          v-model="script"
          :readonly="busy"
          class="textarea vp-script-textarea"
          aria-label="剧本内容"
          placeholder="粘贴本集剧本，或点击「导入剧本」导入单集 / 多集剧本（支持 .txt / .md / .docx / 文件夹 / ZIP）…"
        />
        <div class="vp-editor-foot">
          <span>
            {{ script.length }} 字 ·
            {{ hasStoryboard && scriptDraftEdited
              ? '剧本已修改，仍可使用已有分镜制作；如需按新稿重排，可重新生成分镜。'
              : !script.trim() ? '待导入剧本'
              : currentEpisode.confirmed || hasStoryboard ? '剧本已确认'
              : currentEpisode.assetExtractionReady ? '资产已提取，可生成分镜' : '请先提取本集资产，核对后再生成分镜' }}
            <template v-if="currentEpisode.sourceChapters?.length"> · 来源 {{ sourceChapterCount(currentEpisode.sourceChapters) }} 章</template>
          </span>
        </div>
        <ScriptVideoEpisodeActions
          :episode-id="currentEpisode.id"
          :has-script="!!script.trim()"
          :has-storyboard="hasStoryboard"
          :asset-extraction-ready="!!currentEpisode.assetExtractionReady"
          :has-episode-assets="episodeAssets.length > 0"
          :disabled="deletingProjectId === currentProject.id || episodeNavigationBusy || !canEditSharedProject"
          :text-options="textOptions"
          :text-selection="projectTextSelection"
          :storyboard-mode="projectStoryboardMode"
          :custom-templates="storyboardTemplates"
          :asset-extraction-mode="projectAssetExtractionMode"
          :custom-asset-extraction-templates="assetExtractionTemplates"
          :combat-enabled="projectCombatEnabled"
          :combat-mode="projectCombatMode"
          :custom-combat-templates="combatTemplates"
          :extraction-job="currentEpisodeExtractionJob"
          :episode-count="currentProject.episodes.length"
          :pending-extraction-count="pendingExtractionEpisodeCount"
          :unstarted-pending-extraction-count="unstartedPendingExtractionCount"
          :running-extraction-count="runningExtractionJobs.length"
          :extraction-canceling="assetExtractionCanceling"
          :pending-storyboard-count="pendingStoryboardEpisodeCount"
          :unstarted-pending-storyboard-count="unstartedPendingStoryboardCount"
          :running-storyboard-count="runningStoryboardJobs.length"
          :batch-storyboard-canceling="batchStoryboardCanceling"
          :text-running="!!currentTextRun"
          :text-cancel-requested="!!currentTextRun?.cancelRequested"
          :applying-stale="!!applyingStaleJobId"
          :text-status-text="currentTextStatus"
          :storyboard-progress="aiProgress[episodeKey]"
          :storyboard-progress-text="currentProgressText"
          :ai-error="currentAIError"
          :ai-error-summary="currentAIError ? summarizeAIError(currentAIError) : ''"
          @update:text-selection="projectTextSelection = $event"
          @extract-episode="extractEpisodeAssets"
          @extract-all-episodes="extractAllPendingAssets()"
          @resume-extraction="resumeAssetExtraction"
          @cancel-extraction="cancelAssetExtraction"
          @cancel-all-extractions="cancelAllAssetExtractions()"
          @generate-storyboard="generateEpisodeStoryboard"
          @generate-all-storyboards="generateAllPendingStoryboards()"
          @cancel-all-storyboards="cancelAllBatchStoryboards()"
          @apply-stale="applyStaleStoryboard"
          @cancel-storyboard="cancelTextGeneration"
          @open-production="navigateStage('production')"
          @view-error="dialog = 'ai-error'"
          @open-settings="openProjectSettingsDialog('storyboard')"
        />
      </section>
      <section class="vp-material-assets">
        <div class="vp-section-header">
          <div>
            <div class="vp-material-assets-heading">
              <h2>本集资产</h2>
              <span v-if="episodeGeneratingAssetsCount" class="vp-asset-generating-pill" role="status">
                <LoaderCircle :size="11" class="animate-spin" aria-hidden="true" />生成中 {{ episodeGeneratingAssetsCount }}
              </span>
            </div>
            <p v-if="currentEpisode.assetPlan?.issues.length && (currentEpisode.assetExtractionReady || hasStoryboard) && (currentEpisode.confirmed || hasStoryboard) && !currentTextRun">
              {{ currentEpisode.assetPlan.issues.length }} 项资产关联待核对
            </p>
          </div>
          <div v-if="pendingExtractionEpisodeCount > 1 || runningExtractionJobs.length > 0" class="vp-material-head-actions">
            <button
              v-if="pendingExtractionEpisodeCount > 1"
              type="button"
              class="btn btn-sm"
              :disabled="deletingProjectId === currentProject.id || !canEditSharedProject || !unstartedPendingExtractionCount"
              @click="extractAllPendingAssets()"
            >
              <LoaderCircle v-if="runningExtractionJobs.length && !unstartedPendingExtractionCount" :size="13" class="animate-spin" aria-hidden="true" />
              <Sparkles v-else :size="13" aria-hidden="true" />
              {{ runningExtractionJobs.length && !unstartedPendingExtractionCount ? `一键提取中（${runningExtractionJobs.length} 集）` : `一键提取全部资产（${pendingExtractionEpisodeCount} 集）` }}
            </button>
            <button
              v-if="runningExtractionJobs.length > 1"
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="assetExtractionCanceling"
              @click="cancelAllAssetExtractions()"
            >
              {{ assetExtractionCanceling ? '取消中…' : `停止全部（${runningExtractionJobs.length}）` }}
            </button>
            <button
              v-else-if="runningExtractionJobs.length === 1"
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="assetExtractionCanceling"
              @click="cancelAssetExtraction(runningExtractionJobs[0].id)"
            >
              {{ assetExtractionCanceling ? '取消中…' : '取消提取' }}
            </button>
          </div>
        </div>
        <div class="vp-dropzone" :class="{ 'is-importing': assetImporting }" @dragover.prevent @drop.prevent="dropAssets">
          <LoaderCircle v-if="assetImporting" :size="24" class="animate-spin" aria-hidden="true" />
          <FolderOpen v-else :size="24" />
          <strong>{{
            assetImportProgress ? assetImportProgress.label : assetImporting ? '正在读取资产包…' : '导入整个素材文件夹或 ZIP'
          }}</strong>
          <span>仅保留最后的文件名，自动识别目录分类并按名称去重</span>
          <div v-if="assetImportProgress" class="vp-asset-import-progress vp-asset-import-progress-compact" role="status" aria-live="polite">
            <div class="vp-asset-import-progress-head">
              <span class="vp-asset-import-current">{{ assetImportProgress.currentName || assetImportProgress.label }}</span>
              <strong v-if="assetImportProgress.percent !== null">{{ assetImportProgress.percent }}%</strong>
            </div>
            <progress
              v-if="assetImportProgress.percent !== null"
              :value="assetImportProgress.percent"
              max="100"
              aria-label="资产导入进度"
            />
            <progress v-else aria-label="资产导入进度" />
            <div class="vp-asset-import-progress-meta">
              <span v-if="assetImportProgress.total">{{ assetImportProgress.done }} / {{ assetImportProgress.total }}</span>
              <span v-if="assetImportProgress.created">新增 {{ assetImportProgress.created }}</span>
              <span v-if="assetImportProgress.filled">补图 {{ assetImportProgress.filled }}</span>
              <span v-if="assetImportProgress.duplicated">去重跳过 {{ assetImportProgress.duplicated }}</span>
              <span v-if="assetImportProgress.failed" class="vp-asset-error">失败 {{ assetImportProgress.failed }}</span>
            </div>
          </div>
          <div class="vp-import-actions">
            <button
              class="btn btn-sm"
              :disabled="assetImporting || !canEditSharedProject"
              @click="assetFolderInput?.click()"
            >
              <FolderOpen :size="13" />导入文件夹
            </button>
            <button
              class="btn btn-sm"
              :disabled="assetImporting || !canEditSharedProject"
              @click="assetZipInput?.click()"
            >
              <Package :size="13" />导入 ZIP
            </button>
            <button
              class="btn btn-ghost btn-sm"
              :disabled="assetImporting || !canEditSharedProject"
              @click="assetInput?.click()"
            >
              选择图片
            </button>
          </div>
        </div>
        <ScriptVideoPreviewImportReport
          v-if="assetImportReport"
          v-bind="assetImportReport"
        />
        <div class="vp-asset-manage-tabs vp-episode-asset-tabs" role="tablist" aria-label="本集资产分类">
          <button
            v-for="(kind, index) in episodeAssetTabs"
            :id="`vp-episode-asset-tab-${kind.value}`"
            :key="kind.value"
            type="button"
            role="tab"
            :aria-selected="episodeAssetKind === kind.value"
            aria-controls="vp-episode-assets"
            :tabindex="episodeAssetKind === kind.value ? 0 : -1"
            :class="{ active: episodeAssetKind === kind.value }"
            @click="episodeAssetKind = kind.value"
            @keydown="onAssetTabKeydown($event, index, kind => episodeAssetKind = kind)"
          >{{ kind.label }}<span>{{ kind.count }}</span></button>
        </div>
        <div
          id="vp-episode-assets"
          role="tabpanel"
          :aria-labelledby="`vp-episode-asset-tab-${episodeAssetKind}`"
          :tabindex="visibleEpisodeAssetPackages.length ? undefined : 0"
        >
          <div v-if="visibleEpisodeAssetPackages.length" class="vp-material-grid">
            <section
              v-for="subject in visibleEpisodeAssetPackages"
              :key="subject.id"
              class="vp-episode-asset-package"
              :class="{ 'is-generating': !!subjectActiveWorkLabel(subject.versions) }"
            >
              <div
                class="vp-episode-asset-package-head"
                @click="subject.versions.length === 1 ? openAssetDetail(subject.versions[0]!.asset.id, $event) : toggleEpisodeAssetPackage(subject.id)"
              >
                <button
                  v-if="subject.versions[0]!.asset.image"
                  type="button"
                  class="vp-asset-package-cover vp-asset-preview-trigger"
                  :aria-label="`查看${subject.versions[0]!.asset.name}大图`"
                  aria-haspopup="dialog"
                  title="点击查看大图"
                  @click.stop="assetImagePreview?.open(subject.versions[0]!.asset.image, subject.versions[0]!.asset.name, $event.currentTarget)"
                >
                  <ScriptVideoPreviewAssetImage :asset="subject.versions[0]!.asset" />
                </button>
                <button
                  v-else
                  type="button"
                  class="vp-asset-package-cover vp-asset-package-cover-fallback"
                  :aria-label="subject.versions.length === 1 ? `管理${subject.versions[0]!.asset.name}` : `展开${subject.name}`"
                  @click.stop="subject.versions.length === 1 ? openAssetDetail(subject.versions[0]!.asset.id, $event) : toggleEpisodeAssetPackage(subject.id)"
                >
                  <ScriptVideoPreviewAssetImage :asset="subject.versions[0]!.asset" />
                </button>
                <button
                  type="button"
                  class="vp-asset-package-toggle vp-episode-asset-package-toggle"
                  :aria-expanded="subject.versions.length > 1 ? expandedEpisodeAssetPackages.has(subject.id) : undefined"
                  :aria-haspopup="subject.versions.length === 1 ? 'dialog' : undefined"
                  :title="subject.versions.length === 1 ? '点击进入编辑' : '点击展开查看全部版本'"
                  @click.stop="subject.versions.length === 1 ? openAssetDetail(subject.versions[0]!.asset.id, $event) : toggleEpisodeAssetPackage(subject.id)"
                >
                  <span class="vp-asset-package-heading">
                    <strong>{{ subject.name }}</strong>
                    <small>{{ kindLabel(subject.kind) }} · {{ subject.versions.length }} 项</small>
                    <span v-if="subjectActiveWorkLabel(subject.versions)" class="vp-asset-generating-pill" role="status">
                      <LoaderCircle :size="11" class="animate-spin" aria-hidden="true" />{{ subjectActiveWorkLabel(subject.versions) }}
                    </span>
                    <small v-else-if="subject.versions.some(v => needsAssetImagePrompt(v.asset))">待补提示词</small>
                  </span>
                  <ChevronRight :size="14" class="vp-asset-package-chevron" aria-hidden="true" />
                </button>
              </div>
              <div v-if="subject.versions.length > 1 && expandedEpisodeAssetPackages.has(subject.id)" class="vp-asset-package-items">
                <div v-for="{ asset, label } in subject.versions" :key="asset.id" class="vp-material-card">
                  <button
                    v-if="asset.image"
                    type="button"
                    class="vp-material-thumb vp-asset-preview-trigger"
                    :aria-label="`查看${asset.name}大图`"
                    aria-haspopup="dialog"
                    title="点击查看大图"
                    @click="assetImagePreview?.open(asset.image, asset.name, $event.currentTarget)"
                  >
                    <ScriptVideoPreviewAssetImage :asset="asset" />
                  </button>
                  <button type="button" class="vp-material-edit" :aria-label="`管理${asset.name}`" :title="asset.name" aria-haspopup="dialog" @click="openAssetDetail(asset.id, $event)">
                    <span v-if="!asset.image" class="vp-material-thumb"><ScriptVideoPreviewAssetImage :asset="asset" /></span>
                    <strong>{{ asset.name }}</strong>
                    <small v-if="label !== '默认' && label !== asset.name">{{ label }}</small>
                    <span v-if="assetActiveWorkLabel(asset)" class="vp-asset-generating-pill" role="status">
                      <LoaderCircle :size="11" class="animate-spin" aria-hidden="true" />{{ assetActiveWorkLabel(asset) }}
                    </span>
                    <small v-else-if="needsAssetImagePrompt(asset) || asset.imageStatus === 'delivery_pending' || (asset.imagePrompt && !asset.image)">{{ assetImageStatusLabel(asset) }}</small>
                  </button>
                </div>
              </div>
            </section>
          </div>
          <p v-else-if="episodeAssets.length" class="vp-field-hint">本集暂无此类资产。</p>
          <p v-else class="vp-field-hint">本集暂无关联资产。可点击左侧「提取本集资产」，或导入本地素材图。</p>
        </div>
        <div class="vp-material-footer-actions">
          <button type="button" class="btn vp-wide" :class="{ 'is-generating': projectGeneratingAssetsCount > 0 }" @click="dialog = 'assets'">
            <LoaderCircle v-if="projectGeneratingAssetsCount" :size="14" class="animate-spin" aria-hidden="true" />
            <Images v-else :size="14" />管理全部 {{ projectAssetPackages.length }} 个资产包<em v-if="projectGeneratingAssetsCount" class="vp-project-assets-status">生成中 {{ projectGeneratingAssetsCount }}</em>
          </button>
          <button type="button" class="btn" :disabled="!assets.length || exportingAssets" @click="exportProjectAssets">
            <LoaderCircle v-if="exportingAssets" :size="14" class="animate-spin" aria-hidden="true" />
            <Download v-else :size="14" aria-hidden="true" />
            {{ exportingAssets ? '打包中…' : '一键导出资产' }}
          </button>
        </div>
      </section>
    </div>

    <div v-else-if="episodeOpen" class="vp-production">
      <div
        ref="workbench"
        class="vp-workbench"
        :class="{ 'vp-workbench--resizing': resizingWorkbench }"
        :style="inspectorWidth === undefined ? undefined : { '--vp-inspector-width': `${usedInspectorWidth}px` }"
        :inert="deletingProjectId === currentProject.id"
      >
        <div ref="editingWarningEditor" class="vp-editor-panel vp-panel" tabindex="-1">
          <ScriptVideoPreviewEditor
            v-if="selectedCard"
            ref="segmentCheckEditor"
            :key="`${currentEpisode.id}:${selectedCard.id}`"
            v-model:tab="editorTab"
            v-model:editing-prompt="editingVideoPrompt"
            :card="selectedCard"
            :final-prompt="currentFinalPrompt"
            :resolve-final-prompt="resolveCurrentFinalPrompt"
            :frame-editor="frameEditor"
            :reference-panel-target="referencePanelTarget"
            :segment-checks-target="segmentChecksTarget"
            :completed-task-video-url="latestCompletedVideoUrls.get(selectedCard.id)"
            :video-versions="selectedVideoVersions"
            :promoting-video-version="promotingVideoVersion"
            :assets="assets"
            :episode-asset-ids="episodeAssetIds"
            :production="currentEpisode.production"
            :style-preset="currentProject.settings?.stylePreset"
            :video-provider="currentEpisode.modelProvider"
            :video-model="currentEpisode.modelName"
            :prompt-mode="videoPromptMode"
            :episode-id="currentEpisode.id"
            :episode-number="currentEpisode.number"
            :find-replace="findReplace"
            :segment-number="cards.findIndex((item) => item.id === selectedCard?.id) + 1"
            :segment-count="cards.length"
            :segment-start="cards.slice(0, cards.findIndex((item) => item.id === selectedCard?.id)).reduce((sum, item) => sum + item.duration, 0)"
            :can-upload-prompt-media="canEditSharedProject"
            :uploading-prompt-media="uploadingPromptMedia.get(currentProject.id)"
            :uploading-card-video="uploadingCardVideoId === selectedCard.id"
            @upload-prompt-media="uploadPromptMedia"
            @upload-card-video="triggerCardVideoUpload(selectedCard!)"
            :video-voice-warning="videoVoiceWarningForCard(selectedCard.id)"
            :recovering-video-delivery="isVideoDeliveryRecovery(videoGenerationTaskByCard.get(selectedCard.id))"
            :video-failure="selectedVideoFailure"
            :request-revision="revisionRequester"
            :revision-state="activeRevisionState"
            :revision-blocked="!!currentTextRun"
            :restored-revision="selectedRestoredRevision"
            @cancel-revision="cancelTextGeneration"
            @consume-restored-revision="clearRestoredRevision"
            :running="selectedVideoRunning"
            :queued="selectedCardQueued"
            :can-cancel-video="canCancelSelectedVideo"
            :canceling-video="selectedVideoCanceling"
            :jimeng-draft-only="isJimengDraftOnlyActive"
            :jimeng-draft-waiting="selectedJimengDraftWaiting"
            @update="updateCard"
            @generate="requestVideoGeneration([selectedCard!.id], { allowMissingReferences: true })"
            @regenerate="requestVideoGeneration([selectedCard!.id], { allowMissingReferences: true, forceRegenerate: true })"
            @cancel-video="cancelVideoGeneration(selectedVideoTask, selectedCard!.id)"
            @promote-video-version="promoteVideoVersion(selectedCard!.id, $event)"
            @export="exportCards([selectedCard!])"
            @retry-final-prompt="finalPromptRefresh++"
            @open-asset-detail="openAssetDetail"
          />
          <div v-else class="vp-empty">
            <Clapperboard :size="35" />
            <h2>为这场戏添加或导入分镜片段</h2>
            <div class="vp-empty-actions">
              <button type="button" class="btn btn-primary" @click="dialog = 'pack-import'">
                <Package :size="14" aria-hidden="true" />导入制作包
              </button>
              <button type="button" class="btn" @click="addCard">
                <Plus :size="14" aria-hidden="true" />添加片段
              </button>
            </div>
          </div>
        </div>

        <div
          class="vp-workbench-divider"
          role="separator"
          tabindex="0"
          aria-label="调整参考素材栏宽度"
          aria-orientation="vertical"
          :aria-controls="inspectorId"
          :aria-valuemin="INSPECTOR_MIN_WIDTH"
          :aria-valuemax="inspectorMaxWidth"
          :aria-valuenow="usedInspectorWidth"
          :aria-valuetext="`${usedInspectorWidth} 像素`"
          @pointerdown="startWorkbenchResize"
          @lostpointercapture="endWorkbenchResize"
          @keydown="resizeWorkbenchWithKey"
        />
        <aside :id="inspectorId" class="vp-inspector vp-panel" aria-label="本段参考与生成设置">
          <div ref="referenceScroller" class="vp-reference-scroll">
            <div ref="referencePanelTarget" class="vp-reference-target" />
            <div ref="segmentChecksTarget" class="vp-segment-checks-target" />
            <details v-if="episodeMaterialChecks.length || storyboardAdviceGroups.length" class="vp-episode-checks">
              <summary id="vp-episode-checks-summary">
                整集检查
              </summary>
              <ul v-if="episodeMaterialChecks.length" class="vp-episode-material-checks" aria-label="分段素材检查">
                <li v-for="row in episodeMaterialChecks" :key="row.cardId">
                  <div>
                    <strong>第 {{ row.number }} 段</strong>
                    <span v-if="row.confirmAssets">待确认参考素材</span>
                    <span v-else-if="row.advisoryAssets">参考素材待核对</span>
                    <span v-if="row.missingVoices.length">缺少角色音频（{{ row.missingVoices.join('、') }}）</span>
                  </div>
                  <button type="button" class="btn btn-ghost btn-sm" :aria-label="`查看第 ${row.number} 段检查`" @click="openSegmentCheck(row.cardId)">查看本段</button>
                </li>
              </ul>
              <div v-if="storyboardAdviceGroups.length" class="vp-storyboard-advice">
                <h3>分镜建议</h3>
                <details v-for="group in storyboardAdviceGroups" :key="group.cardId ?? ''">
                  <summary>{{ group.segmentNumber ? `第 ${group.segmentNumber} 段` : '整集' }} · {{ group.warnings.length }} 项</summary>
                  <ul>
                    <li v-for="issue in group.warnings" :key="JSON.stringify([issue.code, issue.message])">{{ issue.message }}</li>
                  </ul>
                  <button v-if="group.cardId" type="button" class="btn btn-ghost btn-sm" :aria-label="`查看第 ${group.segmentNumber} 段分镜`" @click="openWarningCard(group.cardId)">查看分镜</button>
                </details>
              </div>
            </details>
          </div>
          <details class="vp-generation-settings">
            <summary>
              <strong>生成设置</strong>
              <span class="vp-settings-selection" :title="videoSettingsSummary">{{ videoSettingsSummary }}</span>
              <ChevronDown :size="15" aria-hidden="true" />
            </summary>
            <div class="vp-settings-fields">
              <ScriptVideoPreviewModelSelect :key="episodeKey" v-model="videoModel" @change="setVideoModel" @loading="videoModelLoading = $event" />
              <div class="vp-two-fields">
                <div class="vp-field">
                  <label for="vp-generation-aspect-ratio">画幅</label>
                  <BaseSelect
                    v-model="aspectRatioSelection"
                    input-id="vp-generation-aspect-ratio"
                    :options="aspectRatioOptions"
                    :searchable="false"
                    variant="inspector"
                    aria-label="画幅"
                    menu-class="vp-workspace-menu"
                    :disabled="videoModelLoading || videoSelectionPending || !!selectedVideoRun"
                  />
                  <p v-if="aspectRatioHint" class="vp-field-hint">{{ aspectRatioHint }}</p>
                </div>
                <div class="vp-field">
                  <label for="vp-generation-resolution">分辨率</label>
                  <BaseSelect
                    v-model="videoResolution"
                    input-id="vp-generation-resolution"
                    aria-label="分辨率"
                    menu-class="vp-workspace-menu"
                    variant="inspector"
                    :options="videoResolutionOptions"
                    :searchable="false"
                    :disabled="!selectedCard || videoModelLoading || videoSelectionPending || !!selectedVideoRun"
                  />
                  <p v-if="videoResolutionHint" class="vp-field-hint">{{ videoResolutionHint }}</p>
                </div>
              </div>
              <div v-if="selectedCard" class="vp-field">
                <label for="vp-generation-duration">生成时长</label>
                <BaseSelect
                  v-model="videoDuration"
                  input-id="vp-generation-duration"
                  aria-label="生成时长"
                  menu-class="vp-workspace-menu"
                  variant="inspector"
                  :options="videoDurationOptions"
                  :searchable="false"
                  :disabled="!currentEpisode.modelMaxDuration || !!selectedVideoRun"
                />
                <p v-if="videoDurationHint" class="vp-field-hint" :class="{ 'vp-duration-warning': selectedVideoDurationIssue }">
                  {{ videoDurationHint }}
                </p>
              </div>
            </div>
          </details>
          <div class="vp-inspector-actions">
            <button
              v-if="episodeHasActiveVideo"
              class="btn vp-wide"
              type="button"
              :disabled="videoCanceling"
              @click="cancelVideoGeneration()"
            >
              <X :size="13" />{{ videoCanceling ? '正在取消…' : activeVideoTotalCount > 0 ? `取消本集视频生成（${activeVideoTotalCount} 段）` : '取消本集视频生成' }}
            </button>
            <button
              v-if="!episodeHasActiveVideo || pendingBatchVideoCards.length > 0"
              class="btn vp-wide"
              type="button"
              :disabled="!pendingBatchVideoCards.length || videoRequestPending || videoCanceling || batchVideoBlocked || frameEditor.changing.value"
              :title="!pendingBatchVideoCards.length && officialVideoCount > 0 ? '本集分镜均已生成成片；如需重抽单段，请选中该段后点击「生成视频」，或使用下方「多集批量生成视频」选择重抽全部' : undefined"
              :aria-describedby="batchVideoBlocked ? 'vp-episode-checks-summary' : undefined"
              @click="requestVideoGeneration(pendingBatchVideoCards.map(card => card.id), { skipCompleted: true, useSceneBatch: true })"
            >
              <Layers :size="13" />{{ batchVideoButtonLabel }}
            </button>
            <button
              v-if="currentProject.episodes.length > 0"
              class="btn vp-wide"
              type="button"
              :disabled="videoModelLoading || videoSelectionPending || frameEditor.changing.value || !canEditSharedProject"
              @click="openMultiEpisodeVideoBatch"
            >
              <Clapperboard :size="13" />多集批量生成视频（全选 / 多选）
            </button>
          </div>
        </aside>
      </div>

      <section class="vp-rail vp-panel">
        <div class="vp-rail-head">
          <div class="vp-rail-summary">
            <strong>分镜片段</strong>
            <span>{{ cards.length }} 段 / {{ totalDuration }} 秒</span>
            <span class="vp-rail-ready">{{ officialVideoCount }} 段已就绪</span>
            <span v-if="generatingVideoCount" class="vp-rail-generating">{{ generatingVideoCount }} 段生成中</span>
            <span v-if="queuedVideoCount" class="vp-rail-queued">{{ queuedVideoCount }} 段排队中</span>
            <template v-if="canScrollLeft || canScrollRight">
              <button
                type="button" class="btn vp-rail-arrow" :aria-controls="segmentTrackId"
                aria-label="向左翻页查看分镜片段" title="向左翻页" :disabled="!canScrollLeft"
                @click="pageSegmentRail(-1)"
              ><ChevronLeft :size="16" aria-hidden="true" /></button>
              <button
                type="button" class="btn vp-rail-arrow" :aria-controls="segmentTrackId"
                aria-label="向右翻页查看分镜片段" title="向右翻页" :disabled="!canScrollRight"
                @click="pageSegmentRail(1)"
              ><ChevronRight :size="16" aria-hidden="true" /></button>
            </template>
          </div>
          <div class="vp-rail-actions">
            <button type="button" class="btn vp-segment-export" :disabled="!cards.length" @click="episodePreview?.open()">
              <MonitorPlay :size="13" aria-hidden="true" />查看本集样片
            </button>
            <button type="button" class="btn btn-primary vp-segment-export" :disabled="!cards.length" @click="openSegmentExport">
              <Download :size="13" />一键导出
            </button>
            <button type="button" class="vp-link" @click="dialog = 'pack-import'">
              <Package :size="13" />导入制作包
            </button>
            <ScriptVideoAddSegmentButton
              :selected-number="selectedCardNumber"
              :disabled="!canEditSharedProject"
              @insert="onAddSegmentDirection"
            />
            <button
              type="button" class="btn vp-segment-export vp-rail-view"
              :aria-pressed="!segmentRailCompact" :aria-controls="segmentTrackId"
              @click="toggleSegmentRail"
            >缩略图</button>
          </div>
        </div>
        <div
          :id="segmentTrackId" ref="segmentTrack" class="vp-card-track" :class="{ 'vp-card-track--compact': segmentRailCompact }"
          @scroll.passive="updateSegmentRailEdges" @wheel="onSegmentRailWheel"
        >
          <div v-for="{ card, number, status, label, cover, description, playable } in segmentRailItems" :key="card.id" class="vp-segment-item" :class="{ 'vp-segment-item--playable': playable }">
            <button
              type="button"
              class="vp-segment-card"
              :class="{ selected: selectedCardId === card.id }"
              :data-status="status"
              :aria-pressed="selectedCardId === card.id"
              :aria-label="description"
              :title="description"
              @click="openSegmentCard(card, $event)"
            >
              <span v-if="!segmentRailCompact" class="vp-segment-art" aria-hidden="true">
                <ScriptVideoPreviewAssetImage v-if="cover" :asset="cover" kind-icon-fallback />
                <Images v-else :size="14" :stroke-width="1.7" class="vp-segment-placeholder" />
              </span>
              <span v-if="status === 'generating'" class="vp-segment-edge-light" aria-hidden="true" />
              <span class="vp-segment-meta" aria-hidden="true">
                <span class="vp-segment-number">{{ String(number).padStart(2, '0') }}</span>
                <span v-if="!segmentRailCompact" class="vp-segment-duration">{{ card.duration }}s</span>
              </span>
              <span class="vp-segment-copy" aria-hidden="true">
                <strong v-if="!segmentRailCompact">{{ card.title }}</strong>
                <small class="vp-segment-status">
                  <span class="vp-segment-state">
                    <Check v-if="status === 'ready' || status === 'previous'" :size="11" :stroke-width="3" />
                    <i v-else :class="status" />
                    <span>{{ label }}</span>
                  </span>
                  <span v-if="!segmentRailCompact && card.combat" class="vp-segment-combat" title="高燃打斗"><Swords :size="10" /></span>
                  <span v-if="!segmentRailCompact" class="vp-segment-shot-count">{{ card.shots.length }} 镜</span>
                </small>
              </span>
            </button>
            <div class="vp-segment-actions">
              <button v-if="playable" type="button" class="vp-segment-play" :aria-label="`播放第 ${number} 段 ${card.title}`" title="播放成片" @click="openSegmentCard(card, $event, true)">
                <Play :size="12" fill="currentColor" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="vp-segment-upload"
                :disabled="!canEditSharedProject || busy || videoRequestPending || status === 'generating' || status === 'queued' || uploadingCardVideoId === card.id"
                :aria-label="`${playable ? '替换' : '上传'}第 ${number} 段 ${card.title} 视频`"
                :title="playable ? '替换视频' : '上传视频'"
                @click.stop="triggerCardVideoUpload(card)"
              >
                <LoaderCircle v-if="uploadingCardVideoId === card.id" :size="12" class="animate-spin" aria-hidden="true" />
                <Upload v-else :size="12" aria-hidden="true" />
              </button>
              <button
                type="button"
                class="vp-segment-delete"
                :disabled="busy || videoRequestPending || status === 'generating' || status === 'queued'"
                :aria-label="`删除第 ${number} 段 ${card.title}`"
                title="删除片段"
                @click="openSegmentDeletion(card)"
              >
                <Trash2 :size="12" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </section>
      <ScriptVideoEpisodePreview
        :key="episodeKey"
        ref="episodePreview"
        :episode-label="`第 ${currentEpisode.number} 集 · ${currentEpisode.title}`"
        :clips="episodePreviewClips"
      />
    </div>

    <input
      ref="cardVideoUploadInput"
      type="file"
      accept=".mp4,.mov,.webm,.m4v,video/mp4,video/quicktime,video/webm"
      hidden
      @change="onCardVideoFileSelected"
    /><input
      ref="assetFolderInput"
      type="file"
      webkitdirectory
      multiple
      hidden
      @change="importAssets"
    /><input
      ref="assetZipInput"
      type="file"
      accept=".zip,application/zip,application/x-zip-compressed"
      multiple
      hidden
      @change="importAssets"
    /><input
      ref="assetInput"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      multiple
      hidden
      @change="importAssets"
    />
    <AssetImagePreview ref="assetImagePreview" />
    <ScriptVideoAssetReferenceDialog
      ref="assetReferenceDialog"
      :models="assetReferenceImageModels"
      :models-loading="assetReferenceImageModelsLoading"
      :models-error="assetReferenceImageModelsError"
      :default-model-key="assetImageModelKey"
      :submitting="assetReferenceSubmitting"
      @reload-models="loadAssetReferenceImageModels"
      @preview="({ image, name, trigger }) => assetImagePreview?.open(image, name, trigger)"
      @submit="submitAssetReferenceImageGeneration"
    />
    <ScriptVideoAssetPrimaryReferenceDialog
      ref="assetPrimaryReferenceDialog"
      :models="assetReferenceImageModels"
      :models-loading="assetReferenceImageModelsLoading"
      :models-error="assetReferenceImageModelsError"
      :default-model-key="assetImageModelKey"
      :submitting="assetPrimaryReferenceSubmitting"
      :project-assets="projectImageAssetsForPrimaryReference"
      @reload-models="loadAssetReferenceImageModels"
      @preview="({ image, name, trigger }) => assetImagePreview?.open(image, name, trigger)"
      @submit="submitAssetPrimaryReferenceImageGeneration"
    />
    <ScriptVideoAudioPicker
      ref="audioPicker"
      :key="JSON.stringify([groupRevision, currentProject.id, currentEpisode.id, editingAssetId])"
      :project-id="currentProject.id"
      @choose="applyPickedAudio"
    />
    <ScriptVideoAssetImageReplaceDialog
      ref="assetImageReplaceDialog"
      :current-project-id="currentProject.id"
      :library="crossProjectImageLibrary"
      :loading="crossProjectImageLibraryLoading"
      :error="crossProjectImageLibraryError"
      :busy="!!editingManagedAsset && replacingImages.has(editingManagedAsset.asset.id)"
      @reload="loadCrossProjectImageLibrary"
      @preview="({ image, name, trigger }) => assetImagePreview?.open(image, name, trigger)"
      @select-file="({ assetId, file }) => replaceAssetImageFile(assetId, file)"
      @select-item="({ assetId, item }) => replaceAssetImageFromLibrary(assetId, item)"
    />
    <Teleport to="body"
      ><div
        v-if="dialog && (episodeOpen || dialog === 'project' || dialog === 'project-video-export' || dialog === 'script-import' || dialog === 'pack-import' || dialog === 'pack-export' || dialog === 'asset-pack-import' || dialog === 'asset-pack-export' || dialog === 'project-settings' || dialog === 'style' || dialog === 'storyboard-templates' || dialog === 'combat-templates' || dialog === 'asset-extraction-templates')"
        class="vp-modal-overlay"
        @keydown.esc="onWorkspaceDialogEsc"
      >
        <section
          class="vp-modal"
          :class="{ 'vp-assets-modal': dialog === 'assets', 'vp-templates-modal': dialog === 'project-settings' || dialog === 'storyboard-templates' || dialog === 'combat-templates' || dialog === 'asset-extraction-templates' }"
          role="dialog"
          aria-modal="true"
          :aria-label="dialogTitle"
          @keydown.tab="keepDialogFocus"
        >
          <header>
            <div>
              <span class="vp-modal-eyebrow">SCRIPT TO VIDEO</span>
              <h2>{{ dialogTitle }}</h2>
            </div>
            <div class="vp-modal-header-actions">
              <div v-if="dialog === 'assets' && assetImageProgress" class="vp-asset-image-progress" role="status">
                <div class="vp-asset-image-progress-heading">
                  <span>{{ assetImageProgress.total ? '生图总进度' : '正在处理图片…' }}</span>
                  <strong v-if="assetImageProgress.total">{{ assetImageProgress.settled }} / {{ assetImageProgress.total }}</strong>
                </div>
                <progress v-if="assetImageProgress.total" :value="assetImageProgress.settled" :max="assetImageProgress.total" aria-label="资产生图总进度" />
                <template v-if="assetImageProgress.running && imageQueueStatus">
                  <span>运行 {{ imageQueueStatus.active - (imageQueueStatus.savingIds?.length || 0) }} · 排队 {{ imageQueueStatus.queued }}<template v-if="imageQueueStatus.limit"> · 上限 {{ imageQueueStatus.limit }}</template></span>
                  <span v-if="imageQueueStatus.savingIds?.length">已生成，等待保存 {{ imageQueueStatus.savingIds.length }} 张</span>
                  <span v-if="imageQueueStatus.pressure">{{ imagePressureLabels[imageQueueStatus.pressure] }}{{ imageQueueStatus.limit === 0 ? '，暂停派发' : '' }}</span>
                  <span v-if="imageQueueStatus.cooling">中转限流，等待重试</span>
                </template>
                <div v-if="assetImageProgress.settled" class="vp-asset-image-progress-results">
                  <span v-if="assetImageProgress.succeeded">成功 {{ assetImageProgress.succeeded }}</span>
                  <span v-if="assetImageProgress.failed" class="vp-asset-error">失败 {{ assetImageProgress.failed }}</span>
                  <span v-if="assetImageProgress.waitingForImage">待取回 {{ assetImageProgress.waitingForImage }}</span>
                </div>
              </div>
              <button v-if="dialog === 'assets' && assetImageProgress?.running" type="button" class="btn btn-ghost btn-sm" :disabled="cancelingAssetImages" @click="cancelAssetImages()">
                {{ cancelingAssetImages ? '取消中…' : '取消生图' }}
              </button>
              <button v-if="dialog === 'assets'" type="button" class="btn" :disabled="!assets.length || exportingAssets" @click="exportProjectAssets">
                <LoaderCircle v-if="exportingAssets" :size="14" class="animate-spin" aria-hidden="true" />
                <Download v-else :size="14" aria-hidden="true" />
                {{ exportingAssets ? '打包中…' : '一键导出资产' }}
              </button>
              <button v-if="dialog === 'assets'" type="button" class="btn vp-confirm-delete" :disabled="!canEditSharedProject || !assets.length || deletingAssets" aria-haspopup="dialog" @click="requestAllAssetDeletion">
                <Trash2 :size="14" />删除全部资产
              </button>
              <button
                ref="modalClose"
                class="btn btn-icon"
                aria-label="关闭对话框"
                :disabled="scriptImportCommitting || assetTransferBusy"
                @click="closeWorkspaceDialog"
              >
                <X :size="17" />
              </button>
            </div>
          </header>
          <ScriptVideoScriptImport
            v-if="dialog === 'script-import'"
            ref="scriptImportComponent"
            :project-id="currentProject.id"
            :project-title="currentProject.title"
            :existing-episodes="existingScriptEpisodes"
            :current-episode-id="episodeOpen ? currentEpisode.id : undefined"
            @commit="commitScriptImport"
            @close="closeWorkspaceDialog"
          />
          <ScriptVideoAssetTransferModal
            v-else-if="dialog === 'asset-pack-import' || dialog === 'asset-pack-export'"
            :key="currentProject.id"
            :importing="dialog === 'asset-pack-import'"
            :project-id="currentProject.id"
            :project-title="currentProject.title"
            :episodes="exportablePackEpisodes"
            :assets="assets"
            @imported="handlePackImported"
            @busy="assetTransferBusy = $event"
            @close="closeWorkspaceDialog"
          />
          <ScriptVideoPackImportModal
            v-else-if="dialog === 'pack-import'"
            :project-id="currentProject.id"
            :project-title="currentProject.title"
            @imported="handlePackImported"
            @close="closeWorkspaceDialog"
          />
          <ScriptVideoPackExportModal
            v-else-if="dialog === 'pack-export'"
            :project-id="currentProject.id"
            :project-title="currentProject.title"
            :asset-count="assets.length"
            :episodes="exportablePackEpisodes"
            :current-episode-id="episodeOpen ? currentEpisode.id : undefined"
            @close="closeWorkspaceDialog"
          />
          <ScriptVideoProjectSettingsModal
            v-else-if="dialog === 'project-settings'"
            :initial-tab="projectSettingsTab"
            :has-projects="projects.length > 0"
            :no-projects="noProjects"
            :loading-projects="loadingProjects"
            :episode-open="episodeOpen"
            :episode-number="currentEpisode.number"
            :episode-title="currentEpisode.title"
            :episode-storyboard-mode="currentEpisode.storyboardMode"
            :stage="stage"
            :has-storyboard="hasStoryboard"
            :has-assets="assets.length > 0"
            :can-edit-shared-project="canEditSharedProject"
            :text-running="!!currentTextRun"
            :episode-navigation-busy="episodeNavigationBusy"
            :exporting="exporting"
            :exporting-assets="exportingAssets"
            :load-error="loadError"
            :style-name="currentProject.settings?.stylePreset?.name"
            :style-prefix="currentProject.settings?.stylePreset?.prefix"
            :project-resolution="projectResolution"
            :project-resolution-options="projectResolutionOptions"
            :project-aspect-ratio="projectAspectRatio"
            :project-aspect-ratio-options="projectAspectRatioOptions"
            :jimeng-draft-only="projectJimengDraftOnly"
            :video-prompt-mode="videoPromptMode"
            :asset-extraction-mode="projectAssetExtractionMode"
            :asset-extraction-templates="assetExtractionTemplates"
            :storyboard-mode="projectStoryboardMode"
            :storyboard-templates="storyboardTemplates"
            :combat-enabled="projectCombatEnabled"
            :combat-mode="projectCombatMode"
            :combat-templates="combatTemplates"
            :system-prompt="projectSystemPrompt"
            :character-appearance-notes="episodeCharacterAppearanceNotes"
            :create-asset-extraction-template="createAssetExtractionTemplate"
            :update-asset-extraction-template="updateAssetExtractionTemplate"
            :delete-asset-extraction-template="deleteAssetExtractionTemplate"
            :create-storyboard-template="createStoryboardTemplate"
            :update-storyboard-template="updateStoryboardTemplate"
            :delete-storyboard-template="deleteStoryboardTemplate"
            :create-combat-template="createCombatTemplate"
            :update-combat-template="updateCombatTemplate"
            :delete-combat-template="deleteCombatTemplate"
            @update:project-resolution="projectResolution = $event"
            @update:project-aspect-ratio="projectAspectRatio = $event"
            @update:jimeng-draft-only="projectJimengDraftOnly = $event"
            @update:video-prompt-mode="videoPromptMode = $event"
            @update:asset-extraction-mode="projectAssetExtractionMode = $event"
            @update:storyboard-mode="projectStoryboardMode = $event"
            @update:combat-enabled="projectCombatEnabled = $event"
            @update:combat-mode="projectCombatMode = $event"
            @update:system-prompt="projectSystemPrompt = $event"
            @update:character-appearance-notes="episodeCharacterAppearanceNotes = $event"
            @open-project-dialog="openProjectDialog()"
            @open-script-import="openScriptImport(undefined, workspaceActionsTrigger)"
            @open-asset-transfer="openAssetTransfer"
            @open-pack-import="dialog = 'pack-import'"
            @open-pack-export="dialog = 'pack-export'"
            @open-style-dialog="openStyleDialog()"
            @open-script-view="dialog = 'script'"
            @open-project-video-export="openProjectVideoExport()"
            @export-project-assets="dialog = null; exportProjectAssets()"
            @export-episode-package="dialog = null; exportCards(cards)"
            @navigate-production="dialog = null; navigateStage('production')"
            @leave-episode="dialog = null; leaveEpisode()"
            @close="closeWorkspaceDialog"
          />
          <ScriptVideoTemplateModal
            v-else-if="dialog === 'storyboard-templates'"
            :templates="storyboardTemplates"
            :active-mode="projectStoryboardMode"
            :create-template="createStoryboardTemplate"
            :update-template="updateStoryboardTemplate"
            :delete-template="deleteStoryboardTemplate"
            @select-mode="projectStoryboardMode = $event"
            @close="closeWorkspaceDialog"
          />
          <ScriptVideoCombatTemplateModal
            v-else-if="dialog === 'combat-templates'"
            :templates="combatTemplates"
            :active-mode="projectCombatMode"
            :create-template="createCombatTemplate"
            :update-template="updateCombatTemplate"
            :delete-template="deleteCombatTemplate"
            @select-mode="selectCombatModeFromModal"
            @close="closeWorkspaceDialog"
          />
          <ScriptVideoAssetExtractionTemplateModal
            v-else-if="dialog === 'asset-extraction-templates'"
            :templates="assetExtractionTemplates"
            :active-mode="projectAssetExtractionMode"
            :create-template="createAssetExtractionTemplate"
            :update-template="updateAssetExtractionTemplate"
            :delete-template="deleteAssetExtractionTemplate"
            @select-mode="projectAssetExtractionMode = $event"
            @close="closeWorkspaceDialog"
          />
          <template v-else-if="dialog === 'script'">
            <div class="vp-modal-body">
              <div class="vp-script-lock">
                <ShieldCheck :size="15" />第 {{ currentEpisode.number }} 集 ·
                {{ currentEpisode.title }} · 已确认
              </div>
              <pre class="vp-confirmed-script" aria-label="已确认剧本原文">{{
                confirmedScript
              }}</pre>
              <span class="vp-muted"
                >{{ confirmedScript.length }} 字 ·
                原文仅供核对，分镜与提示词在制作区编辑。</span
              >
            </div>
            <footer>
              <span class="vp-muted">{{ projectTitle }}</span
              ><button class="btn btn-primary" @click="dialog = null">
                关闭原文
              </button>
            </footer>
          </template>
          <template v-else-if="dialog === 'project'">
            <form @submit.prevent="createProject">
              <div class="vp-modal-body">
                <label class="vp-field"
                  >项目名称<input
                    v-model="newProjectTitle"
                    class="input"
                    aria-label="新项目名称"
                    placeholder="为这部剧起个名字"
                    autofocus
                /></label>
                <p class="vp-modal-description">
                  一个项目包含多集剧本，角色、场景和道具可在各集间共用。
                </p>
                <ScriptVideoStylePresetEditor
                  v-model="newProjectStyle"
                  v-model:custom-presets="newProjectCustomStylesDraft"
                  :presets="newProjectStylePresets"
                  allow-delete-saved
                  :deleting-preset-id="deletingStylePresetId"
                  @delete-preset="deleteSavedCustomStylePreset"
                />
                <p v-if="!validNewProjectStyle" class="vp-modal-description" role="status">请为自定义风格填写名称（风格提示词可留空）。</p>
              </div>
              <footer class="vp-project-form-footer">
                <button type="button" class="btn" @click="dialog = null">
                  取消</button
                ><button
                  type="submit"
                  class="btn btn-primary"
                  :disabled="!newProjectTitle.trim() || !validNewProjectStyle || creatingProject"
                >
                  {{ creatingProject ? '正在创建…' : '创建项目' }}
                </button>
              </footer>
            </form>
          </template>
          <template v-else-if="dialog === 'style'">
            <form @submit.prevent="saveProjectStyle">
              <div class="vp-modal-body">
                <p class="vp-modal-description">{{ styleProjectTitle }} · 保存后同步已有视频提示词的风格前缀，后续资产提取和视频生成使用所选风格。</p>
                <ScriptVideoStylePresetEditor
                  v-model="projectStyleDraft"
                  v-model:custom-presets="projectCustomStylesDraft"
                  :presets="projectStylePresets"
                  allow-delete-saved
                  :deleting-preset-id="deletingStylePresetId"
                  :disabled="savingStyle || !canEditSharedProject"
                  @delete-preset="deleteSavedCustomStylePreset"
                />
                <p v-if="!validProjectStyle" class="vp-modal-description" role="status">请为每个自定义风格填写名称（风格提示词可留空）。</p>
              </div>
              <footer class="vp-project-form-footer">
                <button type="button" class="btn" @click="dialog = null">取消</button>
                <button type="submit" class="btn btn-primary" :disabled="!validProjectStyle || savingStyle || !canEditSharedProject">{{ savingStyle ? '正在保存…' : '保存项目风格' }}</button>
              </footer>
            </form>
          </template>
          <ScriptVideoProjectVideoExport
            v-else-if="dialog === 'project-video-export'"
            :key="currentProject.id"
            :project-id="currentProject.id"
            :episode-id="episodeOpen ? currentEpisode.id : undefined"
          />
          <template v-else-if="dialog === 'video-export'">
            <div class="vp-modal-body">
              <p class="vp-modal-description">默认选中所有有成片的片段（含上一版），按分镜顺序拼接成一个 MP4。</p>
              <div class="vp-export-clips">
                <label v-for="(card, index) in cards" :key="card.id" class="vp-export-clip">
                  <input
                    v-model="selectedExportIds"
                    type="checkbox"
                    :value="card.id"
                    :disabled="segmentExportBusy || !exportableCardIds.has(card.id)"
                  />
                  <span class="vp-export-number">{{ String(index + 1).padStart(2, '0') }}</span>
                  <strong>{{ card.title }}</strong>
                  <span class="vp-muted">{{ card.duration }} 秒</span>
                  <span class="vp-muted">{{ exportCardLabel(card) }}</span>
                </label>
              </div>
              <p v-if="segmentExportError || segmentExport?.error" class="vp-video-voice-warning" role="alert">
                {{ segmentExportError || segmentExport?.error }}
              </p>
              <p v-else-if="segmentExportBusy" class="vp-modal-description" role="status">正在拼接所选视频…</p>
            </div>
            <footer>
              <span class="vp-muted">已选 {{ selectedExportCards.length }} 段</span>
              <button
                type="button"
                class="btn btn-primary vp-export-submit"
                :disabled="segmentExportLoading || segmentExportBusy || !selectedExportCards.length"
                @click="exportSelectedSegments"
              >
                <LoaderCircle v-if="segmentExportBusy" :size="14" class="animate-spin" aria-hidden="true" />
                <Download v-else :size="14" aria-hidden="true" />
                {{ segmentExportBusy ? '拼接中…' : '拼接并导出' }}
              </button>
            </footer>
          </template>
          <template v-else-if="dialog === 'segment-delete' && pendingSegmentDeletion">
            <div class="vp-modal-body">
              <p class="vp-modal-description">删除「{{ pendingSegmentDeletion.title }}」后，它将从本集分镜片段中移除。</p>
            </div>
            <footer>
              <button class="btn" type="button" @click="dialog = null">取消</button>
              <button class="btn vp-confirm-delete" type="button" @click="confirmSegmentDeletion">
                <Trash2 :size="14" />确认删除
              </button>
            </footer>
          </template>
          <template v-else-if="dialog === 'storyboard-restart' && pendingStoryboardRestart">
            <div class="vp-modal-body">
              <p class="vp-modal-description">
                第 {{ pendingStoryboardRestart.episodeNumber }} 集{{ pendingStoryboardRestart.isStaleResult
                  ? `已生成并保留 ${pendingStoryboardRestart.savedSegments} 段分镜结果`
                  : `已保存 ${pendingStoryboardRestart.savedSegments} 段分镜断点` }}。
                从第 1 段重新生成会放弃已保留进度，确定重新开始吗？
              </p>
            </div>
            <footer>
              <button class="btn" type="button" @click="cancelStoryboardRestart">取消</button>
              <button class="btn vp-confirm-delete" type="button" @click="confirmStoryboardRestart">
                确认从第 1 段重来
              </button>
            </footer>
          </template>
          <template v-else-if="dialog === 'video-retry' && pendingVideoRetry">
            <div class="vp-modal-body">
              <p class="vp-modal-description">
                {{ pendingVideoRetry.forceRegenerate
                  ? '将放弃当前待查询的原任务并重新提交生成。若原任务已被服务商受理，重新生成可能重复计费。'
                  : `${pendingVideoRetry.jobs.size} 个片段的上次提交可能已被服务商受理。重新生成可能重复计费。` }}
              </p>
            </div>
            <footer>
              <button class="btn" @click="dialog = null">取消</button>
              <button
                v-if="pendingVideoRetry.cardIds.length > pendingVideoRetry.jobs.size"
                class="btn"
                @click="confirmVideoRetry(false)"
              >
                仅生成其余片段
              </button>
              <button
                class="btn btn-primary"
                @click="confirmVideoRetry(true)"
              >确认生成</button>
            </footer>
          </template>
          <template v-else-if="dialog === 'assets'">
            <div class="vp-modal-body vp-assets-body">
              <div class="vp-assets-toolbar">
                <div class="vp-assets-import-bar">
                  <p class="vp-modal-description">
                    目录自动分类，仅取文件名用于 @ 引用（不含路径）。同名资产自动去重，无图资产自动补图。
                  </p>
                  <div class="vp-import-actions">
                    <button
                      type="button"
                      class="btn btn-sm"
                      :disabled="!canEditSharedProject || (runningExtractionJobs.length > 0 && !unstartedPendingExtractionCount)"
                      @click="extractAllPendingAssets()"
                    >
                      <LoaderCircle v-if="runningExtractionJobs.length > 0 && !unstartedPendingExtractionCount" :size="13" class="animate-spin" />
                      <Sparkles v-else :size="13" />
                      {{ runningExtractionJobs.length > 0 && !unstartedPendingExtractionCount ? `并发提取中（${runningExtractionJobs.length} 集）…` : pendingExtractionEpisodeCount ? `并发提取未提取分集（${pendingExtractionEpisodeCount} 集）` : '从剧本提取资产' }}
                    </button>
                    <button
                      class="btn btn-sm"
                      :disabled="assetImporting || !canEditSharedProject"
                      @click="assetFolderInput?.click()"
                    >
                      <LoaderCircle v-if="assetImporting" :size="13" class="animate-spin" />
                      <FolderOpen v-else :size="13" />导入文件夹
                    </button>
                    <button
                      class="btn btn-sm"
                      :disabled="assetImporting || !canEditSharedProject"
                      @click="assetZipInput?.click()"
                    >
                      <Package :size="13" />导入 ZIP
                    </button>
                    <button
                      class="btn btn-sm"
                      :disabled="assetImporting || !canEditSharedProject"
                      @click="assetInput?.click()"
                    >
                      <Upload :size="13" />选择图片
                    </button>
                  </div>
                </div>
                <div v-if="assetImportProgress" class="vp-asset-import-progress" role="status" aria-live="polite">
                  <div class="vp-asset-import-progress-head">
                    <span class="vp-asset-import-step">
                      <LoaderCircle :size="13" class="animate-spin" aria-hidden="true" />
                      <strong>{{ assetImportProgress.label }}</strong>
                    </span>
                    <span class="vp-asset-import-percent">
                      <template v-if="assetImportProgress.total">{{ assetImportProgress.done }} / {{ assetImportProgress.total }}</template>
                      <strong v-if="assetImportProgress.percent !== null">{{ assetImportProgress.percent }}%</strong>
                    </span>
                  </div>
                  <progress
                    v-if="assetImportProgress.percent !== null"
                    :value="assetImportProgress.percent"
                    max="100"
                    aria-label="资产导入进度"
                  />
                  <progress v-else aria-label="资产导入进度" />
                  <div class="vp-asset-import-progress-meta">
                    <span v-if="assetImportProgress.currentName" class="vp-asset-import-current">当前：{{ assetImportProgress.currentName }}</span>
                    <span v-if="assetImportProgress.created">新增 {{ assetImportProgress.created }}</span>
                    <span v-if="assetImportProgress.filled">补图 {{ assetImportProgress.filled }}</span>
                    <span v-if="assetImportProgress.duplicated">去重跳过 {{ assetImportProgress.duplicated }}</span>
                    <span v-if="assetImportProgress.failed" class="vp-asset-error">失败 {{ assetImportProgress.failed }}</span>
                  </div>
                </div>
                <div v-if="runningExtractionJobs.length || failedResumableExtractionJobs.length" class="vp-asset-extract-bar" role="status">
                  <span>
                    <template v-if="runningExtractionJobs.length">
                      {{ runningExtractionSummary }}
                    </template>
                    <template v-else-if="failedResumableExtractionJobs.length">
                      {{ failedResumableExtractionJobs.length }} 集资产提取中断：{{ failedResumableExtractionJobs[0].error || '可从断点继续' }}
                    </template>
                  </span>
                  <div class="vp-import-actions">
                    <button
                      v-if="failedResumableExtractionJobs.length"
                      type="button"
                      class="btn btn-sm"
                      :disabled="!canEditSharedProject"
                      @click="resumeAssetExtraction(failedResumableExtractionJobs[0].id)"
                    >继续提取</button>
                    <button
                      v-if="runningExtractionJobs.length > 1"
                      type="button"
                      class="btn btn-ghost btn-sm"
                      :disabled="assetExtractionCanceling"
                      @click="cancelAllAssetExtractions()"
                    >{{ assetExtractionCanceling ? '取消中…' : `停止全部（${runningExtractionJobs.length}）` }}</button>
                    <button
                      v-else-if="runningExtractionJobs.length === 1 || failedResumableExtractionJobs.length"
                      type="button"
                      class="btn btn-ghost btn-sm"
                      :disabled="assetExtractionCanceling"
                      @click="cancelAssetExtraction((runningExtractionJobs[0] ?? failedResumableExtractionJobs[0]).id)"
                    >{{ assetExtractionCanceling ? '取消中…' : runningExtractionJobs.length ? '取消提取' : '清除断点' }}</button>
                  </div>
                </div>
                <div class="vp-asset-generation-bar">
                  <template v-if="editingAssetImagePromptId || assets.some(asset => asset.imagePrompt)">
                    <ModelSelect
                      v-model="assetImageModelKey"
                      label="生图模型"
                      :options="assetImageModels"
                      :show-config="true"
                      :disabled="assetImageModelsLoading || !canEditSharedProject"
                    />
                    <button
                      type="button" class="btn btn-sm"
                      :disabled="!batchImageCandidates.length || !canEditSharedProject"
                      @click="openBatchImageDialog"
                    >
                      <Sparkles :size="13" />{{ selectedAssetImages.size ? '生成所选' : crowdBatch ? '群众生图 / 重画' : '批量生图' }}（{{ batchImageCandidates.length }}）
                    </button>
                    <button
                      v-if="assetImageProgress?.running"
                      type="button"
                      class="btn btn-ghost btn-sm"
                      :disabled="cancelingAssetImages"
                      @click="cancelAssetImages()"
                    >
                      {{ cancelingAssetImages ? '取消中…' : `取消生图（${assetImageProgress.running}）` }}
                    </button>
                    <button v-if="selectedAssetImages.size" type="button" class="btn btn-ghost btn-sm" @click="selectedAssetImages.clear()">清除选中</button>
                  </template>
                  <button v-if="assetManageKind === 'character'" type="button" class="btn btn-sm"
                    :disabled="!canEditSharedProject || voiceBatch?.running || !batchVoiceTargets.length" @click="openBatchVoiceDialog">
                    <template v-if="voiceBatch?.running || (voiceWorkSummary && !batchVoiceTargets.length)">
                      <LoaderCircle :size="13" class="animate-spin" aria-hidden="true" />角色音频处理中
                    </template>
                    <template v-else>批量生成角色音频（{{ batchVoiceTargets.length }}）</template>
                  </button>
                  <button
                    ref="managedAssetCreateTrigger"
                    type="button"
                    class="btn btn-primary btn-sm vp-asset-create-trigger"
                    :disabled="!canEditSharedProject"
                    :aria-expanded="creatingManagedAsset"
                    @click="beginCreateManagedAsset"
                  >
                    <Plus :size="13" />新增资产
                  </button>
                </div>
                <p v-if="assetImageModelsError" class="vp-asset-error" role="status">{{ assetImageModelsError }} <button type="button" class="btn btn-ghost btn-sm" @click="loadAssetImageModels">重试</button></p>
                <div v-if="voiceWorkSummary" class="vp-asset-generation-bar" role="status">{{ voiceWorkSummary }} · 已从批量生成中排除</div>
                <div v-if="voiceBatch && voiceBatch.projectId === currentProject.id" class="vp-asset-generation-bar vp-voice-batch-status" role="status">
                  <span>角色音频 · 成功 {{ voiceBatch.done }} / {{ voiceBatch.total }} · 失败 {{ voiceBatch.failed }} · 跳过 {{ voiceBatch.skipped }} · 待提交 {{ voiceBatch.remaining }}<template v-if="voiceBatch.running"> · 处理中 {{ voiceBatch.inFlight }}<template v-if="!voiceBatch.inFlight && voiceBatch.remaining && !voiceBatch.stop"> · 等待渠道空位</template></template></span>
                  <button v-if="voiceBatch.running && !voiceBatch.stop" class="btn btn-sm" @click="voiceBatch.stop = true; projectVoices.stop()">停止后续提交</button>
                  <button v-else-if="!voiceBatch.running" class="btn btn-sm" @click="voiceBatch = undefined">关闭</button>
                  <span v-if="voiceBatch.stop">已停止后续提交，已提交的任务继续运行。</span>
                  <span v-if="voiceBatch.error" class="vp-asset-error">{{ voiceBatch.error }}</span>
                </div>
                <div class="vp-search">
                  <Search :size="13" /><input
                    v-model="assetManageSearch"
                    placeholder="按资产名或目录搜索"
                    aria-label="搜索资产名称与目录"
                  />
                </div>
                <div class="vp-asset-manage-tabs" role="tablist" aria-label="资产分类">
                  <button
                    v-for="(kind, index) in assetManageTabs"
                    :id="`vp-asset-tab-${kind.value}`"
                    :key="kind.value"
                    type="button"
                    role="tab"
                    :aria-selected="assetManageKind === kind.value"
                    aria-controls="vp-managed-assets"
                    :tabindex="assetManageKind === kind.value ? 0 : -1"
                    :class="{ active: assetManageKind === kind.value }"
                    @click="assetManageKind = kind.value"
                    @keydown="onAssetManageTabKeydown($event, index)"
                  >{{ kind.label }}<span>{{ kind.count }}</span></button>
                </div>
              </div>
              <div
                id="vp-managed-assets"
                ref="managedAssetsPanel"
                class="vp-managed-assets"
                @scroll.passive="loadMoreManagedAssets"
                role="tabpanel"
                :aria-labelledby="`vp-asset-tab-${assetManageKind}`"
                tabindex="0"
              >
                <ScriptVideoPreviewImportReport
                  v-if="assetImportReport"
                  class="vp-assets-import-report"
                  v-bind="assetImportReport"
                />
                <div class="vp-asset-edit-grid">
                  <ScriptVideoManagedAssetCreateCard
                    v-if="creatingManagedAsset"
                    ref="managedAssetCreateCard"
                    :initial-kind="assetManageKind"
                    :existing-assets="assets"
                    :primary-asset-ids="primaryAssetImageIds"
                    :disabled="!canEditSharedProject"
                    @create="confirmCreateManagedAsset"
                    @cancel="cancelCreateManagedAsset"
                  />
                  <section
                    v-for="subject in renderedAssetPackages"
                    :key="subject.id"
                    class="vp-managed-asset-package"
                    :class="{ 'is-generating': !!managedPackageGeneratingLabel(subject) }"
                  >
                    <div
                      class="vp-managed-asset-main"
                      @click="selectManagedAsset(subject.primary.assetId, $event)"
                    >
                      <button
                        v-if="subject.primary.asset.image"
                        type="button"
                        class="vp-managed-asset-cover vp-asset-preview-trigger"
                        :aria-label="`查看${subject.primary.asset.name}大图`"
                        aria-haspopup="dialog"
                        title="点击查看大图"
                        @click.stop="assetImagePreview?.open(subject.primary.asset.image, subject.primary.asset.name, $event.currentTarget)"
                      >
                        <ScriptVideoPreviewAssetImage :asset="subject.primary.asset" />
                      </button>
                      <button
                        type="button"
                        class="vp-managed-asset-edit"
                        aria-haspopup="dialog"
                        :aria-label="`编辑主资产 ${subject.primary.asset.name}`"
                        title="点击进入编辑"
                        @click.stop="selectManagedAsset(subject.primary.assetId, $event)"
                      >
                        <span v-if="!subject.primary.asset.image" class="vp-managed-asset-cover"><ScriptVideoPreviewAssetImage :asset="subject.primary.asset" /></span>
                        <span class="vp-asset-package-heading">
                          <strong :title="subject.name">{{ subject.name }}</strong>
                          <small v-if="subject.primary.label !== '默认'">{{ subject.primary.label }}</small>
                          <small v-else>{{ kindLabel(subject.kind) }}</small>
                        </span>
                        <span class="vp-managed-asset-trailing">
                          <span v-if="managedPackageGeneratingLabel(subject)" class="vp-asset-generating-pill" role="status">
                            <LoaderCircle :size="11" class="animate-spin" aria-hidden="true" />{{ managedPackageGeneratingLabel(subject) }}
                          </span>
                          <ChevronRight :size="15" aria-hidden="true" />
                        </span>
                      </button>
                    </div>
                    <ul v-if="subject.children.length" class="vp-managed-asset-children" :aria-label="`${subject.name}的子资产`">
                      <li
                        v-for="{ asset } in subject.children"
                        :key="asset.id"
                        class="vp-managed-asset-child"
                        :class="{ 'is-generating': !!assetActiveWorkLabel(asset), 'has-image': !!asset.image }"
                      >
                        <button
                          type="button"
                          class="vp-managed-asset-child-edit"
                          aria-haspopup="dialog"
                          :aria-label="`编辑子资产 ${asset.name}`"
                          :data-asset-name="asset.name"
                          title="点击编辑子资产"
                          @click="selectManagedAsset(asset.id, $event)"
                        >
                          <span class="vp-managed-asset-child-cover" aria-hidden="true"><ScriptVideoPreviewAssetImage :asset="asset" /></span>
                        </button>
                        <button
                          v-if="asset.image"
                          type="button"
                          class="vp-managed-asset-child-preview vp-asset-preview-trigger"
                          aria-haspopup="dialog"
                          :aria-label="`查看子资产 ${asset.name} 大图`"
                          :data-asset-name="asset.name"
                          title="点击查看大图"
                          @click.stop="assetImagePreview?.open(asset.image, asset.name, $event.currentTarget)"
                        >
                          <ZoomIn :size="11" aria-hidden="true" />
                        </button>
                        <span
                          v-if="assetActiveWorkLabel(asset)"
                          class="vp-managed-asset-child-status"
                          role="status"
                          :title="assetActiveWorkLabel(asset)"
                        >
                          <LoaderCircle :size="10" class="animate-spin" aria-hidden="true" />
                          <template v-if="assetImageSaving(asset)">待保存</template><template v-else-if="projectVoices.lookup(asset)?.state === 'queued' && !assetImageRunning(asset)">排队中</template><template v-else>生成中</template>
                        </span>
                      </li>
                    </ul>
                  </section>
                </div>
                <button v-if="renderedAssetPackages.length < managedAssetPackages.length" type="button" class="btn btn-sm vp-more-assets"
                  @click="managedAssetLimit += assetPageSize">
                  加载更多（已显示 {{ renderedAssetPackages.length }} / {{ managedAssetPackages.length }} 个资产包）
                </button>
                <div v-if="!managedAssets.length" v-show="!creatingManagedAsset" class="vp-assets-empty" role="status">
                  <Images :size="28" />
                  <strong>{{ assets.length ? '没有匹配的资产' : '还没有资产' }}</strong>
                  <span>{{ assetManageSearch ? '试试其他名称或目录关键词' : '可点击上方「新增资产」、从剧本提取，或导入已有图片' }}</span>
                </div>
              </div>
            </div>
            <footer>
              <span class="vp-muted">
                共 {{ projectAssetPackages.length }} 个资产包 · {{ assets.length }} 项资产<span v-if="managedAssets.length !== assets.length"> · 匹配 {{ managedAssets.length }} 项</span>
              </span>
              <button class="btn btn-primary" @click="dialog = null">
                完成<Check :size="14" />
              </button>
            </footer>
          </template>
          <template v-else-if="dialog === 'ai-error'">
            <div class="vp-modal-body">
              <pre class="vp-ai-error-detail">{{ currentAIError }}</pre>
            </div>
          </template>
          <template v-else-if="dialog === 'validation'">
            <div class="vp-modal-body">
              <div
                class="vp-validation-status"
                :class="{ passed: validation?.ok }"
                role="status"
              >
                <ShieldCheck :size="22" />
                <div>
                  <strong>{{
                    validation?.ok ? '检验通过' : '发现需要调整的问题'
                  }}</strong>
                  <p>
                    {{ validationScope }} · {{ validation?.cardCount }} 个片段
                  </p>
                </div>
              </div>
              <p class="vp-modal-description">
                字段与时长错误需要调整；内容与素材提示可在分镜中修改，不影响继续编辑。
              </p>
              <ul v-if="validation?.issues.length" class="vp-validation-issues">
                <li
                  v-for="(issue, index) in validation.issues"
                  :key="index"
                  :class="{ error: issue.level === 'ERROR' }"
                >
                  <span>{{ issue.level === 'ERROR' ? '需修改' : '提示' }}</span>
                  <p>
                    {{ issue.message
                    }}<small v-if="issue.line"
                      >（导出文稿第 {{ issue.line }} 行）</small
                    >
                  </p>
                </li>
              </ul>
              <p v-else class="vp-muted">
                本次字段与时长检查通过。
              </p>
              <ul v-if="validation?.warnings.length" class="vp-validation-issues">
                <li v-for="issue in validation.warnings" :key="issue.code + issue.message">
                  <span>提示</span><p>{{ issue.message }}</p>
                </li>
              </ul>
            </div>
            <footer>
              <span class="vp-muted">修改后继续操作即可，无需单独检验</span
              ><button class="btn btn-primary" @click="dialog = null">
                返回制作
              </button>
            </footer>
          </template>
        </section>
      </div>
      <dialog
        v-if="episodeOpen && !!editingManagedAsset"
        :key="editingManagedAsset.assetId"
        ref="managedAssetEditor"
        class="vp-managed-asset-editor"
        :aria-label="managedAssetChildDraft ? '添加子资产' : managedAssetMergeDraft ? '合并主体或归并形态' : managedAssetCopyDraft ? '复制资产' : editingManagedAsset?.asset.name ? `编辑资产 ${editingManagedAsset.asset.name}` : '编辑资产'"
        @cancel="onManagedAssetEditorCancel"
        @keydown.esc="onManagedAssetEditorCancel"
        @close="onManagedAssetEditorClose"
      >
        <header>
          <h2>{{ managedAssetChildDraft ? '添加子资产' : managedAssetMergeDraft ? `合并「${editingManagedAsset?.asset.name}」` : managedAssetCopyDraft ? `复制「${editingManagedAsset?.asset.name}」` : editingManagedAsset?.asset.name }}</h2>
          <div class="vp-modal-header-actions">
            <button
              v-if="editingManagedAsset && editingManagedAsset.asset.kind !== 'audio' && !managedAssetChildDraft && !managedAssetMergeDraft && !managedAssetCopyDraft"
              type="button"
              class="btn btn-sm"
              :disabled="!editingManagedAsset.asset.image || downloadingAssetImageId === editingManagedAsset.asset.id"
              :title="editingManagedAsset.asset.image ? `下载 ${managedAssetImageFilename(editingManagedAsset.asset)}` : '暂无图片可下载'"
              @click="downloadManagedAssetImage(editingManagedAsset.asset)"
            >
              <LoaderCircle v-if="downloadingAssetImageId === editingManagedAsset.asset.id" :size="14" class="animate-spin" />
              <Download v-else :size="14" />
              {{ downloadingAssetImageId === editingManagedAsset.asset.id ? '下载中…' : '下载图片' }}
            </button>
            <button
              v-if="editingManagedAsset && !managedAssetChildDraft && !managedAssetMergeDraft && !managedAssetCopyDraft"
              ref="managedAssetCopyButton"
              type="button"
              class="btn btn-sm"
              :disabled="!canEditSharedProject"
              title="复制资产并清空原图，方便修改提示词重新生成"
              @click="beginManagedAssetCopy(editingManagedAsset.asset)"
            ><Copy :size="14" />复制资产</button>
            <button
              v-if="editingManagedAsset && editingManagedAsset.asset.kind !== 'audio' && mergeCandidateAssets.length && !managedAssetChildDraft && !managedAssetMergeDraft && !managedAssetCopyDraft"
              type="button"
              class="btn btn-sm"
              :disabled="!canEditSharedProject || runningExtractionJobs.length > 0"
              :title="runningExtractionJobs.length ? '资产提取进行中，请等待完成后合并' : '合并到同一主体或合并为同一资产'"
              @click="beginManagedAssetMerge(editingManagedAsset.asset)"
            ><Layers :size="14" />合并到…</button>
            <button
              v-if="editingManagedAsset?.primary && !managedAssetChildDraft && !managedAssetMergeDraft && !managedAssetCopyDraft"
              ref="managedAssetAddButton"
              type="button"
              class="btn btn-sm"
              :disabled="!canEditSharedProject"
              @click="beginManagedAssetChild(editingManagedAsset.asset)"
            ><Plus :size="14" />添加子资产</button>
            <button type="button" class="btn btn-icon" aria-label="关闭资产编辑" @click="managedAssetEditor?.close()">
              <X :size="17" />
            </button>
          </div>
        </header>
        <form v-if="managedAssetChildDraft" class="vp-managed-asset-child-form" @submit.prevent="createManagedAssetChild">
          <div v-if="managedAssetChildPresets.length" class="vp-variant-presets">
            <span class="vp-variant-presets-label">快捷形态：</span>
            <button
              v-for="preset in managedAssetChildPresets"
              :key="preset"
              type="button"
              class="vp-preset-chip"
              @click="applyManagedAssetChildPreset(preset)"
            >+ {{ preset }}</button>
          </div>
          <label>
            <span>完整资产名</span>
            <input ref="managedAssetChildName" v-model="managedAssetChildDraft.name" class="input" required maxlength="180" />
          </label>
          <label>
            <span>版本名称</span>
            <input v-model="managedAssetChildDraft.versionLabel" class="input" required maxlength="180" />
          </label>
          <div class="vp-modal-header-actions">
            <button type="button" class="btn btn-sm" @click="cancelManagedAssetChild">取消</button>
            <button
              type="submit" class="btn btn-primary btn-sm"
              :disabled="!canEditSharedProject || !managedAssetChildDraft.name.trim() || !managedAssetChildDraft.versionLabel.trim()"
            >创建子资产</button>
          </div>
        </form>
        <form v-else-if="managedAssetMergeDraft && editingManagedAsset" class="vp-managed-asset-merge-form" @submit.prevent="requestManagedAssetMergeConfirmation">
          <p class="vp-modal-description">
            当跨集出现不同称呼（如「神秘人 → 真名」「白衣少女 → 苏清雪」）或同主体拆分时，可无损归并，保留已有定妆图与分镜绑定。
          </p>
          <div class="vp-merge-target-field">
            <label for="vp-merge-target-select">目标资产</label>
            <BaseSelect
              v-model="managedAssetMergeDraft.targetAssetId"
              input-id="vp-merge-target-select"
              :options="mergeCandidateOptions"
              :searchable="true"
              :disabled="assetMerging"
              :teleport-to="managedAssetMenuHost || managedAssetEditor || 'body'"
              placeholder="搜索并选择目标资产"
              aria-label="目标资产"
              menu-class="vp-workspace-menu"
            />
          </div>
          <fieldset class="vp-merge-modes" :disabled="assetMerging">
            <legend>归并方式</legend>
            <label class="vp-merge-mode-option">
              <input v-model="managedAssetMergeDraft.mode" type="radio" value="attach-variant" />
              <span>
                <strong>归入目标主体作为子形态（推荐 · 保留双方参考图）</strong>
                <small>适合「蒙面神秘人 → 真人」「不同衣服/场景天气」：原资产保留为目标主体的独立形态，第 1 集分镜仍用原造型，配音主体自动关联。</small>
              </span>
            </label>
            <label class="vp-merge-mode-option">
              <input v-model="managedAssetMergeDraft.mode" type="radio" value="consolidate" />
              <span>
                <strong>合并为同一个资产（仅改名/重复建档）</strong>
                <small>适合外观完全相同、只是前后称呼不同的资产：旧名自动记入目标别名，全项目分镜引用无损改绑到目标资产并清理冗余卡片。</small>
              </span>
            </label>
          </fieldset>
          <label v-if="managedAssetMergeDraft.mode === 'attach-variant'">
            <span>归入后的形态标签</span>
            <input v-model="managedAssetMergeDraft.versionLabel" class="input" maxlength="180" placeholder="例如：神秘人、蒙面黑衣、雪夜…" :disabled="assetMerging" />
          </label>
          <div class="vp-modal-header-actions">
            <button type="button" class="btn btn-sm" :disabled="assetMerging" @click="cancelManagedAssetMerge">取消</button>
            <button
              type="submit"
              class="btn btn-primary btn-sm"
              :disabled="!canEditSharedProject || assetMerging || !managedAssetMergeDraft.targetAssetId"
            >
              <LoaderCircle v-if="assetMerging" :size="13" class="animate-spin" />
              {{ assetMerging ? '正在合并…' : managedAssetMergeDraft.mode === 'attach-variant' ? '确认归入主体' : '确认无损合并' }}
            </button>
          </div>
        </form>
        <ScriptVideoManagedAssetCopyForm
          v-else-if="managedAssetCopyDraft && editingManagedAsset"
          :key="`copy-${managedAssetCopyDraft.sourceId}`"
          :source-asset="editingManagedAsset.asset"
          :is-source-primary="managedAssetCopyDraft.isSourcePrimary"
          :subject-name="managedAssetCopyDraft.subjectName"
          :default-name="managedAssetCopyDraft.defaultName"
          :default-version-label="managedAssetCopyDraft.defaultVersionLabel"
          :existing-assets="assets"
          :primary-asset-ids="primaryAssetImageIds"
          :disabled="!canEditSharedProject"
          @submit="confirmManagedAssetCopy"
          @cancel="cancelManagedAssetCopy"
        />
        <div
          v-for="{ asset, label, parentAsset, subjectAssetIds } in editingManagedAsset && !managedAssetChildDraft && !managedAssetMergeDraft && !managedAssetCopyDraft ? [editingManagedAsset] : []"
          :key="asset.id"
          class="vp-asset-edit-row"
          :title="asset.sourcePath || asset.name"
          tabindex="-1"
        >
          <span v-if="replacingImagePreviews[asset.id]" class="vp-asset-edit-image is-replacing" role="status" aria-label="正在替换图片">
            <img :src="replacingImagePreviews[asset.id]" :alt="asset.name" class="preview-uploaded" />
            <span class="vp-asset-replacing-overlay" aria-hidden="true">
              <LoaderCircle :size="16" class="animate-spin" />
            </span>
          </span>
          <button
            v-else-if="asset.image"
            type="button"
            class="vp-asset-edit-image vp-asset-preview-trigger"
            :aria-label="`查看${asset.name}大图`"
            aria-haspopup="dialog"
            title="点击查看大图"
            @click="assetImagePreview?.open(asset.image, asset.name, $event.currentTarget)"
          >
            <ScriptVideoPreviewAssetImage :asset="asset" />
          </button>
          <span v-else class="vp-asset-edit-image"><ScriptVideoPreviewAssetImage :asset="asset" /></span>
          <div class="vp-asset-edit-fields">
            <ScriptVideoAssetNameInput
              :name="asset.name"
              :disabled="!canEditSharedProject"
              :commit="value => renameAsset(asset, value)"
            />
            <label class="vp-asset-version-input">
              <span>版本</span>
              <input
                class="input"
                :value="asset.versionLabel ?? (label !== '默认' && label !== asset.name ? label : '')"
                placeholder="填写版本名称"
                maxlength="180"
                :disabled="!canEditSharedProject"
                @change="renameManagedAssetVersion(asset, $event)"
              />
            </label>
            <div v-if="asset.kind !== 'audio'" class="vp-asset-aliases" title="仅人工添加或合并后写入，用于跨集自动复用；AI 提取阶段不会自动写入泛称别名">
              <span class="vp-asset-aliases-label">确认别名</span>
              <div class="vp-asset-aliases-list">
                <span v-for="alias in asset.aliases ?? []" :key="alias" class="vp-alias-chip">
                  <span>{{ alias }}</span>
                  <button
                    type="button"
                    class="vp-alias-remove"
                    :aria-label="`移除别名 ${alias}`"
                    :disabled="!canEditSharedProject"
                    @click="removeManagedAssetAlias(asset, alias)"
                  ><X :size="11" /></button>
                </span>
                <form v-if="addingAliasForAssetId === asset.id" class="vp-alias-form" @submit.prevent="addManagedAssetAlias(asset)">
                  <input
                    v-model="aliasInputDraft"
                    class="input vp-alias-input"
                    placeholder="人工确认别名（如 神秘人）"
                    maxlength="120"
                    :disabled="!canEditSharedProject"
                  />
                  <button type="submit" class="btn btn-sm" :disabled="!canEditSharedProject || !aliasInputDraft.trim()">保存</button>
                  <button type="button" class="btn btn-ghost btn-sm" @click="addingAliasForAssetId = ''; aliasInputDraft = ''">取消</button>
                </form>
                <button
                  v-else
                  type="button"
                  class="vp-alias-add-btn"
                  :disabled="!canEditSharedProject"
                  @click="addingAliasForAssetId = asset.id; aliasInputDraft = ''"
                ><Plus :size="11" />添加别名</button>
              </div>
            </div>
            <div class="vp-asset-edit-meta">
              <BaseSelect
                v-if="asset.kind !== 'audio'"
                :model-value="asset.isCrowd ? 'crowd' : asset.kind"
                :options="assetKindOptions"
                :searchable="false"
                :teleport-to="managedAssetMenuHost || managedAssetEditor || 'body'"
                class="vp-asset-kind-select"
                :aria-label="`资产类型 ${asset.name}`"
                :disabled="!canEditSharedProject"
                @update:model-value="changeAssetKind(asset, $event)"
              />
              <span v-else>音频</span>
              <span v-if="label !== '默认' && label !== asset.name" class="vp-asset-version-label">{{ label }}</span>
              <span v-if="asset.kind === 'audio' && asset.voiceAudio" class="vp-asset-source" :title="asset.voiceAudio.name">{{ asset.voiceAudio.name }}</span>
              <span v-else-if="asset.sourcePath" class="vp-asset-source" :title="asset.sourcePath">{{ asset.sourcePath }}</span>
            </div>
            <span v-if="asset.sourceEpisodes?.length" class="vp-asset-source" :title="asset.sourceTitles?.join('、')">第 {{ asset.sourceEpisodes.join('、') }} 集</span>
            <span v-else-if="asset.sourceTitles?.length" class="vp-asset-source" :title="asset.sourceTitles.join('、')">{{ asset.sourceTitles.join('、') }}</span>
          </div>
          <div v-if="asset.kind !== 'audio' && (asset.imagePrompt !== undefined || asset.assetIdentity || asset.imageStatus || editingAssetImagePromptId === asset.id)" class="vp-asset-image-prompt">
            <label>
              <span>完整生图提示词</span>
              <textarea
                v-model="asset.imagePrompt"
                class="textarea"
                rows="6"
                maxlength="16000"
                placeholder="填写生图提示词后再生成图片"
                :aria-label="`${asset.name}的生图提示词`"
                :disabled="!canEditSharedProject || assetImageRunning(asset)"
              />
            </label>
            <div v-if="asset.imagePrompt || asset.imageStatus" class="vp-asset-image-state">
              <label v-if="asset.imagePrompt?.trim() && asset.imageStatus !== 'delivery_pending'" class="vp-asset-image-selection">
                <input v-model="selectedAssetImages" type="checkbox" :value="asset.id" :disabled="!canEditSharedProject || assetImageRunning(asset) || preparingMidjourneyPrompt(asset)" :aria-label="`选择${asset.name}批量生成`" />
                <span>加入批量</span>
              </label>
              <button
                v-if="asset.kind === 'scene' && asset.imagePrompt?.trim()"
                type="button" class="btn btn-sm"
                :disabled="!canEditSharedProject || assetImageRunning(asset) || replacingImages.has(asset.id) || preparingMidjourneyPrompt(asset)"
                @click="prepareMidjourneyAssetPrompt(asset)"
              >
                {{ preparingMidjourneyPrompt(asset) ? '正在整理…' : '整理 MJ 提示词' }}
              </button>
              <span :class="{ 'vp-asset-error': asset.imageStatus === 'failed' }" role="status">{{ assetImageStatusLabel(asset) }}</span>
            </div>
            <p v-if="asset.imageError && (asset.imageStatus === 'failed' || asset.imageStatus === 'delivery_pending')" class="vp-asset-error" role="status">{{ asset.imageError }}</p>
          </div>
          <ScriptVideoAssetBasePicker
            v-if="asset.kind !== 'audio'"
            :asset="asset"
            :assets="assets"
            :parent-asset="parentAsset"
            :subject-asset-ids="subjectAssetIds"
            :disabled="!canEditSharedProject || assetImageRunning(asset) || replacingImages.has(asset.id)"
            @select="setManagedAssetBaseAsset(asset, $event)"
            @preview="({ image, name, trigger }) => assetImagePreview?.open(image, name, trigger)"
          />
          <div class="vp-asset-edit-actions">
            <button
              v-if="canRetryAssetImageDelivery(asset)"
              type="button" class="btn btn-primary btn-sm"
              :disabled="!canEditSharedProject || assetImageRunning(asset) || replacingImages.has(asset.id)"
              @click="retryAssetImageDelivery(asset)"
            >
              <LoaderCircle v-if="assetImageRunning(asset)" :size="13" class="animate-spin" />
              <Download v-else :size="13" />
              {{ assetImageRunning(asset) ? '正在取回…' : '重试取图' }}
            </button>
            <button
              v-if="asset.kind !== 'audio'"
              type="button" class="btn btn-sm"
              :class="{ 'btn-primary': !canRetryAssetImageDelivery(asset) }"
              :disabled="!canEditSharedProject || assetImageRunning(asset) || replacingImages.has(asset.id) || preparingMidjourneyPrompt(asset)"
              @click="requestAssetImageGeneration(asset, $event)"
            >
              <LoaderCircle v-if="assetImageRunning(asset) && !canRetryAssetImageDelivery(asset)" :size="13" class="animate-spin" />
              <RefreshCw v-else-if="asset.image || asset.imageStatus === 'failed' || asset.imageStatus === 'delivery_pending'" :size="13" />
              <Sparkles v-else :size="13" />
              {{ assetImageRunning(asset) && !canRetryAssetImageDelivery(asset) ? (assetImageSaving(asset) ? '等待保存…' : '生成中…') : asset.image || asset.imageStatus === 'failed' || asset.imageStatus === 'delivery_pending' ? '重新生成图片' : '生成图片' }}
            </button>
            <button
              v-if="asset.kind !== 'audio'"
              type="button"
              class="btn btn-sm"
              aria-haspopup="dialog"
              :disabled="!canEditSharedProject || assetImageRunning(asset) || replacingImages.has(asset.id) || preparingMidjourneyPrompt(asset) || canRetryAssetImageDelivery(asset)"
              @click="openAssetPrimaryReferenceDialog(asset, $event)"
            >
              <ImagePlus :size="13" />
              主图垫图
            </button>
            <button
              v-if="asset.kind !== 'audio'"
              type="button"
              class="btn btn-sm"
              aria-haspopup="dialog"
              :disabled="!canEditSharedProject || assetImageRunning(asset) || replacingImages.has(asset.id) || preparingMidjourneyPrompt(asset)"
              @click="openAssetReferenceDialog(asset, $event)"
            >
              <ImagePlus :size="13" />
              垫图生成子资产
            </button>
            <button
              v-if="asset.kind !== 'audio' && assetImageRunning(asset) && !canRetryAssetImageDelivery(asset)"
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="cancelingAssetImages"
              @click="cancelAssetImages([asset.id])"
            >
              {{ cancelingAssetImages ? '取消中…' : '取消生成' }}
            </button>
            <button
              v-if="asset.kind === 'scene'"
              type="button" class="btn btn-sm"
              :disabled="!canEditSharedProject || assetImageRunning(asset) || replacingImages.has(asset.id) || preparingMidjourneyPrompt(asset)"
              @click="requestAssetImageGeneration(asset, $event, 'midjourney')"
            >
              MJ 出图
            </button>
            <button v-if="asset.kind === 'audio'" type="button" class="btn btn-sm" aria-haspopup="dialog"
              :disabled="!canEditSharedProject || voiceEdits.has(asset.id)" @click="openAudioPicker(asset, $event)">项目音频库</button>
            <label v-if="asset.kind === 'audio'" class="btn btn-sm vp-asset-replace" :class="{ 'is-replacing': voiceEdits.has(asset.id) }" :aria-busy="voiceEdits.has(asset.id)">
              <LoaderCircle v-if="voiceEdits.has(asset.id)" :size="13" class="animate-spin" aria-hidden="true" />
              <Upload v-else :size="13" aria-hidden="true" />
              {{ voiceEdits.has(asset.id) ? (asset.voiceAudio?.url ? '替换中…' : '上传中…') : (asset.voiceAudio?.url ? '替换音频' : '上传音频') }}
              <input
                type="file"
                accept=".mp3,.wav,audio/mpeg,audio/wav,audio/x-wav"
                class="vp-replace-file"
                :aria-label="`替换音频 ${asset.name}`"
                :disabled="!canEditSharedProject || voiceEdits.has(asset.id)"
                @change="replacePromptAudio(asset.id, $event)"
              />
            </label>
            <button
              v-else
              type="button"
              class="btn btn-sm vp-asset-replace"
              :class="{ 'is-replacing': replacingImages.has(asset.id) }"
              :aria-busy="replacingImages.has(asset.id)"
              :aria-label="`替换图片 ${asset.name}`"
              aria-haspopup="dialog"
              :disabled="!canEditSharedProject || replacingImages.has(asset.id) || assetImageRunning(asset)"
              @click="openAssetImageReplaceDialog(asset, $event)"
            >
              <LoaderCircle v-if="replacingImages.has(asset.id)" :size="13" class="animate-spin" aria-hidden="true" />
              <Upload v-else :size="13" aria-hidden="true" />
              {{ replacingImages.has(asset.id) ? '替换中…' : '替换图片' }}
            </button>
            <button
              type="button"
              class="btn btn-icon vp-asset-delete"
              :aria-label="`删除资产 ${asset.name}`"
              aria-haspopup="dialog"
              title="删除资产"
              :disabled="!canEditSharedProject || deletingAssets || assetImageRunning(asset) || replacingImages.has(asset.id)"
              @click="requestAssetDeletion(asset)"
            >
              <Trash2 :size="14" />
            </button>
          </div>
          <p v-if="replacingImageErrors[asset.id]" class="vp-asset-error vp-asset-replace-error" role="alert">{{ replacingImageErrors[asset.id] }}</p>
          <ScriptVideoCharacterVoice
            v-if="!asset.isCrowd && isVoiceAssetKind(asset.kind)"
            :key="`${currentProject.id}/${currentEpisode.id}/${asset.id}`"
            class="vp-asset-voice"
            :asset="asset"
            :disabled="!episodeOpen || !!voiceEditForAsset(asset)"
            :uploading="voiceEditForAsset(asset)?.operation === 'upload'"
            :confirming-age="voiceEdits.get(asset.id)?.operation === 'age'"
            :generating="voiceIsGenerating(asset)"
            :pending-state="projectVoices.lookup(asset)?.state"
            :canceling="voiceCanceling.has(asset.id)"
            :shared-voice-present="sharedVoicePresent(asset)"
            :already-generated="voiceWasGenerated(asset)"
            :generation-error="voiceGenerationError(asset.id)"
            :video-url="voiceJobs.get(asset.id)?.videoUrl"
            :generation-options="voiceGenerationOptions"
            :generation-message="voiceGenerationMessage"
            :generation-loading="voiceOptionsLoading"
            :description-loading="voiceDescriptionLoading.has(asset.id)"
            :description-error="voiceDescriptionErrors.get(asset.id) || ''"
            @choose-audio="openAudioPicker(asset, $event)"
            @upload="uploadCharacterVoice(asset.id, $event)"
            @remove="removeCharacterVoice(asset.id)"
            @model-voice="setCharacterModelVoice(asset.id, $event)"
            @confirm-age="confirmCharacterVoiceAge(asset.id, $event)"
            @generate="generateCharacterVoice(asset.id, $event)"
            @cancel-generate="cancelCharacterVoiceGeneration(asset.id)"
            @generate-description="generateAssetVoiceDescription(asset.id, $event)"
          />
          <audio v-else-if="asset.kind === 'audio' && asset.voiceAudio?.url" class="vp-asset-voice"
            :key="asset.voiceAudio.url" :src="asset.voiceAudio.url" :aria-label="`试听音频 ${asset.name}`" controls preload="none" />
        </div>
        <div ref="managedAssetMenuHost" class="vp-managed-asset-menu-host" />
      </dialog>
      <dialog ref="batchVoiceDialog" class="vp-delete-dialog vp-batch-images" aria-label="批量生成角色音频">
        <h2>批量生成角色音频</h2>
        <p>全项目角色 · 仅补缺失的音频。共用音色的造型只生成一次，跳过群众、生物、已有音频、生成中和音色冲突的角色。</p>
        <p>Seedance 2.0 Mini · 720p · {{ channelLoading ? '正在检查渠道…' : batchVoiceChannels.filter(o => !o.disabledReason).length + ' / ' + batchVoiceChannels.length + ' 个渠道可用' }}</p>
        <label class="vp-batch-primary">生成账号
          <select v-model="batchVoiceModel" class="vp-voice-batch-model" :disabled="!batchVoiceChannels.length">
            <option v-if="!batchVoiceModel" value="" disabled>{{ channelLoading ? '正在读取…' : '暂无可用渠道' }}</option>
            <option v-if="availableVoiceChannels.length" value="all">全部可用渠道（{{ availableVoiceChannels.length }} 个 · 最高 {{ allVoiceLimit }} 条并发）</option>
            <option v-for="option in batchVoiceChannels" :key="option.key" :value="option.key" :disabled="!!option.disabledReason">{{ option.label }} · 2.0 Mini · 720p{{ option.disabledReason ? '（' + option.disabledReason + '）' : '' }}</option>
          </select>
        </label>
        <p v-if="!channelLoading && (channelMessage || batchVoiceChannels.some(o => o.disabledReason) || !batchVoiceChannels.length)">
          {{ channelMessage || '请检查即梦积分或 LibTV 账号的授权和模型支持。' }}
          <button type="button" class="btn btn-sm" @click="openBatchVoiceDialog">刷新渠道</button>
        </p>
        <p v-if="voiceWorkSummary" role="status">{{ voiceWorkSummary }}，已跳过这些音色。</p>
        <p v-if="batchVoiceTargets.length">将生成 {{ batchVoiceTargets.length }} 条音频，使用 Seedance 2.0 Mini，每条按 5 秒视频计费。<span v-if="batchVoiceMissingDescriptions">其中 {{ batchVoiceMissingDescriptions }} 条缺少声音描述，将先调用文字模型补齐。</span></p>
        <p v-else>当前没有可批量补生成的角色音频。</p>
        <p v-if="batchVoiceOptions.length">最多同时生成 {{ selectedVoiceLimit }} 条，当前空位 {{ selectedVoiceFree }} 个。{{ batchVoiceModel === 'all' ? '各账号分别计费，空位自动补上。' : '' }}积分不足的账号会跳过，余额未知时由平台确认。</p>
        <p>可关闭资产窗口，刷新页面或切换项目会停止后续提交。</p>
        <div class="vp-delete-actions">
          <button type="button" class="btn" @click="batchVoiceDialog?.close()">取消</button>
          <button type="button" class="btn btn-primary" :disabled="!batchVoiceOptions.length || !batchVoiceTargets.length || voiceBatch?.running || !canEditSharedProject" @click="confirmBatchVoices">
            确认生成 {{ batchVoiceTargets.length }} 条
          </button>
        </div>
      </dialog>
      <dialog ref="batchImageDialog" class="vp-delete-dialog vp-batch-images" aria-label="批量生图">
        <h2>{{ crowdBatch ? '群众生图 / 重画' : '批量生图' }}</h2>
        <p>{{ selectedAssetImages.size ? '已勾选的资产' : batchCategoryLabel }} · 跳过正在生成、待取回和没有提示词的资产。</p>
        <label v-if="!selectedAssetImages.size" class="vp-batch-primary">
          <input v-model="batchPrimaryOnly" type="checkbox" />仅生成主图，跳过子资产
        </label>
        <label v-for="option in batchImageOptions" :key="option.value" class="vp-batch-option" :class="{ chosen: batchImageMode === option.value }">
          <input v-model="batchImageMode" type="radio" name="batch-image-mode" :value="option.value" />
          <span>{{ option.label }}</span><strong>{{ option.count }} 张</strong>
        </label>
        <p v-if="batchImageMode === 'all' && existingBatchImageCount" class="vp-delete-error">
          包含 {{ existingBatchImageCount }} 张已有图片（含上传的图片），生成成功后会替换原图并消耗生图额度。
        </p>
        <p v-else>{{ batchAssetImageTargets.length ? '按所选模型计费，缺少关联底图的资产将跳过。' : '当前范围没有符合条件的资产。' }}</p>
        <div class="vp-delete-actions">
          <button type="button" class="btn" @click="batchImageDialog?.close()">取消</button>
          <button type="button" class="btn btn-primary" :disabled="!batchAssetImageTargets.length || !canEditSharedProject" @click="confirmBatchImages">
            确认生成 {{ batchAssetImageTargets.length }} 张
          </button>
        </div>
      </dialog>
      <dialog
        ref="episodeDeleteDialog"
        class="vp-delete-dialog"
        :aria-labelledby="episodeDeleteTitleId"
        :aria-describedby="episodeDeleteMessageId"
        @cancel="deletingEpisodeId && $event.preventDefault()"
        @close="pendingEpisodeDeletion = undefined"
      >
        <h2 :id="episodeDeleteTitleId">删除分集</h2>
        <p :id="episodeDeleteMessageId">确定删除「{{ pendingEpisodeDeletion?.label }}」吗？本集的剧本、分镜和生成记录将被移除，项目资产会保留。</p>
        <p v-if="episodeDeleteError" class="vp-delete-error" role="alert">{{ episodeDeleteError }}</p>
        <div class="vp-delete-actions">
          <button type="button" class="btn" autofocus :disabled="!!deletingEpisodeId" @click="episodeDeleteDialog?.close()">取消</button>
          <button type="button" class="btn vp-confirm-delete" :disabled="!!deletingEpisodeId" @click="confirmEpisodeDeletion">
            {{ deletingEpisodeId ? '删除中…' : '确认删除' }}
          </button>
        </div>
      </dialog>
      <dialog
        v-if="episodeOpen"
        ref="assetDeleteDialog"
        class="vp-delete-dialog"
        :aria-labelledby="assetDeleteTitleId"
        :aria-describedby="assetDeleteMessageId"
        @close="pendingAssetDeletion = undefined"
      >
        <h2 :id="assetDeleteTitleId">{{ pendingAssetDeletion?.kind === 'all' ? '删除全部资产' : '删除资产' }}</h2>
        <p :id="assetDeleteMessageId">
          <template v-if="pendingAssetDeletion?.kind === 'all'">确定删除本项目的全部 {{ pendingAssetDeletion.ids.length }} 项资产吗？包含所有分类和当前未显示的资产。使用了它们的片段可能需要重新选择素材。</template>
          <template v-else>确定从项目资产中删除「{{ pendingAssetDeletion?.name }}」吗？使用了它的片段可能需要重新选择素材。</template>
        </p>
        <div class="vp-delete-actions">
          <button type="button" class="btn" autofocus @click="assetDeleteDialog?.close()">取消</button>
          <button type="button" class="btn vp-confirm-delete" @click="confirmAssetDeletion">确认删除</button>
        </div>
      </dialog>
      <dialog
        v-if="episodeOpen"
        ref="assetMergeConfirmDialog"
        class="vp-delete-dialog vp-merge-confirm-dialog"
        :aria-labelledby="assetMergeConfirmTitleId"
        :aria-describedby="assetMergeConfirmMessageId"
        @cancel="assetMerging && $event.preventDefault()"
        @close="hideMergeHoverPreview(); pendingAssetMergeConfirmation = undefined"
      >
        <h2 :id="assetMergeConfirmTitleId">
          {{ pendingAssetMergeConfirmation?.mode === 'attach-variant' ? '二次确认：归入目标主体' : '二次确认：合并为同一资产' }}
        </h2>
        <p :id="assetMergeConfirmMessageId">请核对以下即将合入的资产信息，确认无误后再执行：</p>
        <dl v-if="pendingAssetMergeConfirmation" class="vp-merge-confirm-summary">
          <div>
            <dt>待合入资产</dt>
            <dd>
              <div class="vp-merge-confirm-asset">
                <button
                  v-if="pendingAssetMergeConfirmation.sourceAsset.image"
                  type="button"
                  class="vp-merge-confirm-thumb vp-asset-preview-trigger"
                  :aria-label="`查看${pendingAssetMergeConfirmation.sourceName}大图`"
                  aria-haspopup="dialog"
                  title="移入预览，点击查看大图"
                  @mouseenter="showMergeHoverPreview(pendingAssetMergeConfirmation.sourceAsset, $event)"
                  @mouseleave="hideMergeHoverPreview"
                  @focus="showMergeHoverPreview(pendingAssetMergeConfirmation.sourceAsset, $event)"
                  @blur="hideMergeHoverPreview"
                  @click="openMergeConfirmAssetImage(pendingAssetMergeConfirmation.sourceAsset, $event.currentTarget)"
                >
                  <ScriptVideoPreviewAssetImage :asset="pendingAssetMergeConfirmation.sourceAsset" />
                </button>
                <span v-else class="vp-merge-confirm-thumb is-empty" aria-hidden="true">
                  <ScriptVideoPreviewAssetImage :asset="pendingAssetMergeConfirmation.sourceAsset" />
                </span>
                <div class="vp-merge-confirm-asset-info">
                  <strong>{{ pendingAssetMergeConfirmation.sourceName }}</strong>
                  <span class="vp-merge-confirm-meta">
                    {{ pendingAssetMergeConfirmation.sourceKindLabel }} · {{ pendingAssetMergeConfirmation.sourceHasImage ? '已有参考图' : '暂无参考图' }}<template v-if="pendingAssetMergeConfirmation.sourceKindLabel === '角色'"> · {{ pendingAssetMergeConfirmation.sourceHasVoice ? '已有配音' : '暂无配音' }}</template><template v-if="pendingAssetMergeConfirmation.sourceEpisodes.length"> · 第 {{ pendingAssetMergeConfirmation.sourceEpisodes.join('、') }} 集</template>
                  </span>
                </div>
              </div>
            </dd>
          </div>
          <div>
            <dt>合入目标</dt>
            <dd>
              <div class="vp-merge-confirm-asset">
                <button
                  v-if="pendingAssetMergeConfirmation.targetAsset.image"
                  type="button"
                  class="vp-merge-confirm-thumb vp-asset-preview-trigger"
                  :aria-label="`查看${pendingAssetMergeConfirmation.targetName}大图`"
                  aria-haspopup="dialog"
                  title="移入预览，点击查看大图"
                  @mouseenter="showMergeHoverPreview(pendingAssetMergeConfirmation.targetAsset, $event)"
                  @mouseleave="hideMergeHoverPreview"
                  @focus="showMergeHoverPreview(pendingAssetMergeConfirmation.targetAsset, $event)"
                  @blur="hideMergeHoverPreview"
                  @click="openMergeConfirmAssetImage(pendingAssetMergeConfirmation.targetAsset, $event.currentTarget)"
                >
                  <ScriptVideoPreviewAssetImage :asset="pendingAssetMergeConfirmation.targetAsset" />
                </button>
                <span v-else class="vp-merge-confirm-thumb is-empty" aria-hidden="true">
                  <ScriptVideoPreviewAssetImage :asset="pendingAssetMergeConfirmation.targetAsset" />
                </span>
                <div class="vp-merge-confirm-asset-info">
                  <span class="vp-merge-confirm-asset-title">
                    <strong>{{ pendingAssetMergeConfirmation.targetName }}</strong>
                    <span v-if="pendingAssetMergeConfirmation.targetVersionLabel" class="vp-merge-confirm-tag">{{ pendingAssetMergeConfirmation.targetVersionLabel }}</span>
                  </span>
                  <span class="vp-merge-confirm-meta">{{ pendingAssetMergeConfirmation.targetHasImage ? '已有参考图' : '暂无参考图' }}</span>
                </div>
              </div>
            </dd>
          </div>
          <div>
            <dt>归并方式</dt>
            <dd>{{ pendingAssetMergeConfirmation.mode === 'attach-variant' ? '归入目标主体作为子形态（保留双方参考图）' : '合并为同一个资产（将移除原资产卡片）' }}</dd>
          </div>
          <div v-if="pendingAssetMergeConfirmation.mode === 'attach-variant'">
            <dt>形态标签</dt>
            <dd>{{ pendingAssetMergeConfirmation.versionLabel }}</dd>
          </div>
          <div v-else>
            <dt>旧名处理</dt>
            <dd>将「{{ pendingAssetMergeConfirmation.sourceName }}」保留为目标资产的确认别名</dd>
          </div>
          <div>
            <dt>影响说明</dt>
            <dd class="vp-merge-confirm-note">
              {{ pendingAssetMergeConfirmation.mode === 'attach-variant'
                ? '原资产将作为独立子形态挂在目标主体下，原有分镜继续使用原造型，角色配音主体自动关联。'
                : '原资产卡片将被清理，全项目分镜中对它的引用将无损改绑到目标资产，执行后无法直接撤销。' }}
            </dd>
          </div>
        </dl>
        <div
          v-if="mergeHoverPreview"
          class="vp-merge-hover-preview"
          :style="{ left: `${mergeHoverPreview.left}px`, top: `${mergeHoverPreview.top}px` }"
          aria-hidden="true"
        >
          <img :src="mergeHoverPreview.image" :alt="mergeHoverPreview.name" />
          <div class="vp-merge-hover-preview-caption">
            <strong>{{ mergeHoverPreview.name }}</strong>
            <span>点击查看大图</span>
          </div>
        </div>
        <div class="vp-delete-actions">
          <button type="button" class="btn" autofocus :disabled="assetMerging" @click="closeManagedAssetMergeConfirmation">返回修改</button>
          <button type="button" class="btn btn-primary" :disabled="assetMerging" @click="confirmManagedAssetMerge">
            <LoaderCircle v-if="assetMerging" :size="13" class="animate-spin" />
            {{ assetMerging ? '正在合并…' : pendingAssetMergeConfirmation?.mode === 'attach-variant' ? '确认归入主体' : '确认无损合并' }}
          </button>
        </div>
      </dialog>
      <ScriptVideoMultiEpisodeBatchModal
        ref="multiEpisodeBatchModal"
        :project-id="currentProject.id"
        :project-title="currentProject.title"
        :current-episode-id="currentEpisode.id"
        :model-config-id="currentEpisode.modelConfigId"
        :model-name="currentEpisode.modelName"
        :model-label="currentEpisode.modelLabel || currentEpisode.modelName"
        :aspect-ratio="effectiveAspectRatio"
        :resolution="videoResolution"
        :prompt-mode="videoPromptMode"
        :request="scriptVideoRequest"
        @submitted="onMultiEpisodeBatchUpdated"
        @canceled="onMultiEpisodeBatchUpdated"
      />
    </Teleport>
  </div>
</template>

<script setup lang="ts">
// Script-to-video production workspace using the existing studio design tokens.
definePageMeta({ alias: ['/script-to-video'] })
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  Download,
  FileText,
  FolderOpen,
  ImagePlus,
  Images,
  Layers,
  LoaderCircle,
  MonitorPlay,
  Package,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { onBeforeRouteLeave } from 'vue-router'
import AssetImagePreview from '~/components/AssetImagePreview.vue'
import ScriptVideoAssetBasePicker from '~/components/ScriptVideoAssetBasePicker.vue'
import ScriptVideoAssetTransferModal from '~/components/ScriptVideoAssetTransferModal.vue'
import ScriptVideoMultiEpisodeBatchModal from '~/components/ScriptVideoMultiEpisodeBatchModal.vue'
import ScriptVideoPackExportModal from '~/components/ScriptVideoPackExportModal.vue'
import ScriptVideoAddSegmentButton from '~/components/ScriptVideoAddSegmentButton.vue'
import { uploadScriptVideoCardFile } from '~/utils/scriptVideoCardUpload'
import ScriptVideoAssetReferenceDialog, { type ReferenceImageSubmitPayload } from '~/components/ScriptVideoAssetReferenceDialog.vue'
import ScriptVideoAssetPrimaryReferenceDialog, { type PrimaryReferenceImageSubmitPayload } from '~/components/ScriptVideoAssetPrimaryReferenceDialog.vue'
import { runPrimaryAssetReferenceGenerate } from '~/utils/scriptVideoPrimaryReferenceGenerate'
import ScriptVideoAssetImageReplaceDialog from '~/components/ScriptVideoAssetImageReplaceDialog.vue'
import ScriptVideoAudioPicker from '~/components/ScriptVideoAudioPicker.vue'
import { referenceAudioError, type PickedAudio } from '~/utils/scriptVideoAudioPicker'
import ScriptVideoManagedAssetCreateCard from '~/components/ScriptVideoManagedAssetCreateCard.vue'
import ScriptVideoManagedAssetCopyForm from '~/components/ScriptVideoManagedAssetCopyForm.vue'
import ScriptVideoEpisodePreview from '~/components/ScriptVideoEpisodePreview.vue'
import {
  createManagedPlaceholderAsset,
  inheritPrimaryAssetVoiceFields,
  insertCreatedManagedAsset,
  validateManagedAssetCreate,
  type CreatableManagedAssetKind,
} from '~/utils/scriptVideoManagedAssetCreate'
import {
  buildCopiedManagedAsset,
  nextCopiedManagedAssetName,
  nextCopiedManagedAssetVersionLabel,
  validateManagedAssetCopy,
  type ManagedAssetCopyRole,
} from '~/utils/scriptVideoManagedAssetCopy'
import { useScriptVideoAssetImageProgress } from '~/composables/useScriptVideoAssetImageProgress'
import { useScriptVideoCrossProjectImages } from '~/composables/useScriptVideoCrossProjectImages'
import { useScriptVideoFindReplace } from '~/composables/useScriptVideoFindReplace'
import { useScriptVideoReferenceFrames } from '~/composables/useScriptVideoReferenceFrames'
import { useScriptVideoRuns, type VideoRun } from '~/composables/useScriptVideoRuns'
import { usesJimengVideo } from '~/utils/jimengVideo'
import { splitScriptVideoDeliveryPrefix } from '../../../../backend/src/services/script-video-final-prompt-edit'
import { formatJimengScriptPrompt } from '../../../../backend/src/services/jimeng-reference-labels'
import { LIBTV_VIDEO_RATIOS, libtvVideoModel } from '../../../../backend/src/services/libtv-video-models'
import { updreamVideoModel } from '../../../../backend/src/services/updream-video-models'
import {
  SCRIPT_VIDEO_DEFAULT_STYLE_ID,
  SCRIPT_VIDEO_STYLE_PRESETS,
  getScriptVideoStylePreset,
  hasScriptVideoPromptBody,
  isScriptVideoStylePreset,
  splitScriptVideoPromptStyle,
  type ScriptVideoStylePreset,
} from '../../../../backend/src/services/script-video-style'
import { buildScriptVideoDelivery, getScriptVideoMissingVoices, scriptVideoDeliveryTags, type ScriptVideoContinuation, type ScriptVideoLightingRange } from '../../../../backend/src/services/script-video-delivery'
import { extractScriptVideoPromptDuration, resolveScriptVideoCardDuration, scriptVideoModelDuration } from '../../../../backend/src/services/script-video-capabilities'
import { DEFAULT_VIDEO_PROMPT_MODE, isVideoPromptMode, type ScriptVideoPromptMode } from '../../../../backend/src/services/video-prompt-mode'
import {
  customStoryboardTemplateId,
  DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE,
  isCustomScriptVideoStoryboardMode,
  type ScriptVideoStoryboardMode,
  type ScriptVideoStoryboardTemplate,
} from '../../../../backend/src/services/script-video-storyboard-mode'
import {
  customCombatTemplateId,
  DEFAULT_SCRIPT_VIDEO_COMBAT_MODE,
  type ScriptVideoCombatMode,
  type ScriptVideoCombatTemplate,
} from '../../../../backend/src/services/script-video-combat-mode'
import {
  customAssetExtractionTemplateId,
  DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE,
  type ScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionTemplate,
} from '../../../../backend/src/services/script-video-asset-extraction-mode'
import { latestScriptVideoTaskUrls, officialScriptVideoUrl } from '../../../../backend/src/services/script-video-versions'
import {
  buildSharedEpisodeActivity,
  clearCanceledFromActivity,
  collectCardActiveVideoJobIds,
  collectEpisodeActiveVideoJobIds,
  createEmptySharedEpisodeActivity,
  mergeBatchResponseIntoActivity,
  resolveBatchVideoButtonLabel,
  resolvePendingBatchVideoCards,
  resolveSegmentVideoDisplayStatus,
  type SharedEpisodeActivityState,
} from '~/utils/scriptVideoBatchStatus'
import { AICOST_VIDEO_RATIOS, aicostVideoModelCapabilities } from '../../../../backend/src/services/aicost-video-models'
import { seedanceModelLimits } from '../../../../backend/src/services/seedance-models'
import { scriptVideoAssetBindingIssues } from '../../../../backend/src/services/script-video-asset-bindings'
import type { ScriptVideoAssetPlan } from '../../../../backend/src/services/script-video-asset-plan'
import { stripCharacterLayout } from '../../../../backend/src/services/script-video-asset-image-prompt'
import { buildScriptVideoAssetPackage } from '../../../../backend/src/services/script-video-asset-package'
import { isScriptVideoEpisodeProgress, SCRIPT_VIDEO_EPISODE_PROGRESS_OPTIONS, type ScriptVideoEpisodeProgress } from '../../../../backend/src/services/script-video-episode-progress'
import {
  hasScriptVideoStoryboard,
  scriptVideoCardPlayback,
  listScriptVideoVersions,
  scriptVideoEpisodeProgress,
  type PreviewCard,
  type PreviewAsset,
  type PreviewProduction,
  type PreviewVoiceAgeStage,
  type PreviewVoiceGenerationRequest,
} from '~/utils/scriptVideoPreview'
import { downloadPreviewFile, exportPreviewPackage } from '~/utils/scriptVideoPreviewExport'
import {
  scriptVideoAssetsForEpisode,
  scriptVideoPrimaryAssetIds,
  scriptVideoPrimaryPackageVersion,
  scriptVideoVisibleAssetPackages,
} from '~/utils/scriptVideoEpisodeAssets'
import {
  importPreviewAssets,
  planPreviewAssetImport,
} from '~/utils/scriptVideoPreviewAssets'
import {
  formatManagedAssetMergeOption,
  orderManagedAssetMergeCandidates,
} from '~/utils/scriptVideoManagedAssetMerge'
import {
  buildInsertedSegmentCard,
  insertSegmentCardAt,
  type SegmentInsertPosition,
} from '~/utils/scriptVideoCardInsert'
import {
  validatePreviewCards,
  type PreviewValidation,
} from '~/utils/scriptVideoPreviewValidation'

import { aiConfigAPI, galleryAssetAPI, uploadAPI } from '~/composables/useApi'
import { prepareImageUpload } from '~/utils/prepareImageUpload'
import { useProjectVoiceWork, type VoiceWorkItem } from '~/composables/useProjectVoiceWork'
import { resolveTextModelSelection } from '~/utils/text-model-selection'
import type { ExistingScriptEpisode, PlannedScriptImportItem } from '~/utils/scriptVideoScriptImport'
import type { ProjectSettingsTab } from '~/components/ScriptVideoProjectSettingsModal.vue'
import type {
  EpisodeExtractionJob,
  GenerateStoryboardPayload,
  TextModelChoice,
} from '~/components/ScriptVideoEpisodeActions.vue'
import type { ProjectModelOption } from '../../../../backend/src/services/project-model-options'
import {
  scriptVideoRequest,
  scriptVideoSession,
  scriptVideoJobError,
  waitScriptVideoJob,
  ScriptVideoRequestError,
  createScriptVideoUuid,
  type FinalPromptDelivery,
  type FinalPromptReference,
  type ScriptVideoClientJob,
  type ScriptVideoJobProgress,
  type ScriptVideoRevisionCandidate,
} from '~/utils/scriptVideoClient'
import { syncRenamedAssetInProjectPrompts } from '../../../../backend/src/services/script-video-asset-lookup'
import { applyScriptVideoChanges, diffScriptVideoChanges } from '../../../../backend/src/services/script-video-sync'
import { normalizeScriptVideoResolution, resolveScriptVideoResolution, SCRIPT_VIDEO_DEFAULT_RESOLUTIONS, scriptVideoModelResolutions } from '../../../../backend/src/services/script-video-resolution'
import {
  normalizeScriptVideoAspectRatio,
  normalizeScriptVideoEpisodeAspectRatio,
  resolveScriptVideoAspectRatio,
  SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS,
  scriptVideoModelAspectRatios,
} from '../../../../backend/src/services/script-video-aspect-ratio'
import { openScriptVideoTextDrafts, readScriptVideoDrafts, writeScriptVideoDraft, type ScriptVideoDraft } from '~/utils/scriptVideoDrafts'
import { readSiteAccount } from '~/utils/siteSession'
import { useActiveGroup } from '~/composables/useActiveGroup'
import { mergeScriptVideoProject } from '~/utils/scriptVideoStateMerge'
import {
  captureScriptVideoScroll,
  readScriptVideoViewPosition,
  restoreScriptVideoScroll,
  restoreScriptVideoStage,
  writeScriptVideoViewPosition,
  type ScriptVideoEditorTab,
  type ScriptVideoStage as Stage,
  type ScriptVideoViewPosition,
} from '~/utils/scriptVideoViewPosition'

const stages: Array<{ id: Stage; label: string }> = [
  { id: 'materials', label: '剧本与资产' },
  { id: 'production', label: '视频制作' },
]
type Task = {
  id: string
  taskId?: number
  cardId: string
  cardVersion: number
  title?: string
  status: 'processing' | 'completed' | 'failed' | 'canceled'
  videoUrl?: string
  staleResult?: boolean
  error?: string
  code?: string
  canRecover?: boolean
  stage?: string
  modelLabel?: string
  duration?: number
  configId?: number
  spec?: string
  parts?: number
  continuation?: ScriptVideoContinuation
  lightingRanges?: ScriptVideoLightingRange[]
  lightingReviewShots?: number[]
  jimengDraftOnly?: boolean
  jimengCanvasUrl?: string
  jimengNodeId?: string
}
type PreviewEpisode = {
  id: string
  revision?: number
  _loaded?: boolean
  _episodeRevision?: number
  progress?: ReturnType<typeof scriptVideoEpisodeProgress>
  progressOverride?: ScriptVideoEpisodeProgress | null
  number: number
  title: string
  script: string
  sourceChapters?: { title: string; script?: string; sourcePath?: string; sourceStart?: number; sourceEnd?: number }[]
  sceneEstimates?: { sceneId: string; seconds: number }[]
  expectedDuration?: number
  confirmedScript: string
  confirmed: boolean
  outlineConfirmed: boolean
  outlineDurationPolicy?: '30-except-tail-v1'
  hasScript?: boolean
  hasStoryboard?: boolean
  assetExtractionReady?: boolean
  cardCount?: number
  characterAppearanceNotes?: string
  stage: Stage | 'outline'
  cards: PreviewCard[]
  assetPlan?: Omit<ScriptVideoAssetPlan, 'cards'>
  allowedAssetIds?: string[]
  storyboardMode?: ScriptVideoStoryboardMode
  production?: PreviewProduction
  selectedCardId: string
  tasks: Task[]
  outlineSummaries: Record<string, string>
  busy: boolean
  modelConfigId?: number
  modelName?: string
  modelProvider?: string
  modelKey: string
  modelLabel: string
  modelMinDuration?: number
  modelMaxDuration: number
  modelWholeSeconds?: boolean
  modelMaxReferences?: number | null
  modelMaxTotalReferences?: number | null
  modelMaxAudioReferences?: number | null
  modelMaxAudioDuration?: number
  aspectRatio: string
  aspectRatioOverride?: string
  resolution: string
  videoDurations?: Record<string, number>
  videoResolutions?: Record<string, string>
}
type PreviewProject = {
  id: string
  revision: number
  settings?: {
    defaultVideoResolution?: string
    defaultVideoAspectRatio?: string
    jimengDraftOnly?: boolean
    videoPromptMode?: ScriptVideoPromptMode
    stylePreset?: ScriptVideoStylePreset
    customStylePresets?: Record<string, ScriptVideoStylePreset>
    textSelection?: string
    storyboardMode?: ScriptVideoStoryboardMode
    assetExtractionMode?: ScriptVideoAssetExtractionMode
    combatEnabled?: boolean
    combatMode?: ScriptVideoCombatMode
    systemPrompt?: string
  }
  title: string
  assets: PreviewAsset[]
  assetPackage?: ReturnType<typeof buildScriptVideoAssetPackage>
  episodes: PreviewEpisode[]
  episodeId: string
}
let nextPreviewId = 0
function previewId(kind: string) {
  return `${kind}-${Date.now()}-${++nextPreviewId}-${Math.random().toString(36).slice(2, 10)}`
}
function makeEpisode(title: string, number: number): PreviewEpisode {
  return {
    id: previewId('episode'),
    number,
    title,
    script: '',
    confirmedScript: '',
    confirmed: false,
    outlineConfirmed: false,
    stage: 'materials',
    cards: [],
    selectedCardId: '',
    tasks: [],
    outlineSummaries: {},
    busy: false,
    modelKey: '',
    modelLabel: '',
    modelMaxDuration: 0,
    aspectRatio: '16:9',
    resolution: '480P',
  }
}
const loadingProjects = ref(true)
const loadError = ref('')
const aiErrors = ref<Record<string, string>>({})
type TextAction = Exclude<NonNullable<ScriptVideoClientJob['action']>, 'video'>
type TextRun = {
  projectId: string
  episodeId: string
  action: TextAction
  cardId?: string
  jobId?: string
  cancelRequested: boolean
  controller: AbortController
}
const textRuns = ref<Record<string, TextRun>>({})
const restoredRevisions = ref<Record<string, ScriptVideoRevisionCandidate>>({})
type AIProgress = {
  status: ScriptVideoClientJob['status']
  progress: ScriptVideoJobProgress
  jobId: string
  code?: string
  resumable?: boolean
  staleResult?: boolean
  staleCardCount?: number
  storyboardMode?: ScriptVideoStoryboardMode
}
const aiProgress = ref<Record<string, AIProgress>>({})
const placeholderEpisode = makeEpisode('未命名分集', 1)
const placeholderProject: PreviewProject = {
  id: 'loading',
  revision: 0,
  title: '',
  assets: [],
  episodes: [placeholderEpisode],
  episodeId: placeholderEpisode.id,
}
const projects = ref<PreviewProject[]>([])
const selectedProjectId = ref('')
const selectedEpisodeId = ref('')
const selectingEpisode = ref(false)
const workspace = ref<HTMLElement | null>(null)
const workbench = ref<HTMLElement | null>(null)
const inspectorId = useId()
const INSPECTOR_MIN_WIDTH = 256
const INSPECTOR_WIDTH_KEY = 'script-video-inspector-width'
const inspectorWidth = ref<number>()
const workbenchWidth = ref(0)
const resizingWorkbench = ref(false)
let workbenchDrag: { pointerId: number; x: number; width: number } | undefined
const inspectorMaxWidth = computed(() => Math.max(INSPECTOR_MIN_WIDTH, Math.min(640, workbenchWidth.value - 428)))
function limitInspectorWidth(width: number) {
  return Math.round(Math.min(inspectorMaxWidth.value, Math.max(INSPECTOR_MIN_WIDTH, width)))
}
const usedInspectorWidth = computed(() =>
  limitInspectorWidth(inspectorWidth.value ?? Math.min(352, Math.max(272, workbenchWidth.value * .24))),
)
onMounted(() => {
  try {
    const stored = Number(localStorage.getItem(INSPECTOR_WIDTH_KEY))
    if (Number.isFinite(stored) && stored > 0) inspectorWidth.value = stored
  } catch { /* The divider remains available without storage. */ }
})
watch(workbench, (panel, _, onCleanup) => {
  if (!panel) return
  const measure = () => { workbenchWidth.value = panel.clientWidth }
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(panel)
  onCleanup(() => {
    observer.disconnect()
    finishWorkbenchResize()
  })
}, { flush: 'post' })
function saveInspectorWidth() {
  if (inspectorWidth.value === undefined) return
  try { localStorage.setItem(INSPECTOR_WIDTH_KEY, String(inspectorWidth.value)) } catch { /* The current width is still applied. */ }
}
function startWorkbenchResize(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary || workbenchDrag) return
  const divider = event.currentTarget as HTMLElement
  event.preventDefault()
  divider.focus({ preventScroll: true })
  workbenchDrag = { pointerId: event.pointerId, x: event.clientX, width: usedInspectorWidth.value }
  resizingWorkbench.value = true
  window.addEventListener('pointermove', moveWorkbenchResize, true)
  window.addEventListener('pointerup', endWorkbenchResize, true)
  window.addEventListener('pointercancel', endWorkbenchResize, true)
  window.addEventListener('blur', finishWorkbenchResize)
  try { divider.setPointerCapture(event.pointerId) } catch { /* The window still tracks the drag. */ }
}
function moveWorkbenchResize(event: PointerEvent) {
  if (workbenchDrag?.pointerId !== event.pointerId) return
  inspectorWidth.value = limitInspectorWidth(workbenchDrag.width + workbenchDrag.x - event.clientX)
}
function endWorkbenchResize(event: PointerEvent) {
  if (workbenchDrag?.pointerId !== event.pointerId) return
  finishWorkbenchResize()
}
function finishWorkbenchResize() {
  if (!workbenchDrag) return
  workbenchDrag = undefined
  resizingWorkbench.value = false
  window.removeEventListener('pointermove', moveWorkbenchResize, true)
  window.removeEventListener('pointerup', endWorkbenchResize, true)
  window.removeEventListener('pointercancel', endWorkbenchResize, true)
  window.removeEventListener('blur', finishWorkbenchResize)
  saveInspectorWidth()
}
function resizeWorkbenchWithKey(event: KeyboardEvent) {
  const widths: Record<string, number> = {
    ArrowLeft: usedInspectorWidth.value + 24,
    ArrowRight: usedInspectorWidth.value - 24,
    Home: INSPECTOR_MIN_WIDTH,
    End: inspectorMaxWidth.value,
  }
  if (!Object.hasOwn(widths, event.key)) return
  event.preventDefault()
  inspectorWidth.value = limitInspectorWidth(widths[event.key])
  saveInspectorWidth()
}
const referencePanelTarget = ref<HTMLElement | null>(null)
const segmentChecksTarget = ref<HTMLElement | null>(null)
const referenceScroller = ref<HTMLElement | null>(null)
const workspaceActionsOpen = ref(false)
const workspaceActionsTrigger = ref<HTMLButtonElement | null>(null)
const editorTab = ref<ScriptVideoEditorTab>('prompt')
const editingVideoPrompt = ref(false)
const restoredStage = ref<Stage>()
let restoringView = true
let lastViewPosition: ScriptVideoViewPosition | undefined
const episodeAccessNotice = ref('')
const deletingProjectId = ref('')
const deletingEpisodeId = ref('')
const reorderingEpisode = ref(false)
const episodeDeleteDialog = ref<HTMLDialogElement>()
const episodeDeleteTitleId = useId()
const episodeDeleteMessageId = useId()
const episodeDeleteError = ref('')
const pendingEpisodeDeletion = ref<{ projectId: string; id: string; label: string }>()
const noProjects = computed(() => !loadingProjects.value && !loadError.value && !projects.value.length)
const currentProject = computed(
  () =>
    projects.value.find((project) => project.id === selectedProjectId.value) ||
    projects.value[0] || placeholderProject,
)
const currentEpisode = computed(
  () =>
    currentProject.value.episodes.find(
      (episode) => episode.id === selectedEpisodeId.value,
    ) || placeholderEpisode,
)
const hasStoryboard = computed(() => hasScriptVideoStoryboard(currentEpisode.value))
const episodeOptions = computed(() =>
  projects.value.length ? currentProject.value.episodes.map((episode) => ({
    id: episode.id,
    number: episode.number,
    title: episode.title,
    confirmed: episode.confirmed,
    progress: episode._loaded === false ? episode.progress : scriptVideoEpisodeProgress(episode),
  })) : [],
)
const episodeProgressOptions = [
  { value: 'auto', label: '自动判断' },
  ...SCRIPT_VIDEO_EPISODE_PROGRESS_OPTIONS.map(progress => ({ value: progress, label: progress })),
]
const projectResolutionOptions = [
  { value: '', label: '模型默认' },
  ...SCRIPT_VIDEO_DEFAULT_RESOLUTIONS.map(value => ({ value, label: value })),
]
const projectResolution = computed({
  get: () => normalizeScriptVideoResolution(currentProject.value.settings?.defaultVideoResolution) ?? '',
  set: (value: string) => {
    if (!canEditSharedProject.value) return
    const defaultVideoResolution = normalizeScriptVideoResolution(value)
    if (value && !defaultVideoResolution) return
    const project = currentProject.value
    if (project.settings?.defaultVideoResolution !== defaultVideoResolution) {
      project.settings = { ...project.settings, defaultVideoResolution }
    }
  },
})
const episodeProgressSelection = computed({
  get: () => currentEpisode.value.progressOverride ?? 'auto',
  set: (value: string | number) => {
    if (!episodeOpen.value) return
    if (value === 'auto') currentEpisode.value.progressOverride = null
    else if (isScriptVideoEpisodeProgress(value)) currentEpisode.value.progressOverride = value
  },
})
const projectAspectRatioOptions = [
  { value: '', label: '模型默认' },
  ...SCRIPT_VIDEO_DEFAULT_ASPECT_RATIOS.map(value => ({ value, label: value })),
]
const projectAspectRatio = computed({
  get: () => normalizeScriptVideoAspectRatio(currentProject.value.settings?.defaultVideoAspectRatio) ?? '',
  set: (value: string) => {
    if (!canEditSharedProject.value) return
    const defaultVideoAspectRatio = normalizeScriptVideoAspectRatio(value)
    if (value && !defaultVideoAspectRatio) return
    const project = currentProject.value
    if (project.settings?.defaultVideoAspectRatio !== defaultVideoAspectRatio) {
      project.settings = { ...project.settings, defaultVideoAspectRatio }
    }
  },
})
const projectJimengDraftOnly = computed<boolean>({
  get: () => currentProject.value.settings?.jimengDraftOnly === true,
  set: (value: boolean) => {
    if (!canEditSharedProject.value) return
    const next = Boolean(value)
    const project = currentProject.value
    if ((project.settings?.jimengDraftOnly === true) !== next) {
      project.settings = { ...project.settings, jimengDraftOnly: next }
    }
  },
})
const isJimengDraftOnlyActive = computed(() =>
  projectJimengDraftOnly.value && currentEpisode.value.modelProvider === 'jimeng',
)
const textOptions = ref<TextModelChoice[]>([])
let textOptionsVersion = 0
let textOptionsLoadPromise: Promise<void> | undefined
async function loadTextModelOptions() {
  const version = ++textOptionsVersion
  const pending = (async () => {
    try {
      const configs = await (aiConfigAPI.list('text').catch(() => []) as Promise<Array<{
        id: number
        name: string
        provider: string
        is_active?: boolean
        model: string | string[]
        global_default_model?: string | null
      }>>)
      if (!alive || version !== textOptionsVersion) return
      const options: TextModelChoice[] = []
      let defaultKey = ''
      for (const config of Array.isArray(configs) ? configs : []) {
        if (config.is_active === false) continue
        const models = Array.isArray(config.model) ? config.model : config.model ? [config.model] : []
        for (const model of models) {
          const name = String(model || '').trim()
          if (!name) continue
          const key = `${config.id}:${name}`
          options.push({ key, model: name, provider: config.provider || '', configId: config.id, configName: config.name || '' })
          if (!defaultKey && config.global_default_model && config.global_default_model === name) defaultKey = key
        }
      }
      if (defaultKey) {
        const index = options.findIndex(option => option.key === defaultKey)
        if (index > 0) options.unshift(...options.splice(index, 1))
      }
      textOptions.value = options
    } catch { /* Keep previous options if config endpoint is temporarily unreachable. */ }
  })()
  textOptionsLoadPromise = pending
  await pending
}
async function ensureTextModelOptionsLoaded() {
  if (textOptions.value.length) return
  if (textOptionsLoadPromise) await textOptionsLoadPromise
  else await loadTextModelOptions()
}
function textRequestOptions(project: Pick<PreviewProject, 'settings'> = currentProject.value) {
  const { configId, model } = resolveTextModelSelection(textOptions.value, project.settings?.textSelection || '')
  return {
    ...(configId ? { configId } : {}),
    ...(model ? { model } : {}),
  }
}
const projectTextSelection = computed({
  get: () => currentProject.value.settings?.textSelection || '',
  set: (value: string) => {
    if (!canEditSharedProject.value) return
    const project = currentProject.value
    if ((project.settings?.textSelection || '') !== value) {
      const next = { ...project.settings }
      if (value) next.textSelection = value
      else delete next.textSelection
      project.settings = next
    }
  },
})
const projectStoryboardMode = computed<ScriptVideoStoryboardMode>({
  get: () => {
    const mode = currentProject.value.settings?.storyboardMode || currentEpisode.value.storyboardMode || DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE
    const templateId = customStoryboardTemplateId(mode)
    if (templateId && storyboardTemplatesLoaded.value && !storyboardTemplates.value.some(item => item.id === templateId)) {
      return DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE
    }
    return mode
  },
  set: (value: ScriptVideoStoryboardMode) => {
    if (!canEditSharedProject.value) return
    const project = currentProject.value
    if (project.settings?.storyboardMode !== value) {
      project.settings = { ...project.settings, storyboardMode: value }
    }
  },
})
const projectCombatEnabled = computed({
  get: () => currentProject.value.settings?.combatEnabled !== false,
  set: (value: boolean) => {
    if (!canEditSharedProject.value) return
    const project = currentProject.value
    const current = project.settings?.combatEnabled !== false
    if (current !== value) {
      project.settings = { ...project.settings, combatEnabled: value }
    }
  },
})
const projectCombatMode = computed<ScriptVideoCombatMode>({
  get: () => {
    const mode = currentProject.value.settings?.combatMode || DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
    const templateId = customCombatTemplateId(mode)
    if (templateId && combatTemplatesLoaded.value && !combatTemplates.value.some(item => item.id === templateId)) {
      return DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
    }
    return mode
  },
  set: (value: ScriptVideoCombatMode) => {
    if (!canEditSharedProject.value) return
    const project = currentProject.value
    if (project.settings?.combatMode !== value) {
      project.settings = { ...project.settings, combatMode: value }
    }
  },
})
const projectAssetExtractionMode = computed<ScriptVideoAssetExtractionMode>({
  get: () => {
    const mode = currentProject.value.settings?.assetExtractionMode || DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
    const templateId = customAssetExtractionTemplateId(mode)
    if (templateId && assetExtractionTemplatesLoaded.value && !assetExtractionTemplates.value.some(item => item.id === templateId)) {
      return DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
    }
    return mode
  },
  set: (value: ScriptVideoAssetExtractionMode) => {
    if (!canEditSharedProject.value) return
    const project = currentProject.value
    if (project.settings?.assetExtractionMode !== value) {
      project.settings = { ...project.settings, assetExtractionMode: value }
    }
  },
})
const projectSystemPrompt = computed({
  get: () => currentProject.value.settings?.systemPrompt || '',
  set: (value: string) => {
    if (!canEditSharedProject.value) return
    const project = currentProject.value
    if ((project.settings?.systemPrompt || '') !== value) {
      project.settings = { ...project.settings, systemPrompt: value || undefined }
    }
  },
})
const episodeCharacterAppearanceNotes = computed({
  get: () => currentEpisode.value.characterAppearanceNotes || '',
  set: (value: string) => {
    if (!episodeOpen.value) return
    currentEpisode.value.characterAppearanceNotes = value || undefined
  },
})
const assetExtractionJobs = reactive(new Map<string, EpisodeExtractionJob[]>())
const assetExtractionCanceling = ref(false)
const projectExtractionJobs = computed(() => assetExtractionJobs.get(currentProject.value.id) ?? [])
const runningExtractionJobs = computed(() => projectExtractionJobs.value.filter(job => job.status === 'running'))
const failedResumableExtractionJobs = computed(() =>
  projectExtractionJobs.value.filter(job => job.status === 'failed' && !!job.resumable),
)
function jobTargetsEpisode(job: EpisodeExtractionJob, episodeId: string) {
  if (!job.episodeIds?.length) return true
  return job.episodeIds.includes(episodeId)
}
const currentEpisodeExtractionJob = computed(() => {
  const episodeId = currentEpisode.value.id
  const matching = projectExtractionJobs.value.filter(job => jobTargetsEpisode(job, episodeId))
  return matching.find(job => job.status === 'running')
    ?? matching.find(job => job.status === 'failed' && job.resumable)
    ?? null
})
const currentExtractionJob = computed(() =>
  currentEpisodeExtractionJob.value ?? runningExtractionJobs.value[0] ?? failedResumableExtractionJobs.value[0] ?? null,
)
const runningExtractionSummary = computed(() => {
  const running = runningExtractionJobs.value
  if (!running.length) return ''
  const epNumbers = [...new Set(running.flatMap(job => {
    if (job.stage?.episodeNumber) return [job.stage.episodeNumber]
    if (job.episodeIds?.length === 1) {
      const ep = currentProject.value.episodes.find(item => item.id === job.episodeIds![0])
      return ep ? [ep.number] : []
    }
    return []
  }))].sort((a, b) => a - b)
  if (running.length === 1) {
    const job = running[0]
    const scope = epNumbers[0] ? `第 ${epNumbers[0]} 集` : job.stage?.title || '剧本'
    const progress = job.total > 0 ? `（${job.completed}/${job.total} 段）` : ''
    return `正在提取${scope}资产${progress}…`
  }
  const list = epNumbers.length ? `（第 ${epNumbers.slice(0, 6).join('、')}${epNumbers.length > 6 ? '…' : ''} 集）` : ''
  return `正在并发提取 ${running.length} 集资产${list}…`
})
function episodeHasScript(episode: PreviewEpisode) {
  if (episode._loaded !== false) return Boolean(episode.script?.trim() || episode.confirmedScript?.trim())
  if (typeof episode.hasScript === 'boolean') return episode.hasScript
  return Boolean(episode.confirmed || (episode.cardCount ?? 0) > 0 || episode.progress)
}
function episodeHasStoryboard(episode: PreviewEpisode) {
  if (episode._loaded !== false) return hasScriptVideoStoryboard(episode)
  if (typeof episode.hasStoryboard === 'boolean') return episode.hasStoryboard
  return Boolean(episode.progress === '制作中-视频制作' || episode.progress === '已完成' || ((episode.cardCount ?? 0) > 0 && episode.stage === 'production'))
}
const pendingExtractionEpisodeCount = computed(() =>
  currentProject.value.episodes.filter(episode => !episode.assetExtractionReady && episodeHasScript(episode)).length,
)
const unstartedPendingExtractionCount = computed(() => {
  const running = runningExtractionJobs.value
  const projectWideRunning = running.some(job => !job.episodeIds?.length)
  if (projectWideRunning) return 0
  const runningEpIds = new Set(running.flatMap(job => job.episodeIds ?? []))
  return currentProject.value.episodes.filter(episode =>
    !episode.assetExtractionReady && !runningEpIds.has(episode.id) && episodeHasScript(episode),
  ).length
})
const storyboardBatchJobs = reactive(new Map<string, ScriptVideoClientJob[]>())
const batchStoryboardCanceling = ref(false)
const DEFAULT_BATCH_STORYBOARD_CONCURRENCY = 3
const projectStoryboardJobs = computed(() => storyboardBatchJobs.get(currentProject.value.id) ?? [])
const runningStoryboardJobs = computed(() =>
  projectStoryboardJobs.value.filter(job => job.status === 'queued' || job.status === 'running'),
)
const pendingStoryboardEpisodeCount = computed(() =>
  currentProject.value.episodes.filter(episode =>
    episode.assetExtractionReady && episodeHasScript(episode) && !episodeHasStoryboard(episode),
  ).length,
)
const unstartedPendingStoryboardCount = computed(() => {
  const runningExtraction = runningExtractionJobs.value
  if (runningExtraction.some(job => !job.episodeIds?.length)) return 0
  const extractingEpIds = new Set(runningExtraction.flatMap(job => job.episodeIds ?? []))
  const activeStoryboardEpIds = new Set(runningStoryboardJobs.value.map(job => job.episodeId))
  for (const run of Object.values(textRuns.value)) {
    if (run.projectId === currentProject.value.id) activeStoryboardEpIds.add(run.episodeId)
  }
  return currentProject.value.episodes.filter(episode =>
    episode.assetExtractionReady &&
    episodeHasScript(episode) &&
    !episodeHasStoryboard(episode) &&
    !extractingEpIds.has(episode.id) &&
    !activeStoryboardEpIds.has(episode.id),
  ).length
})
const projectTitle = computed(() => currentProject.value.title)
const stage = computed({
  get: (): Stage => restoredStage.value === 'production' ? 'production' : 'materials',
  set: (value: Stage) => { restoredStage.value = value },
})
watch(stage, next => {
  if (next === 'production') editorTab.value = 'prompt'
}, { flush: 'sync' })
function scriptComparisonText(value: string) {
  return value.replace(/\r\n?/g, '\n').trim()
}
function applyScriptText(episode: PreviewEpisode, value: string) {
  const draft = scriptComparisonText(value)
  if (draft !== scriptComparisonText(episode.script)) episode.assetExtractionReady = false
  episode.script = value
  episode.confirmed = !!draft && draft === scriptComparisonText(episode.confirmedScript)
}
const script = computed({
  get: () => currentEpisode.value.script,
  set: (value: string) => {
    if (value === currentEpisode.value.script) return
    applyScriptText(currentEpisode.value, value)
    recordTextEdit('script', value)
  },
})
const episodeTitle = computed({
  get: () => currentEpisode.value.title,
  set: (value: string) => {
    if (value === currentEpisode.value.title) return
    currentEpisode.value.title = value
    recordTextEdit('title', value)
  },
})
const confirmedScript = computed(() => currentEpisode.value.confirmedScript)
const scriptDraftEdited = computed(() => scriptComparisonText(script.value) !== scriptComparisonText(confirmedScript.value))
const currentAIError = computed(
  () => aiErrors.value[currentEpisode.value.id] || '',
)
const episodeKey = computed(() => `${currentProject.value.id}/${currentEpisode.value.id}`)
const videoPromptMode = computed<ScriptVideoPromptMode>({
  get: () => isVideoPromptMode(currentProject.value.settings?.videoPromptMode)
    ? currentProject.value.settings.videoPromptMode
    : DEFAULT_VIDEO_PROMPT_MODE,
  set: mode => {
    if (!canEditSharedProject.value || !isVideoPromptMode(mode)) return
    const project = currentProject.value
    if (project.settings?.videoPromptMode !== mode) {
      project.settings = { ...project.settings, videoPromptMode: mode }
    }
  },
})
const currentProgressText = computed(() => storyboardProgressText(aiProgress.value[episodeKey.value]))
const currentTextRun = computed(() => textRuns.value[episodeKey.value])
const currentTextStatus = computed(() => {
  const run = currentTextRun.value
  if (!run) return ''
  if (run.cancelRequested) return '正在取消生成…'
  return (run.action === 'storyboard' ? currentProgressText.value : '') || {
    outline: '正在生成分段大纲…',
    storyboard: '正在启动分镜生成…',
    review: '正在复核分镜…',
    revisions: '正在生成修改候选…',
  }[run.action]
})
const cards = computed({
  get: () => currentEpisode.value.cards,
  set: (value: PreviewCard[]) => {
    currentEpisode.value.cards = value
  },
})
const assets = computed({
  get: () => currentProject.value.assets,
  set: (value: PreviewAsset[]) => {
    currentProject.value.assets = value
  },
})
const projectAssetPackage = computed(() => buildScriptVideoAssetPackage(assets.value))
const projectAssetPackages = computed(() => scriptVideoVisibleAssetPackages(projectAssetPackage.value, assets.value))
const episodeAssets = computed(() => scriptVideoAssetsForEpisode(assets.value, currentEpisode.value))
const episodeAssetIds = computed(() => episodeAssets.value.map(asset => asset.id))
const episodeAssetKind = ref<AssetTabKind>('all')
const episodeAssetPackages = computed(() => scriptVideoVisibleAssetPackages(projectAssetPackage.value, episodeAssets.value))
const episodeAssetTabs = computed(() => assetTabsFor(episodeAssetPackages.value))
const visibleEpisodeAssetPackages = computed(() => {
  const kind = episodeAssetKind.value
  return kind === 'all' ? episodeAssetPackages.value : episodeAssetPackages.value.filter(subject => subject.kind === kind)
})
const expandedEpisodeAssetPackages = ref(new Set<string>())
function toggleEpisodeAssetPackage(id: string) {
  if (!expandedEpisodeAssetPackages.value.delete(id)) expandedEpisodeAssetPackages.value.add(id)
}
watch(episodeKey, () => {
  episodeAssetKind.value = 'all'
  expandedEpisodeAssetPackages.value.clear()
})
const selectedCardId = computed({
  get: () => currentEpisode.value.selectedCardId,
  set: (value: string) => {
    currentEpisode.value.selectedCardId = value
  },
})
const tasks = computed({
  get: () => currentEpisode.value.tasks,
  set: (value: Task[]) => {
    currentEpisode.value.tasks = value
  },
})
const busy = computed({
  get: () => deletingProjectId.value === currentProject.value.id ||
    currentEpisode.value.busy || (!!currentTextRun.value && currentTextRun.value.action !== 'revisions'),
  set: (value: boolean) => {
    currentEpisode.value.busy = value
  },
})
const exporting = ref(false), exportingAssets = ref(false), assetImporting = ref(false)
type AssetImportProgressState = {
  phase: 'scanning' | 'reading' | 'uploading' | 'saving'
  label: string
  currentName: string
  done: number
  total: number
  percent: number | null
  created: number
  filled: number
  duplicated: number
  failed: number
}
const assetImportProgress = ref<AssetImportProgressState | null>(null)
const cancelingAssetImages = ref(false)
const voiceCanceling = reactive(new Set<string>())
type ImportReport = {
  title: string
  summary: string
  details: string[]
  errors: string[]
}
const assetReports = ref<Record<string, ImportReport>>({})
const assetImportReport = computed(
  () => assetReports.value[currentProject.value.id],
)
const assetImageModelKey = ref('')
const assetImageModels = shallowRef<(ProjectModelOption & { key: string })[]>([])
const assetImageModelsLoading = ref(false)
const assetImageModelsError = ref('')
const assetReferenceImageModels = shallowRef<(ProjectModelOption & { key: string })[]>([])
const assetReferenceImageModelsLoading = ref(false)
const assetReferenceImageModelsError = ref('')
const assetReferenceSubmitting = ref(false)
const assetPrimaryReferenceSubmitting = ref(false)
const editingAssetImagePromptId = ref('')
const assetImagePreview = ref<InstanceType<typeof AssetImagePreview>>()
const assetReferenceDialog = ref<InstanceType<typeof ScriptVideoAssetReferenceDialog>>()
const assetPrimaryReferenceDialog = ref<InstanceType<typeof ScriptVideoAssetPrimaryReferenceDialog>>()
const assetImageReplaceDialog = ref<InstanceType<typeof ScriptVideoAssetImageReplaceDialog>>()
const audioPicker = ref<InstanceType<typeof ScriptVideoAudioPicker>>()
const selectedAssetImages = ref(new Set<string>())
const assetImageSubmissions = reactive(new Set<string>())
const midjourneyPromptRequests = reactive(new Set<string>())
const assetImageProgress = useScriptVideoAssetImageProgress(currentProject, assetImageSubmissions)
const primaryAssetImageIds = computed(() => scriptVideoPrimaryAssetIds(projectAssetPackages.value))
const batchImageDialog = ref<HTMLDialogElement>()
const imagePressureLabels = {
  cpu: '服务器 CPU 繁忙，已降并发',
  memory: '服务器内存紧张，已降并发',
  latency: '服务器响应较慢，已降并发',
  recovering: '负载下降，逐步恢复并发',
}
type ImageQueueStatus = { active: number; queued: number; savingIds?: string[]; limit: number; cooling: boolean; pressure?: keyof typeof imagePressureLabels }
const imageQueueStatus = ref<ImageQueueStatus>()
const batchImageMode = ref<'missing' | 'all'>('missing')
const batchPrimaryOnly = ref(true)
const batchImageCandidates = computed(() => assets.value.filter(asset =>
  (assetManageKind.value === 'all' || (asset.isCrowd ? 'crowd' : asset.kind) === assetManageKind.value) &&
  asset.imageStatus !== 'delivery_pending' && canGenerateAssetImage(asset) &&
  (!selectedAssetImages.value.size || selectedAssetImages.value.has(asset.id))))
const batchImageScope = computed(() => batchPrimaryOnly.value && !selectedAssetImages.value.size
  ? batchImageCandidates.value.filter(asset => primaryAssetImageIds.value.has(asset.id))
  : batchImageCandidates.value)
const missingBatchImages = computed(() => batchImageScope.value.filter(asset => !asset.image?.trim()))
const existingBatchImageCount = computed(() => batchImageScope.value.length - missingBatchImages.value.length)
const crowdBatch = computed(() => assetManageKind.value === 'crowd')
const batchCategoryLabel = computed(() => assetManageKind.value === 'all' ? '全项目资产' : '全部' + kindLabel(assetManageKind.value))
const batchImageOptions = computed(() => [
  { value: 'missing', label: crowdBatch.value ? '补生成缺图' : '批量未生成', count: missingBatchImages.value.length },
  { value: 'all', label: crowdBatch.value ? (selectedAssetImages.value.size ? '重画所选群众' : '全部重画') : '批量所有', count: batchImageScope.value.length },
])
const batchAssetImageTargets = computed(() => batchImageMode.value === 'missing' ? missingBatchImages.value : batchImageScope.value)
function openBatchImageDialog() {
  batchPrimaryOnly.value = true
  batchImageMode.value = 'missing'
  batchImageDialog.value?.showModal()
}
function confirmBatchImages() {
  if (!batchImageDialog.value?.open || !batchAssetImageTargets.value.length) return
  batchImageDialog.value.close()
  void generateAssetImages(batchAssetImageTargets.value, undefined, batchImageMode.value === 'missing')
}
const assetManageSearch = ref('')
const assetManageKind = ref('all')
type ManagedAssetPackage = (typeof projectAssetPackages.value)[number]
function managedAssetPrimary(subject: ManagedAssetPackage) {
  return scriptVideoPrimaryPackageVersion(subject)
}
const managedAssetPackages = computed(() => {
  const query = assetManageSearch.value.trim().toLowerCase()
  return projectAssetPackages.value.flatMap(subject => {
    if (assetManageKind.value !== 'all' && subject.kind !== assetManageKind.value) return []
    const primary = managedAssetPrimary(subject)
    const versions = !query || subject.name.toLowerCase().includes(query) ? subject.versions
      : subject.versions.filter(({ asset, label }) =>
        `${asset.name}\n${(asset.aliases ?? []).join('\n')}\n${asset.sourcePath || ''}\n${asset.versionLabel ?? label}`.toLowerCase().includes(query),
      )
    const children = versions.filter(version => version.assetId !== primary.assetId)
    return versions.length ? [{ ...subject, versions, primary, children }] : []
  })
})
const managedAssets = computed(() => managedAssetPackages.value.flatMap(({ primary, children }) =>
  [primary.asset, ...children.map(version => version.asset)],
))
const managedAssetEditor = ref<HTMLDialogElement>()
const managedAssetMenuHost = ref<HTMLDivElement>()
const managedAssetAddButton = ref<HTMLButtonElement>()
const managedAssetCopyButton = ref<HTMLButtonElement>()
const managedAssetChildName = ref<HTMLInputElement>()
const managedAssetChildDraft = ref<{ projectId: string; parentId: string; name: string; versionLabel: string }>()
const managedAssetCopyDraft = ref<{
  projectId: string
  sourceId: string
  isSourcePrimary: boolean
  subjectName: string
  defaultName: string
  defaultVersionLabel: string
}>()
const managedAssetMergeDraft = ref<{
  projectId: string
  sourceId: string
  targetAssetId: string
  mode: 'attach-variant' | 'consolidate'
  versionLabel: string
}>()
const assetMerging = ref(false)
const downloadingAssetImageId = ref('')
const addingAliasForAssetId = ref('')
const aliasInputDraft = ref('')
const managedAssetVariantPresets: Record<string, readonly string[]> = {
  character: ['男扮女装', '女扮男装', '战损受伤', '礼服盛装', '常服便装', '童年回忆'],
  scene: ['夜景', '雪景', '雪夜', '雨夜', '暴雨日', '火海', '废墟', '黄昏'],
  prop: ['破损状态', '激发状态'],
  creature: ['战斗形态', '幼体形态'],
}
const managedAssetChildPresets = computed(() => {
  const kind = editingManagedAsset.value?.asset.kind
  return kind ? (managedAssetVariantPresets[kind] ?? []) : []
})
const mergeCandidateAssets = computed(() => {
  const editing = editingManagedAsset.value
  return orderManagedAssetMergeCandidates(assets.value, editing?.asset, {
    parentAssetId: editing?.parentAsset?.id,
    subjectAssetIds: editing?.subjectAssetIds,
    primaryAssetIds: primaryAssetImageIds.value,
  })
})
const mergeCandidateOptions = computed(() => {
  const parentAssetId = editingManagedAsset.value?.parentAsset?.id
  return mergeCandidateAssets.value.map(candidate => formatManagedAssetMergeOption(candidate, { parentAssetId }))
})
let managedAssetReturnFocus: HTMLElement | undefined
const editingManagedAsset = computed(() => {
  if (!editingAssetId.value) return
  const subject = projectAssetPackages.value.find(group => group.versions.some(version => version.assetId === editingAssetId.value))
  const version = subject?.versions.find(item => item.assetId === editingAssetId.value)
  if (subject && version) {
    const primaryVersion = managedAssetPrimary(subject)
    const primary = primaryVersion.assetId === version.assetId
    return {
      ...version,
      primary,
      parentAsset: primary ? undefined : primaryVersion.asset,
      subjectAssetIds: subject.versions.map(item => item.assetId),
    }
  }
  const asset = assets.value.find(item => item.id === editingAssetId.value)
  if (asset) return { assetId: asset.id, label: asset.versionLabel || '默认', asset, primary: false, parentAsset: undefined, subjectAssetIds: [asset.id] }
})
const validation = ref<PreviewValidation>()
const validationScope = ref('')
const newProjectTitle = ref('')
const stylePresets = shallowRef<readonly ScriptVideoStylePreset[]>(SCRIPT_VIDEO_STYLE_PRESETS)
const newProjectStyle = ref<ScriptVideoStylePreset>(getScriptVideoStylePreset(SCRIPT_VIDEO_DEFAULT_STYLE_ID)!)
const projectStyleDraft = ref<ScriptVideoStylePreset>(getScriptVideoStylePreset(SCRIPT_VIDEO_DEFAULT_STYLE_ID)!)
const projectCustomStylesDraft = ref<Record<string, ScriptVideoStylePreset>>({})
let projectCustomStylesBaseline: Record<string, ScriptVideoStylePreset> = {}
let projectStyleBaseline: ScriptVideoStylePreset | undefined
let stylePresetRequest: Promise<void> | undefined
function sameStylePreset(first?: ScriptVideoStylePreset, second?: ScriptVideoStylePreset) {
  return !!first && !!second && first.id === second.id && first.name === second.name && first.prefix === second.prefix
}
function refreshStyleDraft(
  draft: { value: ScriptVideoStylePreset }, previous: readonly ScriptVideoStylePreset[],
  next: readonly ScriptVideoStylePreset[], baseline?: ScriptVideoStylePreset,
) {
  const saved = previous.find(preset => preset.id === draft.value.id)
  if (!sameStylePreset(draft.value, saved) && !sameStylePreset(draft.value, baseline)) return
  const latest = next.find(preset => preset.id === draft.value.id && preset.name === draft.value.name)
  if (latest && !sameStylePreset(draft.value, latest)) draft.value = { ...latest }
}
let stylePresetsLoadedAt = 0
function loadStylePresets(options?: { minIntervalMs?: number }): Promise<void> {
  if (stylePresetRequest) return stylePresetRequest
  if (options?.minIntervalMs && stylePresetsLoadedAt > 0 && Date.now() - stylePresetsLoadedAt < options.minIntervalMs) {
    return Promise.resolve()
  }
  stylePresetRequest = (async () => {
    const response = await scriptVideoRequest<ScriptVideoStylePreset[]>('/style-presets', 'GET', undefined,
      AbortSignal.any([requestController.signal, AbortSignal.timeout(8000)]))
    if (!alive || !Array.isArray(response)) return
    stylePresetsLoadedAt = Date.now()
    const previous = stylePresets.value
    const valid = response.filter(isScriptVideoStylePreset)
    if (valid.length === 0) return
    const next = valid.map(preset => previous.find(saved => sameStylePreset(saved, preset)) || { ...preset })
    refreshStyleDraft(newProjectStyle, previous, next)
    refreshStyleDraft(projectStyleDraft, previous, next, projectStyleBaseline)
    if (next.length !== previous.length || next.some((preset, index) => preset !== previous[index])) {
      stylePresets.value = next
    }
  })().catch(() => {
    // Keep the current presets and local drafts available while offline.
  }).finally(() => { stylePresetRequest = undefined })
  return stylePresetRequest
}
const storyboardTemplates = ref<ScriptVideoStoryboardTemplate[]>([])
const storyboardTemplatesLoaded = ref(false)
let storyboardTemplatesRequest: Promise<void> | undefined
function loadStoryboardTemplates(): Promise<void> {
  if (storyboardTemplatesRequest) return storyboardTemplatesRequest
  storyboardTemplatesRequest = (async () => {
    const response = await scriptVideoRequest<{ templates: ScriptVideoStoryboardTemplate[] }>(
      '/storyboard-templates',
      'GET',
      undefined,
      AbortSignal.any([requestController.signal, AbortSignal.timeout(8000)]),
    )
    if (!alive || !Array.isArray(response?.templates)) return
    storyboardTemplates.value = response.templates
    storyboardTemplatesLoaded.value = true
  })().catch(() => {
    // Keep existing templates available if offline.
  }).finally(() => { storyboardTemplatesRequest = undefined })
  return storyboardTemplatesRequest
}
function storyboardModeLabel(mode?: ScriptVideoStoryboardMode): string {
  if (!mode || mode === 'cultivation') return '修仙分镜'
  if (mode === 'original') return '原有分镜'
  const templateId = customStoryboardTemplateId(mode)
  const found = templateId ? storyboardTemplates.value.find(item => item.id === templateId) : undefined
  return found ? `自定义 · ${found.name}` : '自定义模板'
}
const projectSettingsTab = ref<ProjectSettingsTab>('general')
async function openProjectSettingsDialog(tab: ProjectSettingsTab = 'general') {
  projectSettingsTab.value = tab
  void loadAssetExtractionTemplates()
  void loadStoryboardTemplates()
  void loadCombatTemplates()
  dialog.value = 'project-settings'
}
async function openStoryboardTemplatesDialog() {
  await openProjectSettingsDialog('storyboard')
}
async function createStoryboardTemplate(input: { name: string; description: string; content: string }) {
  const response = await scriptVideoRequest<{ template: ScriptVideoStoryboardTemplate }>('/storyboard-templates', 'POST', input)
  storyboardTemplates.value = [...storyboardTemplates.value, response.template]
  storyboardTemplatesLoaded.value = true
  toast.success(`已保存分镜模板「${response.template.name}」`)
  return response.template
}
async function updateStoryboardTemplate(id: string, input: { name: string; description: string; content: string }) {
  const response = await scriptVideoRequest<{ template: ScriptVideoStoryboardTemplate }>(`/storyboard-templates/${id}`, 'PUT', input)
  storyboardTemplates.value = storyboardTemplates.value.map(item => item.id === id ? response.template : item)
  toast.success(`已更新分镜模板「${response.template.name}」`)
  return response.template
}
async function deleteStoryboardTemplate(id: string) {
  await scriptVideoRequest<{ deleted: boolean }>(`/storyboard-templates/${id}`, 'DELETE')
  storyboardTemplates.value = storyboardTemplates.value.filter(item => item.id !== id)
  if (customStoryboardTemplateId(currentProject.value.settings?.storyboardMode) === id) {
    projectStoryboardMode.value = DEFAULT_SCRIPT_VIDEO_STORYBOARD_MODE
  }
  toast.success('已删除分镜模板')
}
const combatTemplates = ref<ScriptVideoCombatTemplate[]>([])
const combatTemplatesLoaded = ref(false)
let combatTemplatesRequest: Promise<void> | undefined
function loadCombatTemplates(): Promise<void> {
  if (combatTemplatesRequest) return combatTemplatesRequest
  combatTemplatesRequest = (async () => {
    const response = await scriptVideoRequest<{ templates: ScriptVideoCombatTemplate[] }>(
      '/combat-templates',
      'GET',
      undefined,
      AbortSignal.any([requestController.signal, AbortSignal.timeout(8000)]),
    )
    if (!alive || !Array.isArray(response?.templates)) return
    combatTemplates.value = response.templates
    combatTemplatesLoaded.value = true
  })().catch(() => {
    // Keep existing templates available if offline.
  }).finally(() => { combatTemplatesRequest = undefined })
  return combatTemplatesRequest
}
function combatModeLabel(mode?: ScriptVideoCombatMode): string {
  if (!mode || mode === 'builtin') return '内置打斗'
  const templateId = customCombatTemplateId(mode)
  const found = templateId ? combatTemplates.value.find(item => item.id === templateId) : undefined
  return found ? `自定义 · ${found.name}` : '自定义打斗'
}
function selectCombatModeFromModal(mode: ScriptVideoCombatMode) {
  projectCombatEnabled.value = true
  projectCombatMode.value = mode
}
async function openCombatTemplatesDialog() {
  await openProjectSettingsDialog('combat')
}
async function createCombatTemplate(input: { name: string; description: string; content: string }) {
  const response = await scriptVideoRequest<{ template: ScriptVideoCombatTemplate }>('/combat-templates', 'POST', input)
  combatTemplates.value = [...combatTemplates.value, response.template]
  combatTemplatesLoaded.value = true
  toast.success(`已保存打斗模板「${response.template.name}」`)
  return response.template
}
async function updateCombatTemplate(id: string, input: { name: string; description: string; content: string }) {
  const response = await scriptVideoRequest<{ template: ScriptVideoCombatTemplate }>(`/combat-templates/${id}`, 'PUT', input)
  combatTemplates.value = combatTemplates.value.map(item => item.id === id ? response.template : item)
  toast.success(`已更新打斗模板「${response.template.name}」`)
  return response.template
}
async function deleteCombatTemplate(id: string) {
  await scriptVideoRequest<{ deleted: boolean }>(`/combat-templates/${id}`, 'DELETE')
  combatTemplates.value = combatTemplates.value.filter(item => item.id !== id)
  if (customCombatTemplateId(currentProject.value.settings?.combatMode) === id) {
    projectCombatMode.value = DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
  }
  toast.success('已删除打斗模板')
}
const assetExtractionTemplates = ref<ScriptVideoAssetExtractionTemplate[]>([])
const assetExtractionTemplatesLoaded = ref(false)
let assetExtractionTemplatesRequest: Promise<void> | undefined
function loadAssetExtractionTemplates(): Promise<void> {
  if (assetExtractionTemplatesRequest) return assetExtractionTemplatesRequest
  assetExtractionTemplatesRequest = (async () => {
    const response = await scriptVideoRequest<{ templates: ScriptVideoAssetExtractionTemplate[] }>(
      '/asset-extraction-templates',
      'GET',
      undefined,
      AbortSignal.any([requestController.signal, AbortSignal.timeout(8000)]),
    )
    if (!alive || !Array.isArray(response?.templates)) return
    assetExtractionTemplates.value = response.templates
    assetExtractionTemplatesLoaded.value = true
  })().catch(() => {
    // Keep existing templates available if offline.
  }).finally(() => { assetExtractionTemplatesRequest = undefined })
  return assetExtractionTemplatesRequest
}
async function createAssetExtractionTemplate(input: { name: string; description: string; content: string }) {
  const response = await scriptVideoRequest<{ template: ScriptVideoAssetExtractionTemplate }>('/asset-extraction-templates', 'POST', input)
  assetExtractionTemplates.value = [...assetExtractionTemplates.value, response.template]
  assetExtractionTemplatesLoaded.value = true
  toast.success(`已保存资产提取模板「${response.template.name}」`)
  return response.template
}
async function updateAssetExtractionTemplate(id: string, input: { name: string; description: string; content: string }) {
  const response = await scriptVideoRequest<{ template: ScriptVideoAssetExtractionTemplate }>(`/asset-extraction-templates/${id}`, 'PUT', input)
  assetExtractionTemplates.value = assetExtractionTemplates.value.map(item => item.id === id ? response.template : item)
  toast.success(`已更新资产提取模板「${response.template.name}」`)
  return response.template
}
async function deleteAssetExtractionTemplate(id: string) {
  await scriptVideoRequest<{ deleted: boolean }>(`/asset-extraction-templates/${id}`, 'DELETE')
  assetExtractionTemplates.value = assetExtractionTemplates.value.filter(item => item.id !== id)
  if (customAssetExtractionTemplateId(currentProject.value.settings?.assetExtractionMode) === id) {
    projectAssetExtractionMode.value = DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
  }
  toast.success('已删除资产提取模板')
}
const creatingProject = ref(false)
const deletingStylePresetId = ref('')
const savedCustomStylePresets = shallowRef<readonly ScriptVideoStylePreset[]>([])
const newProjectCustomStylesDraft = ref<Record<string, ScriptVideoStylePreset>>({})
let savedCustomStyleRequest: Promise<void> | undefined
const newProjectStylePresets = computed<readonly ScriptVideoStylePreset[]>(() => [
  ...stylePresets.value,
  ...savedCustomStylePresets.value.filter(item => !Object.hasOwn(newProjectCustomStylesDraft.value, item.id)),
])
const projectStylePresets = computed<readonly ScriptVideoStylePreset[]>(() => [
  ...stylePresets.value,
  ...savedCustomStylePresets.value.filter(item => !Object.hasOwn(projectCustomStylesDraft.value, item.id)),
])
function loadSavedCustomStylePresets(): Promise<void> {
  if (savedCustomStyleRequest) return savedCustomStyleRequest
  savedCustomStyleRequest = (async () => {
    const response = await scriptVideoRequest<ScriptVideoStylePreset[]>('/custom-style-presets', 'GET', undefined,
      AbortSignal.any([requestController.signal, AbortSignal.timeout(8000)]))
    if (!alive || !Array.isArray(response)) return
    savedCustomStylePresets.value = response.filter(isScriptVideoStylePreset)
  })().catch(() => {
    // Keep already loaded custom presets available while offline.
  }).finally(() => { savedCustomStyleRequest = undefined })
  return savedCustomStyleRequest
}
async function deleteSavedCustomStylePreset(preset: ScriptVideoStylePreset) {
  if (!preset?.id?.startsWith('custom-') || deletingStylePresetId.value) return
  const id = preset.id
  const persisted = savedCustomStylePresets.value.some(item => item.id === id)
    || Object.hasOwn(projectCustomStylesBaseline, id)
  if (!persisted) return
  deletingStylePresetId.value = id
  const previousSaved = savedCustomStylePresets.value
  savedCustomStylePresets.value = savedCustomStylePresets.value.filter(item => item.id !== id)
  try {
    const response = await scriptVideoRequest<{
      deleted: boolean
      id: string
      removedFromProjects: number
      removedFromSettings: number
      updatedProjectIds: string[]
    }>(`/custom-style-presets/${encodeURIComponent(id)}`, 'DELETE')
    if (!alive) return
    if (Object.hasOwn(projectCustomStylesBaseline, id)) {
      const nextBaseline = { ...projectCustomStylesBaseline }
      delete nextBaseline[id]
      projectCustomStylesBaseline = nextBaseline
    }
    if (Object.hasOwn(projectCustomStylesDraft.value, id)) {
      const nextDraft = { ...projectCustomStylesDraft.value }
      delete nextDraft[id]
      projectCustomStylesDraft.value = nextDraft
    }
    if (Object.hasOwn(newProjectCustomStylesDraft.value, id)) {
      const nextNewDraft = { ...newProjectCustomStylesDraft.value }
      delete nextNewDraft[id]
      newProjectCustomStylesDraft.value = nextNewDraft
    }
    const fallback = stylePresets.value.find(item => item.id === SCRIPT_VIDEO_DEFAULT_STYLE_ID) ?? stylePresets.value[0]
    if (projectStyleDraft.value.id === id && fallback) projectStyleDraft.value = { ...fallback }
    if (newProjectStyle.value.id === id && fallback) newProjectStyle.value = { ...fallback }
    for (const projectId of response?.updatedProjectIds ?? []) {
      if (projects.value.some(project => project.id === projectId)) {
        void refreshProject(projectId, undefined, undefined, true).catch(() => {})
      }
    }
    toast.success(`已删除风格「${preset.name.trim() || '未命名风格'}」`)
  } catch (error: any) {
    savedCustomStylePresets.value = previousSaved
    void loadSavedCustomStylePresets()
    toast.error(error?.message || '删除风格失败，请重试')
  } finally {
    deletingStylePresetId.value = ''
  }
}
const savingStyle = ref(false)
const styleProjectId = ref('')
const voiceEdits = ref(new Map<string, {
  projectId: string; operation: 'upload' | 'save' | 'age'; completion: Promise<void>
}>())
function isVoiceAssetKind(kind?: string): kind is 'character' | 'creature' {
  return kind === 'character' || kind === 'creature'
}
const voiceProfileGroups = computed(() => {
  const groups = new Map<string, PreviewAsset[]>()
  for (const asset of currentProject.value.assets) {
    if (asset.isCrowd || !isVoiceAssetKind(asset.kind) || !asset.voiceProfile || asset.voiceProfile.ageConflict?.length) continue
    const assets = groups.get(asset.voiceProfile.id)
    if (assets) assets.push(asset)
    else groups.set(asset.voiceProfile.id, [asset])
  }
  return groups
})
type VoiceGenerationJob = { id: number; assetId: string; status: 'processing' | 'completed' | 'failed'; error?: string; videoUrl?: string; creditFailure?: 'rejected' | 'unknown' }
type VoiceGenerationOption = { key: string; label: string; configId: number; model: string; resolution: '480p' | '720p' }
const voiceGenerationOptions = ref<VoiceGenerationOption[]>([])
const voiceGenerationMessage = ref('')
const voiceOptionsLoading = ref(false)
const voiceJobs = ref(new Map<string, VoiceGenerationJob>())
const voiceStarts = ref(new Set<string>())
const voiceStartErrors = ref(new Map<string, { detail: string; previousJobId?: number }>())
const voiceDescriptionLoading = reactive(new Set<string>())
const voiceDescriptionErrors = reactive(new Map<string, string>())
function voiceFailureDetail(message?: string) {
  const detail = message?.trim()
  return detail && detail !== '角色声音生成失败' ? detail : '服务未提供具体原因，请重试。'
}
function voiceGenerationError(assetId: string) {
  const startError = voiceStartErrors.value.get(`${currentProject.value.id}/${assetId}`)
  const job = voiceJobs.value.get(assetId)
  if (startError && (!job || job.id <= (startError.previousJobId ?? 0))) return startError.detail
  return job?.status === 'failed' ? voiceFailureDetail(job.error) : ''
}
function notifyVoiceGenerationFailure(name: string | undefined, detail: string) {
  toast.error(name ? `${name}的角色声音生成失败` : '角色声音生成失败', { description: detail, duration: 5000 })
}
let wakeVoicePoll: (() => void) | undefined
const projectVoices = useProjectVoiceWork(selectedProjectId, () => wakeVoicePoll?.())
const voiceWorkSummary = projectVoices.summary
const { revision: voiceSettingsRevision } = useSettingsPanel()
watch(voiceSettingsRevision, () => {
  void loadTextModelOptions()
  if (dialog.value === 'assets') {
    void loadAssetImageModels()
    void loadAssetReferenceImageModels()
  }
})
let voiceOptionsVersion = 0
let voiceOptionsProject = ''
async function loadVoiceGenerationOptions() {
  const version = ++voiceOptionsVersion
  const projectId = selectedProjectId.value
  const sameProject = voiceOptionsProject === projectId
  if (!sameProject) { voiceOptionsProject = projectId; voiceGenerationOptions.value = [] }
  const hasExistingOptions = sameProject && voiceGenerationOptions.value.length > 0
  voiceGenerationMessage.value = ''
  if (!projectId || loadingProjects.value) { voiceOptionsLoading.value = false; return }
  if (!hasExistingOptions) voiceOptionsLoading.value = true
  try {
    const signal = typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.any([requestController.signal, AbortSignal.timeout(15_000)])
      : requestController.signal
    const result = await scriptVideoRequest<{ options: Omit<VoiceGenerationOption, 'key'>[]; message?: string }>(
      `/projects/${encodeURIComponent(projectId)}/assets/voice-generation-models`,
      'GET',
      undefined,
      signal,
    )
    if (!alive || version !== voiceOptionsVersion || selectedProjectId.value !== projectId) return
    voiceGenerationOptions.value = (Array.isArray(result.options) ? result.options : []).map(option => ({ ...option, key: `${option.configId}/${option.model}` }))
    voiceGenerationMessage.value = result.message || ''
  } catch (error) {
    if (alive && version === voiceOptionsVersion) {
      if (!hasExistingOptions) voiceGenerationOptions.value = []
      voiceGenerationMessage.value = error instanceof Error ? error.message : '无法读取可用的视频服务'
    }
  } finally { if (alive && version === voiceOptionsVersion) voiceOptionsLoading.value = false }
}
watch([selectedProjectId, loadingProjects, voiceSettingsRevision], () => { void loadVoiceGenerationOptions() }, { immediate: true })
watch([selectedProjectId, loadingProjects], ([projectId, loading], _, onCleanup) => {
  voiceJobs.value = new Map()
  if (!projectId || loading) return
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  let pending = false
  const synchronized = new Set<number>()
  const notifiedFailures = new Set<number>()
  const poll = async () => {
    if (controller.signal.aborted) return
    if (polling) { pending = true; return }
    pending = false
    polling = true
    let failedRequest = false
    try {
      const jobs = await scriptVideoRequest<VoiceGenerationJob[]>(`/projects/${encodeURIComponent(projectId)}/assets/voice-generations`, 'GET', undefined, controller.signal)
      // A new submission may have arrived while this request was reading the older jobs.
      if (controller.signal.aborted || !alive || selectedProjectId.value !== projectId || pending) return
      const previous = voiceJobs.value
      const next = new Map((Array.isArray(jobs) ? jobs : []).map(job => [job.assetId, job]))
      voiceJobs.value = next
      for (const job of next.values()) {
        const prior = previous.get(job.assetId)
        if (job.status === 'failed' && prior?.id === job.id && prior.status === 'processing' && !notifiedFailures.has(job.id)) {
          notifiedFailures.add(job.id)
          const name = currentProject.value.assets.find(asset => asset.id === job.assetId)?.name
          notifyVoiceGenerationFailure(name, voiceFailureDetail(job.error))
        }
      }
      const completed = [...next.values()].filter(job => job.status === 'completed' && !synchronized.has(job.id))
      if (completed.length) {
        await refreshProject(projectId, undefined, controller.signal)
        for (const job of completed) synchronized.add(job.id)
      }
    } catch { failedRequest = true /* Retry a temporary connection error, including the initial restore. */ }
    finally {
      polling = false
      if (!controller.signal.aborted && (pending || failedRequest || [...voiceJobs.value.values()].some(job => job.status === 'processing'))) {
        timer = setTimeout(() => { void poll() }, pending ? 0 : 3000)
      }
    }
  }
  const wake = () => { if (timer) clearTimeout(timer); void poll() }
  wakeVoicePoll = wake
  void poll()
  onCleanup(() => { controller.abort(); if (timer) clearTimeout(timer); if (wakeVoicePoll === wake) wakeVoicePoll = undefined })
}, { immediate: true })
function pendingAudioEdits(projectId: string) {
  const edits = [...voiceEdits.value.values()].filter(edit => edit.projectId === projectId)
  if (edits.length) return Promise.all(edits.map(edit => edit.completion))
}
const batchVoiceDialog = ref<HTMLDialogElement>()
const batchVoiceModel = ref('')
type BatchVoiceChannel = VoiceGenerationOption & { accountId: string; disabledReason?: string; limit?: number; occupied?: number }
const batchVoiceChannels = ref<BatchVoiceChannel[]>([])
const channelLoading = ref(false)
const channelMessage = ref('')
let channelRequest = 0
function voiceChannelLimit(option: BatchVoiceChannel) {
  const cap = option.model === 'star-video2-mini' ? 10 : 4
  return Math.min(cap, option.limit ?? cap)
}
const availableVoiceChannels = computed(() => {
  const seen = new Set<string>()
  return batchVoiceChannels.value.filter(option => {
    const id = option.model + '/' + option.accountId
    if (option.disabledReason || seen.has(id)) return false
    seen.add(id)
    return true
  })
})
const batchVoiceOptions = computed(() => availableVoiceChannels.value.filter(option => batchVoiceModel.value === 'all' || option.key === batchVoiceModel.value))
const allVoiceLimit = computed(() => availableVoiceChannels.value.reduce((n, o) => n + voiceChannelLimit(o), 0))
const selectedVoiceLimit = computed(() => batchVoiceOptions.value.reduce((n, o) => n + voiceChannelLimit(o), 0))
const selectedVoiceFree = computed(() => batchVoiceOptions.value.reduce((n, o) => n + Math.max(0, voiceChannelLimit(o) - (o.occupied ?? 0)), 0))
type VoiceBatch = { projectId: string; total: number; remaining: number; inFlight: number; failed: number; done: number; skipped: number; stop: boolean; running: boolean; error: string }
const voiceBatch = ref<VoiceBatch>()
function canBatchVoice(asset: PreviewAsset, reserved = false) {
  return asset.kind === 'character' && !asset.isCrowd && !voiceIsGenerating(asset, reserved) && !voiceEditForAsset(asset) &&
    voiceProfileAssets(asset).every(member => member.kind === 'character' && !member.isCrowd && !member.voiceAudio?.url &&
      !member.voiceProfile?.ageConflict?.length && !member.voiceProfile?.audioConflict && !voiceDescriptionLoading.has(member.id))
}
const batchVoiceTargets = computed(() => {
  const targets = new Map<string, PreviewAsset>()
  for (const asset of assets.value) {
    if (!canBatchVoice(asset)) continue
    const key = voiceStartKey(currentProject.value.id, asset)
    if (!targets.has(key) || (!targets.get(key)?.voiceDescription?.text && asset.voiceDescription?.text)) targets.set(key, asset)
  }
  return [...targets.values()]
})
const batchVoiceMissingDescriptions = computed(() => batchVoiceTargets.value.filter(asset => !asset.voiceDescription?.text?.trim()).length)
async function openBatchVoiceDialog() {
  const id = currentProject.value.id
  void projectVoices.refresh(id)
  const request = ++channelRequest
  batchVoiceModel.value = ''
  batchVoiceChannels.value = []
  channelMessage.value = ''
  channelLoading.value = true
  if (!batchVoiceDialog.value?.open) batchVoiceDialog.value?.showModal()
  try {
    const result = await scriptVideoRequest<{ options: Omit<BatchVoiceChannel, 'key'>[]; message?: string }>(
      `/projects/${encodeURIComponent(id)}/assets/voice-generation-models?channels=check`, 'GET', undefined,
      AbortSignal.any([requestController.signal, AbortSignal.timeout(45000)]),
    )
    if (!alive || id !== currentProject.value.id || request !== channelRequest) return
    batchVoiceChannels.value = result.options.filter(o => o.accountId && o.resolution === '720p' &&
      (o.model === 'jimeng-seedance-2.0-mini' || o.model === 'star-video2-mini'))
      .map(o => ({ ...o, key: `${o.configId}/${o.model}/${o.accountId}` }))
    batchVoiceModel.value = batchVoiceChannels.value.find(o => !o.disabledReason)?.key || ''
    channelMessage.value = result.message ?? ''
  } catch (error) {
    if (request === channelRequest) channelMessage.value = error instanceof Error ? error.message : '渠道加载失败'
  } finally {
    if (request === channelRequest) channelLoading.value = false
  }
}
async function confirmBatchVoices() {
  const channels = batchVoiceOptions.value.map(option => ({
    option, limit: voiceChannelLimit(option), occupied: option.occupied ?? 0, nextProbe: Date.now() + 5000,
    running: 0, failures: 0, disabled: false,
  }))
  if (!batchVoiceDialog.value?.open || !channels.length || voiceBatch.value?.running || !requireSharedProjectEdit()) return
  const projectId = currentProject.value.id
  const queue = batchVoiceTargets.value.map(asset => ({ id: asset.id, key: voiceStartKey(projectId, asset), description: asset.voiceDescription?.text?.trim() }))
  if (!queue.length) return
  batchVoiceDialog.value.close()
  const batch = reactive<VoiceBatch>({ projectId, total: queue.length, remaining: queue.length, inFlight: 0, done: 0, failed: 0, skipped: 0, stop: false, running: true, error: '' })
  voiceBatch.value = batch
  let reservation: Awaited<ReturnType<typeof projectVoices.reserve>> | undefined
  const active = () => alive && !batch.stop && currentProject.value.id === projectId && canEditSharedProject.value
  type Channel = typeof channels[number]
  type Entry = typeof queue[number]
  const tasks = new Set<Promise<void>>()
  let describing = 0
  function requeue(entry: Entry) {
    queue.unshift(entry)
    batch.remaining++
  }
  function disable(channel: Channel, reason: string) {
    channel.disabled = true
    batch.error = channel.option.label + ' · ' + reason + '，本批已停用该账号'
  }
  function fail(channel: Channel, reason: string) {
    batch.failed++
    batch.error = reason
    if (++channel.failures >= 3) disable(channel, '连续 3 条失败')
  }
  async function run(channel: Channel, entry: Entry) {
    const asset = assets.value.find(item => item.id === entry.id)
    if (!asset || !canBatchVoice(asset, true) || voiceStartKey(projectId, asset) !== entry.key) { batch.skipped++; return }
    const path = '/projects/' + encodeURIComponent(projectId) + '/assets/' + encodeURIComponent(entry.id)
    const option = channel.option
    voiceStarts.value.add(entry.key)
    try {
      let description = asset.voiceDescription?.text?.trim() || entry.description
      if (!description) {
        describing++
        try {
          const generated = await scriptVideoRequest<NonNullable<PreviewAsset['voiceDescription']>>(path + '/voice-description', 'POST', { batchToken: reservation!.token })
          entry.description = description = generated.text.trim()
          if (active()) asset.voiceDescription = generated
        } finally { describing-- }
      }
      if (!active() || channel.disabled) { requeue(entry); return }
      const job = await scriptVideoRequest<VoiceGenerationJob>(path + '/voice-generation', 'POST', {
        configId: option.configId, accountId: option.accountId, model: option.model, description, batchMissingOnly: true, batchToken: reservation!.token,
      })
      if (!alive || currentProject.value.id !== projectId) return
      voiceJobs.value.set(entry.id, job)
      voiceStartErrors.value.delete(projectId + '/' + entry.id)
      wakeVoicePoll?.()
      while (active() && voiceJobs.value.get(entry.id)?.id === job.id && voiceJobs.value.get(entry.id)?.status === 'processing') {
        await new Promise(resolve => setTimeout(resolve, 1000))
      }
      const result = voiceJobs.value.get(entry.id)
      if (result?.id !== job.id) batch.skipped++
      else if (result.status === 'completed') {
        channel.failures = 0
        batch.done++
      } else if (result.status === 'failed') {
        if (result.creditFailure) {
          disable(channel, '积分不足')
          // 只有平台明确拒绝或服务端确认尚未提交，才可换账号重试。
          if (result.creditFailure === 'rejected') { requeue(entry); return }
        }
        fail(channel, asset.name + ' · ' + voiceFailureDetail(result.error))
      }
    } catch (error) {
      const code = (error as { code?: string })?.code
      if (code === 'VOICE_BATCH_EXPIRED') {
        batch.stop = true
        batch.error = '配音排队已过期，请刷新后重新选择剩余角色'
      } else if (code === 'VOICE_CHANNEL_BUSY') {
        channel.occupied = Math.max(1, channel.limit - channel.running + 1)
        channel.nextProbe = Date.now() + 5000
        requeue(entry)
      } else if (code === 'VOICE_CHANNEL_CHANGED' || code === 'VOICE_CHANNEL_CREDIT') {
        disable(channel, code === 'VOICE_CHANNEL_CHANGED' ? '渠道已变更' : '积分不足')
        requeue(entry)
      } else if (code === 'VOICE_BATCH_SKIPPED' || code === 'VOICE_GENERATION_ACTIVE') batch.skipped++
      else fail(channel, asset.name + ' · ' + (error instanceof Error ? error.message : '提交失败'))
    } finally {
      voiceStarts.value.delete(entry.key)
    }
  }
  try {
    await saveProjectNow(projectId)
    if (!active()) return
    reservation = await projectVoices.reserve(batch, queue.map(entry => entry.id))
    for (let i = queue.length - 1; i >= 0; i--) {
      if (reservation.pending.has(queue[i]!.id)) continue
      queue.splice(i, 1)
      batch.remaining--
      batch.skipped++
    }
    if (batch.skipped) wakeVoicePoll?.()
    let cursor = 0
    while (active() && (queue.length || tasks.size)) {
      // 各账号轮流领任务。其他视频占用的空位每次只试探释放一个，服务端再次核验。
      let idle = 0
      while (active() && queue.length && idle < channels.length) {
        const channel = channels[cursor++ % channels.length]!
        idle++
        if (channel.disabled) continue
        if (channel.occupied > 0 && Date.now() >= channel.nextProbe) {
          channel.occupied--
          channel.nextProbe = Date.now() + 5000
        }
        if (channel.running + channel.occupied >= channel.limit) continue
        const index = describing < 3 ? 0 : queue.findIndex(item => item.description)
        if (index < 0) break
        const entry = queue.splice(index, 1)[0]!
        idle = 0
        channel.running++
        batch.inFlight++
        batch.remaining--
        const task = run(channel, entry).finally(() => {
          if (!queue.includes(entry)) reservation?.settle(entry.id)
          channel.running--
          batch.inFlight--
          tasks.delete(task)
        })
        tasks.add(task)
      }
      if (queue.length && !tasks.size && channels.every(channel => channel.disabled)) {
        batch.stop = true
        batch.error += '。没有可继续使用的渠道'
        break
      }
      if (tasks.size && (!queue.length || (!describing && !channels.some(c => !c.disabled && c.occupied)))) await Promise.race(tasks)
      else await new Promise(resolve => setTimeout(resolve, 500))
    }
    await Promise.all(tasks)
  } catch (error) {
    batch.error = error instanceof Error ? error.message : '保存失败'
    batch.stop = true
  } finally {
    reservation?.finish()
    batch.running = false
  }
}
const styleProjectTitle = computed(() => projects.value.find(project => project.id === styleProjectId.value)?.title || '')
const validNewProjectStyle = computed(() =>
  isScriptVideoStylePreset(newProjectStyle.value)
  && Object.values(newProjectCustomStylesDraft.value).every(preset => isScriptVideoStylePreset(preset)),
)
const validProjectStyle = computed(() =>
  isScriptVideoStylePreset(projectStyleDraft.value)
  && Object.values(projectCustomStylesDraft.value).every(preset => isScriptVideoStylePreset(preset)),
)
const selectedCard = computed(
  () =>
    cards.value.find((card) => card.id === selectedCardId.value) ||
    cards.value[0],
)
const activeRevisionState = computed(() => {
  const run = currentTextRun.value
  if (run?.action !== 'revisions' || (run.cardId && run.cardId !== selectedCard.value?.id)) return undefined
  return run.cancelRequested ? 'canceling' : 'running'
})
const selectedRestoredRevision = computed(() => restoredRevisions.value[`${episodeKey.value}/${selectedCard.value?.id}`])
function clearRestoredRevision() {
  delete restoredRevisions.value[`${episodeKey.value}/${selectedCard.value?.id}`]
}
watch(() => selectedCard.value?.id, () => { editorTab.value = 'prompt' }, { flush: 'sync' })
const totalDuration = computed(() =>
  Number(cards.value.reduce((sum, card) => sum + card.duration, 0).toFixed(1)),
)
const editingWarningEditor = ref<HTMLElement>()
const segmentCheckEditor = ref<{ openSegmentChecks: () => Promise<void> }>()
const editingWarnings = computed(() => {
  const written = cards.value.filter(card => card.shots?.length && card.prompt?.trim())
  if (!written.length) return []
  const segmentNumbers = new Map(cards.value.map((card, index) => [card.id, index + 1]))
  return validatePreviewCards(written, assets.value, {
    ...deliveryOptions(currentProject.value, currentEpisode.value, videoPromptMode.value),
    script: confirmedScript.value, episodeNumber: currentEpisode.value.number, production: currentEpisode.value.production,
    storyboardMode: currentEpisode.value.storyboardMode,
    // The production timeline can intentionally omit parts of the source script.
    scope: 'card',
  }).warnings.map(issue => ({ ...issue, segmentNumber: issue.cardId ? segmentNumbers.get(issue.cardId) : undefined }))
})
const segmentMaterialWarningCodes = new Set([
  'ASSET_GAP', 'UNKNOWN_ASSET_ID', 'AMBIGUOUS_ASSET', 'UNBOUND_ASSET', 'UNKNOWN_ASSET',
  'DUPLICATE_ASSET', 'SPEAKER_ASSET_KIND', 'ASSET_UNKNOWN', 'ASSET_DUPLICATE', 'ASSET_SPEAKER_KIND',
  'ASSET_MENTION_UNKNOWN', 'ASSET_AMBIGUOUS', 'ASSET_UNBOUND',
])
function isSegmentMaterialWarning(code: string) {
  return code.startsWith('ASSET_PLAN_') || segmentMaterialWarningCodes.has(code)
}
const storyboardAdviceGroups = computed(() => {
  const groups = new Map<string | undefined, {
    cardId?: string; segmentNumber?: number; warnings: typeof editingWarnings.value
  }>()
  for (const issue of editingWarnings.value) {
    if (isSegmentMaterialWarning(issue.code)) continue
    const cardId = issue.segmentNumber ? issue.cardId : undefined
    let group = groups.get(cardId)
    if (!group) {
      group = { cardId, segmentNumber: issue.segmentNumber, warnings: [] }
      groups.set(cardId, group)
    }
    group.warnings.push(issue)
  }
  return [...groups.values()].sort((left, right) => (left.segmentNumber ?? 0) - (right.segmentNumber ?? 0))
})
const episodeMaterialChecks = computed(() => {
  const advisoryIds = new Set(editingWarnings.value.filter(issue => isSegmentMaterialWarning(issue.code)).map(issue => issue.cardId))
  const blockedIds = new Set(batchVideoAssetBindingCheck.value.cardIds)
  return cards.value.flatMap((card, index) => {
    const confirmAssets = blockedIds.has(card.id)
    const advisoryAssets = advisoryIds.has(card.id)
    const missingVoices = batchVideoVoicesByCard.value.get(card.id) ?? []
    return confirmAssets || advisoryAssets || missingVoices.length
      ? [{ cardId: card.id, number: index + 1, confirmAssets, advisoryAssets, missingVoices }]
      : []
  })
})
async function openWarningCard(cardId?: string) {
  if (!cardId || !cards.value.some(card => card.id === cardId)) return
  selectedCardId.value = cardId
  editorTab.value = 'shots'
  await nextTick()
  editingWarningEditor.value?.focus()
}
async function openSegmentCheck(cardId: string) {
  if (!cards.value.some(card => card.id === cardId)) return
  const episode = episodeKey.value
  selectedCardId.value = cardId
  editorTab.value = 'prompt'
  await nextTick()
  if (episodeKey.value === episode && selectedCardId.value === cardId)
    await segmentCheckEditor.value?.openSegmentChecks()
}
const assetKinds = [
  { value: 'all', label: '全部' },
  { value: 'character', label: '角色' },
  { value: 'crowd', label: '群众' },
  { value: 'scene', label: '场景' },
  { value: 'prop', label: '道具' },
  { value: 'creature', label: '生物' },
  { value: 'audio', label: '音频' },
] as const
type AssetTabKind = typeof assetKinds[number]['value']
const assetKindOptions = assetKinds.filter(kind => kind.value !== 'all' && kind.value !== 'audio')
function assetTabsFor(list: readonly { kind: string }[]) {
  return assetKinds.map(kind => ({
    ...kind,
    count: kind.value === 'all' ? list.length : list.filter(asset => asset.kind === kind.value).length,
  }))
}
const assetManageTabs = computed(() => assetTabsFor(projectAssetPackages.value))
function onAssetTabKeydown(event: KeyboardEvent, index: number, select: (kind: AssetTabKind) => void) {
  const lastIndex = assetKinds.length - 1
  const nextIndex = event.key === 'ArrowRight' ? (index + 1) % assetKinds.length
    : event.key === 'ArrowLeft' ? (index + lastIndex) % assetKinds.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? lastIndex : -1
  if (nextIndex < 0) return
  event.preventDefault()
  select(assetKinds[nextIndex]!.value)
  const tab = event.currentTarget as HTMLButtonElement
  const nextTab = tab.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]
  nextTab?.focus()
}
function onAssetManageTabKeydown(event: KeyboardEvent, index: number) {
  onAssetTabKeydown(event, index, kind => { assetManageKind.value = kind })
}
const kindLabel = (kind: string) =>
  ({ character: '角色', crowd: '群众', scene: '背景', prop: '道具', creature: '生物', audio: '音频' })[
    kind
  ] || '资产'
const statusLabel = (status: string) =>
  ({
    draft: '待生成',
    queued: '排队中',
    generating: '生成中',
    awaitingResult: '待同步成片',
    ready: '视频已生成',
    failed: '生成失败',
    canceled: '已取消',
    previous: '已完成',
  })[status] || '待生成'
const dialog = ref<
    | 'script'
    | 'script-import'
    | 'assets'
    | 'project'
    | 'project-settings'
    | 'style'
    | 'pack-import'
    | 'pack-export'
    | 'asset-pack-export'
    | 'asset-pack-import'
    | 'storyboard-templates'
    | 'combat-templates'
    | 'asset-extraction-templates'
    | 'video-retry'
    | 'video-export'
    | 'project-video-export'
    | 'segment-delete'
    | 'storyboard-restart'
    | 'validation'
    | 'ai-error'
    | null
  >(null),
  editingAssetId = ref('')
async function syncManagedAssetEditorDialog(expectedId?: string, focusSelector = '.vp-asset-edit-row') {
  await nextTick()
  const editor = managedAssetEditor.value
  const currentId = editingManagedAsset.value?.assetId
  if (!editor?.isConnected || (expectedId !== undefined && currentId !== expectedId)) return
  if (!currentId) {
    if (editor.open) editor.close()
    return
  }
  if (!editor.open) {
    editor.scrollTop = 0
    try { editor.showModal() } catch { /* ignore if already open */ }
  }
  const target = editor.querySelector<HTMLElement>(focusSelector)
    ?? editor.querySelector<HTMLElement>('.vp-asset-edit-row')
  target?.focus({ preventScroll: true })
}
const creatingManagedAsset = ref(false)
const managedAssetsPanel = ref<HTMLDivElement>()
const assetPageSize = 60
const managedAssetLimit = ref(assetPageSize)
const renderedAssetPackages = computed(() => managedAssetPackages.value.slice(0, managedAssetLimit.value))
function loadMoreManagedAssets() {
  const panel = managedAssetsPanel.value
  if (panel && panel.scrollHeight - panel.scrollTop - panel.clientHeight < 480 && managedAssetLimit.value < managedAssetPackages.value.length)
    managedAssetLimit.value += assetPageSize
}
const managedAssetCreateTrigger = ref<HTMLButtonElement>()
const managedAssetCreateCard = ref<InstanceType<typeof ScriptVideoManagedAssetCreateCard>>()
function beginCreateManagedAsset() {
  if (!requireSharedProjectEdit()) return
  if (!creatingManagedAsset.value) {
    creatingManagedAsset.value = true
  } else {
    managedAssetCreateCard.value?.syncKindIfPristine(assetManageKind.value)
  }
  void nextTick(() => {
    if (managedAssetsPanel.value) managedAssetsPanel.value.scrollTop = 0
    managedAssetCreateCard.value?.focusInput()
  })
}
function cancelCreateManagedAsset() {
  creatingManagedAsset.value = false
  void nextTick(() => managedAssetCreateTrigger.value?.focus())
}
function confirmCreateManagedAsset(payload: { kind: CreatableManagedAssetKind; name: string }) {
  if (!requireSharedProjectEdit()) return
  const project = currentProject.value
  const check = validateManagedAssetCreate({
    rawName: payload.name,
    kind: payload.kind,
    existingAssets: project.assets,
    primaryAssetIds: primaryAssetImageIds.value,
  })
  if (!check.ok) {
    toast.error(check.message)
    managedAssetCreateCard.value?.focusInput(check.reason === 'duplicate')
    return
  }
  const created = createManagedPlaceholderAsset({
    id: previewId('asset'),
    subjectId: previewId('asset-subject'),
    kind: payload.kind,
    rawName: payload.name,
    existingAssets: project.assets,
    primaryAssetIds: primaryAssetImageIds.value,
  })
  insertCreatedManagedAsset(project.assets, created)
  creatingManagedAsset.value = false
  if (assetManageKind.value !== 'all') assetManageKind.value = created.isCrowd ? 'crowd' : created.kind
  if (assetManageSearch.value.trim() && !created.name.toLowerCase().includes(assetManageSearch.value.trim().toLowerCase())) {
    assetManageSearch.value = ''
  }
  managedAssetChildDraft.value = undefined
  managedAssetMergeDraft.value = undefined
  if (typeof managedAssetCopyDraft !== 'undefined') managedAssetCopyDraft.value = undefined
  if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
  addingAliasForAssetId.value = ''
  aliasInputDraft.value = ''
  managedAssetReturnFocus = managedAssetCreateTrigger.value
  editingAssetId.value = created.id
  if (created.kind === 'character' || created.kind === 'creature') {
    if (typeof wakeVoicePoll === 'function') wakeVoicePoll()
    if (typeof loadVoiceGenerationOptions === 'function') void loadVoiceGenerationOptions()
  }
  void syncManagedAssetEditorDialog(created.id)
  void saveProjectNow(project.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '新增资产保存失败')
  })
}
function beginManagedAssetCopy(source: PreviewAsset) {
  if (!requireSharedProjectEdit()) return
  const project = currentProject.value
  const subject = projectAssetPackages.value.find(group => group.versions.some(version => version.assetId === source.id))
  const primary = subject ? managedAssetPrimary(subject).asset : source
  const isSourcePrimary = primary.id === source.id
  const subjectName = subject?.name || primary.name
  const usedLabels = subject ? subject.versions.map(({ label, asset }) => asset.versionLabel ?? label) : []
  const sourceVersion = subject?.versions.find(version => version.assetId === source.id)
  const sourceLabel = source.versionLabel ?? (sourceVersion && sourceVersion.label !== '默认' ? sourceVersion.label : undefined)
  managedAssetChildDraft.value = undefined
  managedAssetMergeDraft.value = undefined
  managedAssetCopyDraft.value = {
    projectId: project.id,
    sourceId: source.id,
    isSourcePrimary,
    subjectName,
    defaultName: nextCopiedManagedAssetName(source.name, source.kind, project.assets),
    defaultVersionLabel: nextCopiedManagedAssetVersionLabel(isSourcePrimary ? undefined : sourceLabel, usedLabels),
  }
}
function cancelManagedAssetCopy() {
  managedAssetCopyDraft.value = undefined
  void nextTick(() => managedAssetCopyButton.value?.focus())
}
function confirmManagedAssetCopy(payload: { name: string; role: ManagedAssetCopyRole; versionLabel: string }) {
  const draft = managedAssetCopyDraft.value
  const project = currentProject.value
  const selected = editingManagedAsset.value
  if (!draft || draft.projectId !== project.id || !selected || selected.assetId !== draft.sourceId || !requireSharedProjectEdit()) return
  const source = selected.asset
  const effectiveRole: ManagedAssetCopyRole = source.kind === 'audio' ? 'primary' : payload.role
  const check = validateManagedAssetCopy({
    rawName: payload.name,
    kind: source.kind,
    role: effectiveRole,
    versionLabel: payload.versionLabel,
    existingAssets: project.assets,
    primaryAssetIds: primaryAssetImageIds.value,
  })
  if (!check.ok) {
    toast.error(check.message)
    return
  }
  const subject = projectAssetPackages.value.find(group => group.versions.some(version => version.assetId === source.id))
  const primary = subject ? managedAssetPrimary(subject).asset : source
  const subjectName = subject?.name || primary.name
  let targetSubjectId = previewId('asset-subject')
  if (effectiveRole === 'child') {
    const resolvedSubjectId = subject
      ? (subject.id.length <= 180 ? subject.id : previewId('asset-subject'))
      : (primary.subjectId || previewId('asset-subject'))
    if (subject && resolvedSubjectId !== subject.id) {
      for (const version of subject.versions) version.asset.subjectId = resolvedSubjectId
    } else if (subject && !primary.subjectId && !primary.assetIdentity) {
      primary.subjectId = resolvedSubjectId
    } else if (!subject && !primary.subjectId) {
      primary.subjectId = resolvedSubjectId
    }
    targetSubjectId = resolvedSubjectId
  }
  const created = buildCopiedManagedAsset({
    id: previewId('asset'),
    source,
    primary,
    subjectName,
    targetSubjectId,
    role: effectiveRole,
    rawName: payload.name,
    versionLabel: payload.versionLabel,
    existingAssets: project.assets,
    primaryAssetIds: primaryAssetImageIds.value,
  })
  if (effectiveRole === 'child') {
    project.assets.push(created)
  } else {
    insertCreatedManagedAsset(project.assets, created)
  }
  managedAssetCopyDraft.value = undefined
  if (assetManageKind.value !== 'all') assetManageKind.value = created.isCrowd ? 'crowd' : created.kind
  if (assetManageSearch.value.trim() && !created.name.toLowerCase().includes(assetManageSearch.value.trim().toLowerCase())) {
    assetManageSearch.value = ''
  }
  addingAliasForAssetId.value = ''
  aliasInputDraft.value = ''
  editingAssetId.value = created.id
  if (created.kind === 'character' || created.kind === 'creature') {
    if (typeof wakeVoicePoll === 'function') wakeVoicePoll()
    if (typeof loadVoiceGenerationOptions === 'function') void loadVoiceGenerationOptions()
  }
  void syncManagedAssetEditorDialog(
    created.id,
    created.kind === 'audio' ? '.vp-asset-edit-fields input' : '.vp-asset-image-prompt textarea',
  )
  toast.success(`已复制为「${created.name}」，可修改提示词后重新生成`)
  void saveProjectNow(project.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '复制资产保存失败')
  })
}
watch(selectedProjectId, () => { creatingManagedAsset.value = false; editingAssetId.value = ''; managedAssetChildDraft.value = undefined; managedAssetCopyDraft.value = undefined; managedAssetReturnFocus = undefined })
watch(dialog, (value, previous) => {
  if (value === 'assets') {
    wakeVoicePoll?.()
    void projectVoices.refresh(selectedProjectId.value)
    void loadVoiceGenerationOptions()
  }
  else if (previous === 'assets' || value !== null) {
    creatingManagedAsset.value = false
    editingAssetId.value = ''
    managedAssetChildDraft.value = undefined
    managedAssetCopyDraft.value = undefined
    managedAssetReturnFocus = undefined
  }
})
const dialogTitle = computed(
  () =>
    ({
      script: '已确认剧本原文',
      'script-import': '导入剧本',
      'pack-import': '导入制作包',
      'pack-export': '导出制作包',
      'asset-pack-import': '导入资产数据包',
      'asset-pack-export': '导出资产数据包',
      project: '新建剧本转视频项目',
      'project-settings': '项目设置',
      style: '项目统一风格',
      'storyboard-templates': '自定义分镜模板',
      'combat-templates': '自定义打斗提示',
      'asset-extraction-templates': '自定义资产提取模板',
      'video-retry': '重新生成视频',
      'video-export': '一键导出',
      'project-video-export': '导出全部视频',
      'segment-delete': '删除片段',
      'storyboard-restart': '从第 1 段重新生成',
      assets: '管理本次资产',
      validation: '分镜需要调整',
      'ai-error': 'AI 编排错误详情',
    })[dialog.value || ''] || '',
)
const modalClose = ref<HTMLButtonElement | null>(null)
const exportablePackEpisodes = computed(() =>
  currentProject.value.episodes.map(ep => ({
    id: ep.id,
    number: ep.number,
    title: ep.title,
    segmentCount: Array.isArray(ep.cards) ? ep.cards.length : 0,
    loaded: ep._loaded !== false,
  })),
)
const scriptImportComponent = ref<{ finishCommit: () => void } | null>(null)
let scriptImportTrigger: HTMLElement | null = null
const scriptImportCommitting = ref(false)
const existingScriptEpisodes = computed<ExistingScriptEpisode[]>(() =>
  currentProject.value.episodes.map(episode => ({
    id: episode.id,
    number: episode.number,
    title: episode.title,
    hasScript: episode._loaded === false
      ? Boolean(episode.confirmed || episode.assetExtractionReady || (episode.cardCount ?? 0) > 0 || (episode.progress && episode.progress !== '待制作'))
      : Boolean(episode.script?.trim() || episode.confirmedScript?.trim()),
    hasStoryboard: episode._loaded === false
      ? (episode.cardCount ?? 0) > 0
      : hasScriptVideoStoryboard(episode),
    hasVideo: Boolean(episode.cards?.some(card => Boolean(card.videoUrl))),
  })),
)
function openScriptImport(event?: MouseEvent, returnFocus?: HTMLElement | null) {
  if (noProjects.value) {
    openProjectDialog()
    return
  }
  scriptImportTrigger = returnFocus ?? (event?.currentTarget as HTMLElement | null) ?? null
  workspaceActionsOpen.value = false
  dialog.value = 'script-import'
}
const assetTransferBusy = ref(false)
async function openAssetTransfer(mode: 'asset-pack-import' | 'asset-pack-export') {
  if (mode === 'asset-pack-import' && !requireSharedProjectEdit()) return
  const id = currentProject.value.id
  try {
    if (writeStatus(id) || savingProjects.value.has(id)) await saveProjectNow(id)
    if (currentProject.value.id === id && dialog.value === 'project-settings') dialog.value = mode
  } catch {
    toast.error('项目尚未同步，请保存后重试')
  }
}
function closeWorkspaceDialog() {
  if (!scriptImportCommitting.value && !assetTransferBusy.value) dialog.value = null
}
function onWorkspaceDialogEsc() {
  if (dialog.value === 'assets' && creatingManagedAsset.value) {
    cancelCreateManagedAsset()
    return
  }
  closeWorkspaceDialog()
}
async function handlePackImported(summary: { importedEpisodeIds: string[]; importedSegments?: number }) {
  const projectId = currentProject.value.id
  dialog.value = null
  const targetEpisodeId = summary.importedEpisodeIds[0]
  try {
    await refreshProject(projectId, targetEpisodeId, undefined, true, 'snapshot')
    if (targetEpisodeId) {
      selectedEpisodeId.value = targetEpisodeId
      if ((summary.importedSegments ?? 0) > 0 || hasStoryboard.value) {
        restoredStage.value = 'production'
      }
    }
  } catch (error) {
    toast.error((error as Error)?.message || '导入后刷新项目失败，请手动刷新页面')
  }
}
async function commitScriptImport(payload: { items: PlannedScriptImportItem[]; extractAfterImport: boolean }) {
  const project = currentProject.value
  if (!project || project.id === 'loading' || scriptImportCommitting.value) return
  scriptImportCommitting.value = true
  try {
    // 若要更新尚未拉取正文的分集，先加载分集详情以确保增量 diff 正常生成。
    const unloadedTargets = payload.items
      .filter(item => item.action === 'update' && item.targetEpisodeId)
      .map(item => item.targetEpisodeId!)
      .filter(id => project.episodes.find(ep => ep.id === id)?._loaded === false)
    for (const targetId of unloadedTargets) {
      await refreshProject(project.id, targetId, undefined, false, 'snapshot')
    }
    if (!alive || currentProject.value.id !== project.id) return

    const affectedIds: string[] = []
    for (const item of payload.items) {
      const { episode: source } = item
      if (item.action === 'update' && item.targetEpisodeId) {
        const target = project.episodes.find(ep => ep.id === item.targetEpisodeId)
        if (!target) continue
        target.number = item.number
        target.title = item.title
        target.script = source.script
        target.sourceChapters = source.sourceChapters
        target.sceneEstimates = source.sceneEstimates
        target.expectedDuration = source.expectedDuration
        const draft = scriptComparisonText(source.script)
        target.confirmed = !!draft && draft === scriptComparisonText(target.confirmedScript)
        affectedIds.push(target.id)
      } else {
        const created = makeEpisode(item.title, item.number)
        created._loaded = true
        created.script = source.script
        if (source.sourceChapters) created.sourceChapters = source.sourceChapters
        if (source.sceneEstimates) created.sceneEstimates = source.sceneEstimates
        if (source.expectedDuration !== undefined) created.expectedDuration = source.expectedDuration
        project.episodes.push(created)
        affectedIds.push(created.id)
      }
    }
    project.episodes.sort((a, b) => a.number - b.number)
    await saveProjectNow(project.id)
    if (!alive) return

    dialog.value = null
    const firstId = affectedIds[0]
    if (firstId) {
      if (firstId !== selectedEpisodeId.value) {
        await selectEpisode(firstId, { projectId: project.id, episodeId: firstId, stage: 'materials' }, true)
      } else if (!hasStoryboard.value) {
        restoredStage.value = 'materials'
      }
    }
    toast.success(`已导入 ${affectedIds.length} 集剧本`)
    if (payload.extractAfterImport && affectedIds.length) {
      void extractAllPendingAssets({ episodeIds: affectedIds })
    }
  } catch (error: any) {
    toast.error(isRequestTimeoutError(error) ? '导入保存响应超时，数据可能已完成同步，请刷新页面确认' : (error?.message || '剧本导入失败，请重试'))
  } finally {
    scriptImportCommitting.value = false
    scriptImportComponent.value?.finishCommit()
  }
}
function openProjectVideoExport() {
  workspaceActionsOpen.value = false
  dialog.value = 'project-video-export'
}
const focusTrappedDialogs = ['asset-pack-import', 'asset-pack-export', 'video-export', 'segment-delete', 'storyboard-restart', 'project-video-export', 'script-import']
watch(dialog, async (next, previous) => {
  if (next && focusTrappedDialogs.includes(next)) {
    await nextTick()
    modalClose.value?.focus()
  } else if (previous === 'project-video-export' && !next) {
    workspaceActionsTrigger.value?.focus()
  } else if (previous === 'script-import') {
    if (!next) scriptImportTrigger?.focus()
    scriptImportTrigger = null
  }
})
function keepDialogFocus(event: KeyboardEvent) {
  if (!dialog.value || !focusTrappedDialogs.includes(dialog.value)) return
  const controls = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), a[href], audio[controls], [tabindex]:not([tabindex="-1"])',
  )).filter(control => control.getClientRects().length)
  const first = controls[0], last = controls.at(-1)
  if (event.shiftKey && event.target === first) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && event.target === last) {
    event.preventDefault()
    first?.focus()
  }
}
const videoSelectionPending = ref(false)
const videoModel = computed({
  get: () => currentEpisode.value.modelKey || '',
  set: (value: string) => {
    if (currentEpisode.value.modelKey !== value) videoSelectionPending.value = true
    currentEpisode.value.modelKey = value
  },
})
const videoModelLoading = ref(true)
const selectedSeedance = computed(() => {
  const episode = currentEpisode.value
  return episode.modelProvider === 'volcengine' ? seedanceModelLimits(episode.modelName || '') : null
})
const usesAicost = computed(() => currentEpisode.value.modelProvider === 'aicost')
const usesJimeng = computed(() => usesJimengVideo(currentEpisode.value.modelProvider, currentEpisode.value.modelName))
const selectedLibTV = computed(() => currentEpisode.value.modelProvider === 'libtv'
  ? libtvVideoModel(currentEpisode.value.modelName || '') : undefined)
const selectedUpdream = computed(() => currentEpisode.value.modelProvider === 'updream'
  ? updreamVideoModel(currentEpisode.value.modelName || '') : undefined)
const selectedAicost = computed(() => usesAicost.value ? aicostVideoModelCapabilities(currentEpisode.value.modelName || '') : null)
const modelResolutions = computed(() => scriptVideoModelResolutions(currentEpisode.value.modelProvider, currentEpisode.value.modelName))
function effectiveVideoResolution(episode: PreviewEpisode, project: PreviewProject, cardId: string | undefined) {
  return resolveScriptVideoResolution({
    override: cardId ? episode.videoResolutions?.[cardId] : undefined,
    projectDefault: project.settings?.defaultVideoResolution,
    legacy: episode.resolution,
    supported: scriptVideoModelResolutions(episode.modelProvider, episode.modelName),
  })
}
function effectiveVideoAspectRatio(episode: PreviewEpisode, project: PreviewProject) {
  return resolveScriptVideoAspectRatio({
    override: episode.aspectRatioOverride,
    projectDefault: project.settings?.defaultVideoAspectRatio,
    legacy: episode.aspectRatio,
    supported: scriptVideoModelAspectRatios(episode.modelProvider, episode.modelName),
  })
}
const modelAspectRatios = computed<readonly string[]>(() =>
  scriptVideoModelAspectRatios(currentEpisode.value.modelProvider, currentEpisode.value.modelName),
)
const inheritedAspectRatio = computed(() => resolveScriptVideoAspectRatio({
  projectDefault: currentProject.value.settings?.defaultVideoAspectRatio,
  legacy: currentEpisode.value.aspectRatio,
  supported: modelAspectRatios.value,
}))
const savedAspectRatioOverride = computed(() =>
  normalizeScriptVideoEpisodeAspectRatio(currentEpisode.value.aspectRatioOverride),
)
const effectiveAspectRatio = computed(() => effectiveVideoAspectRatio(currentEpisode.value, currentProject.value))
const aspectRatioSelection = computed({
  get: () => savedAspectRatioOverride.value && modelAspectRatios.value.includes(savedAspectRatioOverride.value)
    ? savedAspectRatioOverride.value : '',
  set: (value: string) => {
    if (!episodeOpen.value || videoSelectionPending.value || selectedVideoRun.value) return
    const selected = normalizeScriptVideoEpisodeAspectRatio(value)
    if (value !== '' && (!selected || !modelAspectRatios.value.includes(selected))) return
    const episode = currentEpisode.value
    if (selected) {
      episode.aspectRatioOverride = selected
      episode.aspectRatio = selected
    } else {
      delete episode.aspectRatioOverride
      episode.aspectRatio = inheritedAspectRatio.value
    }
  },
})
const aspectRatioOptions = computed(() => [
  {
    value: '',
    label: `跟随项目（${inheritedAspectRatio.value === 'adaptive' ? '自动适配' : inheritedAspectRatio.value}）`,
  },
  ...modelAspectRatios.value.map(ratio => ({
    value: ratio,
    label: ratio === 'adaptive' ? '自动适配' : ratio,
  })),
])
const aspectRatioHint = computed(() => {
  if (aspectRatioSelection.value) return ''
  const requested = savedAspectRatioOverride.value || normalizeScriptVideoAspectRatio(currentProject.value.settings?.defaultVideoAspectRatio)
  if (requested && !modelAspectRatios.value.includes(requested)) {
    return `当前模型不支持 ${requested}，出片使用 ${inheritedAspectRatio.value}。`
  }
  return ''
})
const aspectRatio = computed({
  get: () => effectiveAspectRatio.value,
  set: (value: string) => {
    currentEpisode.value.aspectRatio = value
  },
})
const inheritedVideoResolution = computed(() => effectiveVideoResolution(currentEpisode.value, currentProject.value, undefined))
const savedVideoResolution = computed(() => {
  const card = selectedCard.value
  return card ? normalizeScriptVideoResolution(currentEpisode.value.videoResolutions?.[card.id]) : undefined
})
const videoResolution = computed({
  get: () => savedVideoResolution.value && modelResolutions.value.includes(savedVideoResolution.value)
    ? savedVideoResolution.value : '',
  set: (value: string) => {
    const card = selectedCard.value
    if (!card || !episodeOpen.value || videoSelectionPending.value || selectedVideoRun.value) return
    const selected = normalizeScriptVideoResolution(value)
    if (value !== '' && (!selected || !modelResolutions.value.includes(selected))) return
    const episode = currentEpisode.value
    if (episode.videoResolutions?.[card.id] === selected) return
    const resolutions = { ...episode.videoResolutions }
    if (selected) resolutions[card.id] = selected
    else delete resolutions[card.id]
    episode.videoResolutions = resolutions
  },
})
const videoResolutionOptions = computed(() => [
  { value: '', label: `跟随项目（${inheritedVideoResolution.value}）` },
  ...modelResolutions.value.map(value => ({ value, label: value })),
])
const videoResolutionHint = computed(() => {
  if (!selectedCard.value || videoResolution.value) return ''
  const requested = savedVideoResolution.value || normalizeScriptVideoResolution(currentProject.value.settings?.defaultVideoResolution)
  if (requested && !modelResolutions.value.includes(requested)) {
    return `当前模型不支持 ${requested}，出片使用 ${inheritedVideoResolution.value}。`
  }
  return `出片使用 ${inheritedVideoResolution.value}。`
})
const videoSettingsSummary = computed(() => [
  currentEpisode.value.modelLabel || currentEpisode.value.modelName || '选择视频模型',
  effectiveAspectRatio.value === 'adaptive' ? '自动适配' : effectiveAspectRatio.value,
  videoResolution.value || inheritedVideoResolution.value,
].filter(Boolean).join(' · '))
const videoDuration = computed<number | string>({
  get: () => selectedCard.value ? (currentEpisode.value.videoDurations?.[selectedCard.value.id] ?? '') : '',
  set: (value) => {
    const card = selectedCard.value
    if (!card || !episodeOpen.value || selectedVideoRun.value) return
    const episode = currentEpisode.value
    const durations = { ...episode.videoDurations }
    if (value === '') delete durations[card.id]
    else if (typeof value === 'number' && Number.isInteger(value) && !videoDurationIssue(episode, value)) durations[card.id] = value
    else return
    episode.videoDurations = durations
  },
})
const selectedVideoDurationIssue = computed(() => selectedCard.value && currentEpisode.value.modelMaxDuration > 0
  ? videoDurationIssue(currentEpisode.value, typeof videoDuration.value === 'number' ? videoDuration.value : resolveScriptVideoCardDuration(selectedCard.value)) : '')
const videoDurationOptions = computed(() => {
  const episode = currentEpisode.value
  const min = Math.max(1, Math.ceil(episode.modelMinDuration ?? 1))
  const max = Math.min(30, Math.floor(episode.modelMaxDuration))
  const rawDuration = selectedCard.value ? resolveScriptVideoCardDuration(selectedCard.value) : 0
  const promptDriven = selectedCard.value ? Math.abs(rawDuration - selectedCard.value.duration) > 1e-8 : false
  const storyboardDuration = scriptVideoModelDuration(rawDuration, episode.modelWholeSeconds)
  const options: { value: number | string; label: string; disabled?: boolean }[] = [
    { value: '', label: `${promptDriven ? '跟随提示词' : '跟随分镜'}（${storyboardDuration} 秒）` },
  ]
  const selected = videoDuration.value
  if (typeof selected === 'number' && (selected < min || selected > max)) {
    options.push({ value: selected, label: `${selected} 秒`, disabled: true })
  }
  for (let seconds = min; seconds <= max; seconds++) {
    options.push({ value: seconds, label: `${seconds} 秒` })
  }
  return options
})
const videoDurationHint = computed(() => {
  const card = selectedCard.value
  if (!card) return ''
  if (selectedVideoDurationIssue.value) return selectedVideoDurationIssue.value
  const rawDuration = resolveScriptVideoCardDuration(card)
  const promptDriven = Math.abs(rawDuration - card.duration) > 1e-8
  if (typeof videoDuration.value === 'number') {
    return promptDriven
      ? `提示词 ${rawDuration} 秒 · 分镜 ${card.duration} 秒 · ${card.shots.length} 个镜头`
      : `分镜 ${card.duration} 秒 · ${card.shots.length} 个镜头`
  }
  const duration = scriptVideoModelDuration(rawDuration, currentEpisode.value.modelWholeSeconds)
  if (promptDriven) {
    return duration === rawDuration
      ? `已按提示词时间同步为 ${duration} 秒（原分镜 ${card.duration} 秒）`
      : `提示词 ${rawDuration} 秒，提交模型时按 ${duration} 秒生成。`
  }
  return duration === card.duration ? '可单独设置当前片段的出片时长' : `分镜 ${card.duration} 秒，提交模型时按 ${duration} 秒生成。`
})
const assetInput = ref<HTMLInputElement>(),
  assetFolderInput = ref<HTMLInputElement>(),
  assetZipInput = ref<HTMLInputElement>()
const running = computed(() =>
  videoRequestPending.value || tasks.value.some((task) => task.status === 'processing'),
)
let alive = true
const requestController = new AbortController()
const saveErrors = ref<Record<string, string>>({})
const savingProjects = ref(new Set<string>())
const currentSaveError = computed(
  () => saveErrors.value[currentProject.value.id] || '',
)
const syncing = ref(false)
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const saveQueues = new Map<string, Promise<void>>()
const locallySaved = ref(new Set<string>())
const pendingEdits = ref(new Set<string>())
const draftWarning = ref('')
const workspaceStatus = computed(() =>
  loadError.value || currentSaveError.value || (loadingProjects.value ? '正在加载项目…' : '') || currentTextStatus.value ||
  (currentExtractionJob.value?.status === 'running'
    ? `正在提取资产${currentExtractionJob.value.total ? `（${currentExtractionJob.value.completed}/${currentExtractionJob.value.total}）` : ''}…`
    : '') ||
  [currentAIError.value && summarizeAIError(currentAIError.value), currentProgressText.value].filter(Boolean).join(' ') ||
  (savingProjects.value.has(currentProject.value.id) ? '正在同步…'
    : pendingEdits.value.has(currentProject.value.id)
      ? (locallySaved.value.has(currentProject.value.id) ? '已保存到本机，等待同步' : '正在保存本机草稿…')
      : draftWarning.value || '项目已同步'),
)
const noticeMotionKey = computed(() => {
  const run = currentTextRun.value
  if (!run || run.cancelRequested || loadError.value || currentSaveError.value) return ''
  const progress = aiProgress.value[episodeKey.value]
  const phase = run.action === 'storyboard' && progress?.jobId === run.jobId ? progress?.progress.phase : undefined
  return `${episodeKey.value}:${run.action}:${phase ?? 'starting'}`
})
watch([episodeKey, selectedCardId], () => {
  if (referenceScroller.value) referenceScroller.value.scrollTop = 0
}, { flush: 'post' })
const serverSnapshots = new Map<string, PreviewProject>()
function isSelectedEpisode(projectId: string, episodeId: string) {
  return selectedProjectId.value === projectId && selectedEpisodeId.value === episodeId
}
const episodeOpen = computed(() => !selectingEpisode.value && !!selectedEpisodeId.value &&
  currentEpisode.value._loaded !== false && currentEpisode.value !== placeholderEpisode)
watch([episodeOpen, () => editingManagedAsset.value?.assetId], async ([open, id]) => {
  if (!open) return
  await syncManagedAssetEditorDialog(id)
})
const episodeNavigationBusy = computed(() => selectingEpisode.value || scriptImportCommitting.value ||
  assetImporting.value || savingStyle.value || voiceEdits.value.size > 0 || !!deletingProjectId.value ||
  !!deletingEpisodeId.value || !!currentTextRun.value?.cancelRequested)
const canEditSharedProject = computed(() => episodeOpen.value)
type EpisodeSummary = Pick<PreviewEpisode, 'id' | 'number' | 'title' | 'stage' | 'confirmed' | 'outlineConfirmed' | 'progressOverride' | 'assetExtractionReady' | 'hasScript' | 'hasStoryboard' | 'cardCount'> &
  { progress?: PreviewEpisode['progress']; revision?: number }
type ProjectSummary = Omit<PreviewProject, 'assets' | 'episodes'> & { assets?: PreviewAsset[]; episodes: EpisodeSummary[]; assetsDigest?: string }
type SavedChanges = { project: ProjectSummary; episodes: PreviewEpisode[]; revision: number; sequence: number; assetsDigest?: string }
type Draft = ScriptVideoDraft<PreviewProject>
type Writer = Pick<Draft, 'clientId' | 'sequence' | 'sending'>
const writers = new Map<string, Writer>()
const diskQueues = new Map<string, Promise<void>>()
const draftTimers = new Map<string, ReturnType<typeof setTimeout>>()
const timersForRetry = new Map<string, ReturnType<typeof setTimeout>>()
const sharedLoaded = new Map<string, number>()
const projectAssetsDigests = new Map<string, string>()
let draftAccount = ''
let tabId = ''
let canSend = true
let textDrafts: ReturnType<typeof openScriptVideoTextDrafts> | undefined
let draftReadFailed = false
const textVersions = new Map<string, number>()
const unprotectedText = new Set<string>()
function recordTextEdit(field: 'script' | 'title', value: string) {
  const id = currentProject.value.id
  pendingEdits.value.add(id)
  locallySaved.value.delete(id)
  delete saveErrors.value[id]
  textVersions.set(id, (textVersions.get(id) ?? 0) + 1)
  try {
    if (!textDrafts) throw new Error('临时草稿不可用')
    textDrafts.write(id, currentEpisode.value.id, field, value)
    unprotectedText.delete(id)
  } catch {
    unprotectedText.add(id)
    saveErrors.value[id] = '临时草稿保存失败，请勿刷新'
  }
}
function warnBeforeLosingText(event: BeforeUnloadEvent) {
  for (const id of unprotectedText) {
    if (!pendingEdits.value.has(id) || locallySaved.value.has(id)) continue
    event.preventDefault()
    event.returnValue = true
    return
  }
}
async function restoreTextDrafts() {
  if (!textDrafts) return
  for (const row of textDrafts.rows()) {
    const project = localProject(row.projectId)
    if (!project) continue
    let episode = project.episodes.find(ep => ep.id === row.episodeId)
    // 目录摘要不含正文，加载详情后才能生成字段增量。
    if (!episode || episode._loaded === false) {
      await refreshProject(row.projectId, row.episodeId, undefined, true, 'snapshot')
      if (!alive) return
      episode = project.episodes.find(ep => ep.id === row.episodeId)
    }
    if (!episode || episode._loaded === false) throw new Error('未能恢复本机剧本，请重新加载')
    if (row.script !== undefined && episode.script !== row.script) {
      applyScriptText(episode, row.script)
      locallySaved.value.delete(row.projectId)
    }
    if (row.title !== undefined && episode.title !== row.title) {
      episode.title = row.title
      locallySaved.value.delete(row.projectId)
    }
    pendingEdits.value.add(row.projectId)
  }
}
function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) }
function localProject(id: string) { return projects.value.find(project => project.id === id) }
function writer(id: string): Writer {
  if (!writers.has(id)) writers.set(id, { clientId: previewId('editor'), sequence: 0 })
  return writers.get(id)!
}
function changesSince(base: PreviewProject, local: PreviewProject) {
  return diffScriptVideoChanges(base, local, { loadedEpisodeIds: local.episodes.filter(ep => ep._loaded !== false).map(ep => ep.id) })
}
function materialize(summary: ProjectSummary, bodies: PreviewEpisode[], old?: PreviewProject): PreviewProject {
  const byId = new Map(bodies.map(ep => [ep.id, ep]))
  const bodyRevisions = new Map(summary.episodes.map(ep => [ep.id, ep.revision ?? summary.revision]))
  const previous = new Map(old?.episodes.map(ep => [ep.id, ep]))
  // A detail GET and a PATCH can finish on either side of the shared summary.
  // Advance directory metadata and individual bodies independently.
  const staleSummary = !!old && summary.revision < (sharedLoaded.get(summary.id) ?? -1)
  const directory = staleSummary ? old! : summary
  if (!staleSummary) sharedLoaded.set(summary.id, summary.revision)
  const episodes = directory.episodes.map(row => {
    const body = byId.get(row.id), prior = previous.get(row.id)
    const bodyRevision = bodyRevisions.get(row.id) ?? -1
    if (body && bodyRevision >= (prior?._episodeRevision ?? -1)) {
      return { ...body, _loaded: true, _episodeRevision: bodyRevision }
    }
    if (prior && prior._loaded !== false) return staleSummary || bodyRevision < (prior._episodeRevision ?? -1)
      ? prior : { ...prior, ...row }
    return { ...placeholderEpisode, ...row, _loaded: false }
  })
  const { assetsDigest: _ignoredDigest, ...directoryWithoutDigest } = directory as ProjectSummary
  const assetPackage = directoryWithoutDigest.assetPackage ?? (directoryWithoutDigest.assets ? undefined : old?.assetPackage)
  return {
    ...directoryWithoutDigest,
    ...(assetPackage !== undefined ? { assetPackage } : {}),
    revision: Math.max(summary.revision, old?.revision ?? -1),
    assets: directoryWithoutDigest.assets ?? old?.assets ?? [],
    episodes,
  }
}
function sameProjectSnapshotQuick(previous: PreviewProject, remote: PreviewProject): boolean {
  if (previous.revision !== remote.revision || previous.title !== remote.title || previous.episodeId !== remote.episodeId) return false
  if (previous.assets.length !== remote.assets.length || previous.episodes.length !== remote.episodes.length) return false
  for (let i = 0; i < previous.episodes.length; i++) {
    const a = previous.episodes[i]!, b = remote.episodes[i]!
    if (a.id !== b.id || a.number !== b.number || a._loaded !== b._loaded || a._episodeRevision !== b._episodeRevision ||
        a.title !== b.title || a.stage !== b.stage || a.cardCount !== b.cardCount ||
        a.confirmed !== b.confirmed || a.outlineConfirmed !== b.outlineConfirmed ||
        a.assetExtractionReady !== b.assetExtractionReady || a.hasScript !== b.hasScript ||
        a.hasStoryboard !== b.hasStoryboard || a.progressOverride !== b.progressOverride ||
        a.progress !== b.progress) return false
  }
  for (let i = 0; i < previous.assets.length; i++) {
    const a = previous.assets[i]!, b = remote.assets[i]!
    if (a.id !== b.id || a.name !== b.name || a.kind !== b.kind || a.isCrowd !== b.isCrowd || a.image !== b.image ||
        a.baseAssetId !== b.baseAssetId ||
        a.voiceMode !== b.voiceMode || a.voiceAudio?.url !== b.voiceAudio?.url ||
        a.assetIdentity !== b.assetIdentity || a.imageGenerationStatus !== b.imageGenerationStatus ||
        (a.aliases?.join('\x1f') ?? '') !== (b.aliases?.join('\x1f') ?? '') ||
        (a.sourceEpisodes?.length ?? 0) !== (b.sourceEpisodes?.length ?? 0)) return false
  }
  if (previous.settings?.defaultVideoResolution !== remote.settings?.defaultVideoResolution ||
      previous.settings?.defaultVideoAspectRatio !== remote.settings?.defaultVideoAspectRatio ||
      Boolean(previous.settings?.jimengDraftOnly) !== Boolean(remote.settings?.jimengDraftOnly) ||
      previous.settings?.videoPromptMode !== remote.settings?.videoPromptMode ||
      previous.settings?.stylePreset?.id !== remote.settings?.stylePreset?.id ||
      previous.settings?.stylePreset?.promptPrefix !== remote.settings?.stylePreset?.promptPrefix) return false
  return true
}

function acceptProject(remote: PreviewProject, submitted?: PreviewProject) {
  const local = localProject(remote.id), base = submitted ?? serverSnapshots.get(remote.id)
  const previousSnapshot = serverSnapshots.get(remote.id)
  if (!submitted && previousSnapshot && previousSnapshot.revision > remote.revision) return
  if (!submitted && local && previousSnapshot && sameProjectSnapshotQuick(previousSnapshot, remote)) {
    return
  }
  const actual = (previousSnapshot?.revision ?? -1) > remote.revision ? previousSnapshot! : remote
  let mergeBase = base, mergeRemote = actual
  const pending = !submitted && writers.get(remote.id)?.sending
  if (base && pending) {
    // A status refresh can see the write before its acknowledgement. Compare
    // both snapshots with that batch applied so a later undo stays an edit.
    try {
      const optimisticBase = applyScriptVideoChanges(base, pending.changes)
      mergeRemote = applyScriptVideoChanges(actual, pending.changes)
      mergeBase = optimisticBase
    } catch { /* A remote deletion can invalidate the pending batch. Merge the actual snapshots until the write is resolved. */ }
  }
  const installed = local && mergeBase ? mergeScriptVideoProject(mergeBase, copy(local), mergeRemote).project : copy(actual)
  serverSnapshots.set(remote.id, copy(actual))
  if (local) {
    for (const key of Object.keys(local)) if (!(key in installed)) Reflect.deleteProperty(local, key)
    for (const key of Object.keys(installed) as Array<keyof PreviewProject>) {
      if (key === 'assets' && Array.isArray(local.assets) && Array.isArray(installed.assets) &&
          local.assets.length === installed.assets.length &&
          local.assets.every((item, idx) => item.id === installed.assets[idx]!.id)) {
        for (let idx = 0; idx < installed.assets.length; idx++) {
          if (JSON.stringify(local.assets[idx]) !== JSON.stringify(installed.assets[idx])) {
            local.assets[idx] = installed.assets[idx]!
          }
        }
        continue
      }
      if (JSON.stringify(local[key]) !== JSON.stringify(installed[key])) {
        ;(local as Record<string, unknown>)[key] = installed[key]
      }
    }
  }
  else projects.value.push(installed)
}
function isRequestTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as { name?: unknown; message?: unknown }
  return err.name === 'TimeoutError'
    || (typeof err.message === 'string' && /signal timed out|timed out|timeout/i.test(err.message))
}
async function refreshProject(projectId: string, episodeId?: string, signal?: AbortSignal, withShared = true, view?: 'snapshot') {
  if (view === 'snapshot') signal = AbortSignal.any([signal ?? requestController.signal, AbortSignal.timeout(30_000)])
  const basePath = `/projects/${encodeURIComponent(projectId)}`
  const readShared = withShared || !sharedLoaded.has(projectId)
  if (readShared) void loadStylePresets({ minIntervalMs: 60_000 })
  const knownAssetsDigest = typeof projectAssetsDigests !== 'undefined' &&
    (serverSnapshots.get(projectId)?.assets?.length ?? 0) > 0
    ? projectAssetsDigests.get(projectId)
    : undefined
  const summaryPath = knownAssetsDigest
    ? `${basePath}?view=summary&includeAssetsDigest=1&assetsDigest=${encodeURIComponent(knownAssetsDigest)}`
    : `${basePath}?view=summary&includeAssetsDigest=1`
  const [summary, detail] = await Promise.all([
    readShared ? scriptVideoRequest<ProjectSummary>(summaryPath, 'GET', undefined, signal) : undefined,
    episodeId ? scriptVideoRequest<{ episode: PreviewEpisode; revision: number; episodeRevision: number }>(
      `${basePath}/episodes/${encodeURIComponent(episodeId)}${view ? '?view=' + view : ''}`, 'GET', undefined, signal) : undefined,
  ])
  if (!alive || signal?.aborted) return
  const base = serverSnapshots.get(projectId)
  if (summary) {
    if (typeof summary.assetsDigest === 'string') {
      projectAssetsDigests.set(projectId, summary.assetsDigest)
      delete summary.assetsDigest
    }
    acceptProject(materialize(summary, [], base))
  }
  const updated = serverSnapshots.get(projectId)
  if (detail && updated) {
    const index = updated.episodes.findIndex(ep => ep.id === episodeId)
    if (index >= 0 && detail.episodeRevision >= (updated.episodes[index]!._episodeRevision ?? -1)) {
      const next = { ...updated, revision: Math.max(detail.revision, updated.revision), episodes: updated.episodes.slice() }
      next.episodes[index] = { ...detail.episode, _loaded: true, _episodeRevision: detail.episodeRevision }
      acceptProject(next)
    }
  }
}
function persistDraft(id: string, dirty: boolean): Promise<void> {
  const project = localProject(id), base = serverSnapshots.get(id)
  if (!project || !base) return Promise.resolve()
  const version = textVersions.get(id)
  const record = dirty ? copy<Draft>({ account: draftAccount, tabId, projectId: id, ...writer(id), base, local: project }) : undefined
  const prior = diskQueues.get(id) ?? Promise.resolve()
  // 写盘期间可能又粘贴了新稿，旧事务不能确认或清除最新输入。
  const isLatest = (): boolean => alive && diskQueues.get(id) === next && textVersions.get(id) === version
  const next = prior.catch(() => {}).then(async () => {
    if (!alive) return
    try {
      // 读取失败时不要覆盖或删除尚未读到的旧草稿。
      if (!draftReadFailed) await writeScriptVideoDraft(draftAccount, tabId, id, record)
      else if (dirty) throw new Error('本机草稿读取失败')
      if (dirty && isLatest()) locallySaved.value.add(id)
    } finally {
      // 服务器已确认或用户撤回改动。即使 IndexedDB 不可用也要停止重放旧正文。
      if (!dirty && isLatest()) {
        locallySaved.value.delete(id)
        textDrafts?.clear(id)
      }
    }
  })
  diskQueues.set(id, next)
  return next
}
function writeStatus(id: string) {
  const project = localProject(id), base = serverSnapshots.get(id)
  if (!base || !project) return false
  const dirty = !!writer(id).sending || changesSince(base, project).length > 0
  if (dirty) pendingEdits.value.add(id)
  else pendingEdits.value.delete(id)
  return dirty
}
async function retrySave() {
  const id = currentProject.value.id
  if (!canSend && navigator.onLine) await reconnect()
  try {
    await saveProjectNow(id)
    if (alive && currentProject.value.id === id && !pendingEdits.value.has(id)) {
      toast.success(draftWarning.value ? '当前修改已同步，请检查本机草稿' : '项目已同步')
    }
  } catch (error: any) {
    toast.error(error.message)
  }
}
async function syncProject(projectId: string) {
  const state = writer(projectId)
  for (;;) {
    const project = localProject(projectId), base = serverSnapshots.get(projectId)
    if (!project || !base) return
    const changes = changesSince(base, project)
    if (!state.sending && !changes.length) break
    if (!state.sending) state.sending = { sequence: ++state.sequence, changes, submitted: copy(project) }
    const batch = state.sending
    pendingEdits.value.add(projectId)
    if (!canSend || !navigator.onLine) {
      try { await persistDraft(projectId, true) }
      catch { locallySaved.value.delete(projectId) }
      throw new Error(locallySaved.value.has(projectId) ? '已保存到本机，等待网络或原账号恢复后同步' : '未能写入本机草稿，请保持此页面打开')
    }
    // 在线时与 PATCH 并发落盘本机草稿，避免大项目 JSON 深拷贝与 IndexedDB 写入阻塞图片替换/上传保存响应
    const draftWrite = persistDraft(projectId, true).catch(() => { locallySaved.value.delete(projectId) })
    const knownAssetsDigest = base.assets.length > 0 ? projectAssetsDigests.get(projectId) : undefined
    const syncPayload = {
      clientId: state.clientId, sequence: batch.sequence, changes: batch.changes,
      expectedUser: draftAccount,
      loadedEpisodeIds: selectedProjectId.value === projectId && selectedEpisodeId.value ? [selectedEpisodeId.value] : [],
      ...(knownAssetsDigest ? { knownAssetsDigest } : {}),
    }
    const syncTimeoutMs = Math.min(120_000, Math.max(30_000, 30_000 + batch.changes.length * 4_000))
    const sendSyncBatch = () => scriptVideoRequest<SavedChanges>(
      `/projects/${projectId}/changes`, 'PATCH', syncPayload, AbortSignal.timeout(syncTimeoutMs),
    )
    const saved = await sendSyncBatch().catch(async error => {
      // PATCH /changes 按 (clientId, sequence) 幂等；若首次请求刚好在服务端写盘完成前后超时，
      // 自动用同一 sequence 重试一次以直接拿到服务端确认，避免误报 "signal timed out"。
      if (isRequestTimeoutError(error) && alive && navigator.onLine && canSend) {
        await new Promise(resolve => setTimeout(resolve, 1200))
        if (alive && navigator.onLine && canSend) {
          try {
            return await sendSyncBatch()
          } catch (retryError) {
            error = retryError
          }
        }
      }
      await draftWrite
      // A definite rejection has not consumed the write. Let a corrected edit replace
      // it. An ambiguous failure retains its exact sequence and payload for replay.
      if (error instanceof ScriptVideoRequestError && [400, 404, 409, 413, 422].includes(error.status)) {
        state.sending = undefined
        void persistDraft(projectId, true).catch(() => {})
      }
      if (error instanceof ScriptVideoRequestError && [401, 403].includes(error.status)) canSend = false
      if (isRequestTimeoutError(error)) {
        throw new Error('保存响应超时，数据正在后台同步，请稍后刷新确认')
      }
      throw error
    })
    if (saved.sequence !== batch.sequence) throw new Error('未收到本次保存确认，修改已保留')
    if (typeof saved.assetsDigest === 'string') projectAssetsDigests.set(projectId, saved.assetsDigest)
    const latest = serverSnapshots.get(projectId)
    acceptProject(materialize(saved.project, saved.episodes, latest), batch.submitted)
    state.sending = undefined
    delete saveErrors.value[projectId]
    // A newly mounted instance of this tab may already have edited the draft.
    // Leave the durable sequence for that instance to acknowledge idempotently.
    if (!alive) return
  }
  if (alive && (pendingEdits.value.has(projectId) || locallySaved.value.has(projectId))) {
    pendingEdits.value.delete(projectId)
    await persistDraft(projectId, false).catch(() => {})
  }
  delete saveErrors.value[projectId]
}
async function saveProjectNow(projectId = currentProject.value.id): Promise<void> {
  if (loadingProjects.value || projectId === 'loading' || projectId === deletingProjectId.value) return
  clearTimeout(draftTimers.get(projectId))
  draftTimers.delete(projectId)
  clearTimeout(saveTimers.get(projectId))
  clearTimeout(timersForRetry.get(projectId))
  const running = saveQueues.get(projectId)
  if (running) { await running; if (writeStatus(projectId)) await saveProjectNow(projectId); return }
  const queued = syncProject(projectId).catch(error => {
    saveErrors.value[projectId] = error instanceof ScriptVideoRequestError ? error.message :
      locallySaved.value.has(projectId) ? '已保存到本机，等待同步' : '同步失败，请保持此页面打开'
    if (alive && navigator.onLine && canSend && (!(error instanceof ScriptVideoRequestError) || error.status >= 500)) {
      timersForRetry.set(projectId, setTimeout(() => { void saveProjectNow(projectId).catch(() => {}) }, 6000))
    }
    throw error
  }).finally(() => { savingProjects.value.delete(projectId); saveQueues.delete(projectId) })
  savingProjects.value.add(projectId)
  saveQueues.set(projectId, queued)
  await queued
}
function syncProjectDraftState(projectId: string, scheduleServerSave = true) {
  if (loadingProjects.value || syncing.value || !alive || projectId === deletingProjectId.value) return
  const wasDirty = pendingEdits.value.has(projectId)
  if (!writeStatus(projectId)) {
    if (wasDirty) {
      delete saveErrors.value[projectId]
      void persistDraft(projectId, false).catch(() => {})
    }
    return
  }
  locallySaved.value.delete(projectId)
  void persistDraft(projectId, true).catch(() => {
    locallySaved.value.delete(projectId)
    saveErrors.value[projectId] = '本机草稿未写入，请保持此页面打开'
  })
  if (scheduleServerSave) {
    clearTimeout(saveTimers.get(projectId))
    saveTimers.set(projectId, setTimeout(() => { void saveProjectNow(projectId).catch(() => {}) }, 500))
  }
}

function flushPendingDraftTimers() {
  for (const [projectId, timer] of draftTimers) {
    clearTimeout(timer)
    draftTimers.delete(projectId)
    syncProjectDraftState(projectId, false)
  }
}

watch(projects, () => {
  if (loadingProjects.value || syncing.value || !alive) return
  const activeId = selectedProjectId.value
  const candidateIds = new Set<string>()
  if (activeId && projects.value.some(project => project.id === activeId)) candidateIds.add(activeId)
  for (const id of pendingEdits.value) candidateIds.add(id)
  for (const [id, state] of writers) if (state.sending) candidateIds.add(id)
  if (!candidateIds.size) for (const project of projects.value) candidateIds.add(project.id)
  for (const projectId of candidateIds) {
    if (projectId === deletingProjectId.value) continue
    clearTimeout(draftTimers.get(projectId))
    draftTimers.set(projectId, setTimeout(() => {
      draftTimers.delete(projectId)
      syncProjectDraftState(projectId, true)
    }, 350))
  }
}, { deep: true })
async function reconnect() {
  const account = await readSiteAccount()
  canSend = (account?.username ?? '') === draftAccount
  if (!canSend) return
  for (const id of pendingEdits.value) void saveProjectNow(id).catch(() => {})
}
async function persistBeforeNavigation(id = currentProject.value.id) {
  if (loadingProjects.value) return
  const wasDirty = pendingEdits.value.has(id)
  if (!writeStatus(id)) {
    if (wasDirty) await persistDraft(id, false)
    return
  }
  try { await persistDraft(id, true) }
  catch { await saveProjectNow(id); return }
  void saveProjectNow(id).catch(() => {})
}

const revisionRequester = computed(() => {
  const projectId = currentProject.value.id,
    episodeId = currentEpisode.value.id
  return async (card: PreviewCard, instruction: string) => {
    const owner = projects.value.find((item) => item.id === projectId)
    if (!owner || !isSelectedEpisode(projectId, episodeId)) throw new Error('请重新进入分集后再试')
    const run = beginTextRun(projectId, episodeId, 'revisions', card.id)
    if (!run) throw new Error('本集已有编排任务，请稍后重试')
    try {
      const completed = await submitTextRun(run, {
        cardId: card.id,
        instruction,
        sourcePrompt: card.prompt,
        combatEnabled: projectCombatEnabled.value,
        combatMode: projectCombatMode.value,
      })
      return completed.result as ScriptVideoRevisionCandidate
    } finally {
      finishTextRun(run)
    }
  }
})
watch(selectedProjectId, (value) => {
  try {
    if (value) localStorage.setItem('script-video-last-project', value)
    else localStorage.removeItem('script-video-last-project')
  } catch { /* Project selection still works with storage disabled. */ }
})
function keepViewPosition(withScroll = false) {
  if (restoringView || loadingProjects.value || selectingEpisode.value || !selectedProjectId.value ||
      selectedEpisodeId.value && !episodeOpen.value) return
  const position: ScriptVideoViewPosition = { projectId: selectedProjectId.value }
  if (episodeOpen.value) {
    Object.assign(position, { episodeId: selectedEpisodeId.value, stage: stage.value,
      cardId: selectedCard.value?.id, tab: editorTab.value })
    if (withScroll && workspace.value) position.scroll = captureScriptVideoScroll(workspace.value)
    else if (lastViewPosition?.projectId === position.projectId && lastViewPosition.episodeId === position.episodeId &&
        lastViewPosition.stage === position.stage && lastViewPosition.cardId === position.cardId && lastViewPosition.tab === position.tab) {
      position.scroll = lastViewPosition.scroll
    }
  }
  lastViewPosition = position
  writeScriptVideoViewPosition(position)
}
function saveViewOnPageHide() {
  flushPendingDraftTimers()
  keepViewPosition(true)
}
watch([selectedProjectId, selectedEpisodeId, selectingEpisode, stage, () => selectedCard.value?.id, editorTab],
  () => keepViewPosition(), { flush: 'post' })
const { revision: groupRevision, ensureLoaded: ensureGroupLoaded } = useActiveGroup()
const {
  crossProjectImageLibrary,
  crossProjectImageLibraryLoading,
  crossProjectImageLibraryError,
  loadCrossProjectImageLibrary,
} = useScriptVideoCrossProjectImages(groupRevision)
let pendingGroupReload = false
async function reloadForActiveGroup() {
  if (!alive) return
  if (loadingProjects.value) {
    pendingGroupReload = true
    return
  }
  pendingGroupReload = false
  void loadAssetExtractionTemplates()
  void loadStoryboardTemplates()
  void loadCombatTemplates()
  void loadSavedCustomStylePresets()
  void loadTextModelOptions()
  void loadVoiceGenerationOptions()
  assetImageModels.value = []
  assetReferenceImageModels.value = []
  try {
    const rows = await scriptVideoRequest<Pick<PreviewProject, 'id' | 'title' | 'revision'>[]>('/projects?view=summary')
    if (!alive) return
    const nextIds = new Set(rows.map(row => row.id))
    projects.value = projects.value.filter(project => nextIds.has(project.id))
    for (const row of rows) {
      if (!localProject(row.id)) acceptProject({ ...row, episodeId: '', assets: [], episodes: [] })
    }
    if (!nextIds.has(selectedProjectId.value)) {
      editingAssetId.value = ''
      dialog.value = null
      selectedProjectId.value = rows[0]?.id || ''
      selectedEpisodeId.value = ''
      episodeOpen.value = false
      if (selectedProjectId.value) {
        await refreshProject(selectedProjectId.value, undefined, undefined, true, 'snapshot')
        if (alive) await enterFirstEpisode()
      }
    }
  } catch { /* Keep current view if directory reload fails transiently. */ }
}
onMounted(async () => {
  const route = useRoute()
  const requestedProject = typeof route.query.project === 'string' ? route.query.project : undefined
  const requestedEpisode = typeof route.query.episode === 'string' ? route.query.episode : undefined
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  lastViewPosition = requestedProject
    ? { projectId: requestedProject, episodeId: requestedEpisode }
    : readScriptVideoViewPosition()
  window.addEventListener('pagehide', saveViewOnPageHide, true)
  window.addEventListener('beforeunload', warnBeforeLosingText)
  window.addEventListener('online', reconnect)
  await ensureGroupLoaded?.()
  if (!alive) return
  // 初始化分组也可能触发 revision，下面的目录请求已经使用当前分组。
  pendingGroupReload = false
  void loadStylePresets()
  void loadAssetExtractionTemplates()
  void loadStoryboardTemplates()
  void loadCombatTemplates()
  void loadSavedCustomStylePresets()
  void loadTextModelOptions()
  let resumeDraftSync = false
  try {
    const [identity, session, directory] = await Promise.all([
      readSiteAccount(), scriptVideoSession(), scriptVideoRequest<Pick<PreviewProject, 'id' | 'title' | 'revision'>[]>('/projects?view=summary')
        .then(rows => ({ rows, error: '', denied: false })).catch(error => ({
          rows: [] as Pick<PreviewProject, 'id' | 'title' | 'revision'>[], error: error.message || '项目目录加载失败',
          denied: error instanceof ScriptVideoRequestError && [401, 403].includes(error.status),
        })),
    ])
    if (!alive) return
    if (directory.denied) throw new Error(directory.error)
    tabId = session ?? previewId('tab')
    draftAccount = identity?.username ?? ''
    try {
      if (directory.error && !identity) {
        draftAccount = sessionStorage.getItem('script-video-draft-account') || ''
        canSend = false
      } else sessionStorage.setItem('script-video-draft-account', draftAccount)
    } catch { /* Tab identity is still isolated when storage is blocked. */ }
    try {
      textDrafts = openScriptVideoTextDrafts(sessionStorage, draftAccount, tabId)
    } catch {
      draftWarning.value = '临时草稿读取失败，请确认同步后再离开'
    }
    const drafts = await readScriptVideoDrafts<PreviewProject>(draftAccount, tabId).catch(() => {
      draftReadFailed = true
      draftWarning.value = '本机草稿读取失败，请勿覆盖原稿'
      return []
    })
    if (!alive) return
    syncing.value = true
    for (const draft of drafts) {
      if (!directory.error && !directory.rows.some(row => row.id === draft.projectId)) continue
      serverSnapshots.set(draft.projectId, draft.base)
      writers.set(draft.projectId, { clientId: draft.clientId, sequence: draft.sequence, sending: draft.sending })
      projects.value.push(draft.local)
      locallySaved.value.add(draft.projectId)
      pendingEdits.value.add(draft.projectId)
    }
    for (const row of directory.rows) {
      if (!localProject(row.id)) acceptProject({ ...row, episodeId: '', assets: [], episodes: [] })
    }
    if (!projects.value.length && directory.error) throw new Error(directory.error)
    let remembered = lastViewPosition?.projectId
    if (!remembered) {
      try { remembered = localStorage.getItem('script-video-last-project') || undefined } catch { /* Use the first project. */ }
    }
    selectedProjectId.value = projects.value.find(project => project.id === remembered)?.id || projects.value[0]?.id || ''
    await nextTick()
    syncing.value = false
    const project = currentProject.value
    const restorePosition = lastViewPosition?.projectId === project.id && (requestedEpisode || navigation?.type === 'reload')
      ? lastViewPosition
      : undefined
    if (project.id !== 'loading' && !directory.error) {
      const requestedEpisode = restorePosition?.episodeId
      try { await refreshProject(project.id, requestedEpisode, undefined, true, 'snapshot') }
      catch (error) {
        if (error instanceof ScriptVideoRequestError && error.status === 404 && requestedEpisode) await refreshProject(project.id)
        else if (!project.episodes.length) throw error
      }
    }
    let position = restorePosition
    // Apply the old saved selection on the first reload after an upgrade.
    if (!lastViewPosition && remembered === project.id && navigation?.type === 'reload') {
      position = { projectId: project.id, episodeId: project.episodeId }
    }
    if (position?.episodeId && project.episodes.some(episode => episode.id === position.episodeId)) {
      await selectEpisode(position.episodeId, position, true)
      if (episodeOpen.value) {
        const episodeId = position.episodeId
        const focusCard = selectedCard.value?.id
        const focusStage = stage.value
        requestAnimationFrame(() => {
          if (alive && workspace.value && selectedProjectId.value === project.id && selectedEpisodeId.value === episodeId &&
              selectedCard.value?.id === focusCard && stage.value === focusStage && position?.tab === editorTab.value &&
              (!position.stage || position.stage === focusStage) && (focusStage !== 'production' || position.cardId === focusCard)) {
            restoreScriptVideoScroll(workspace.value, position.scroll)
          }
        })
      }
    } else {
      await enterFirstEpisode()
    }
    if (!alive) return
    await restoreTextDrafts()
    resumeDraftSync = !directory.error && !pendingGroupReload
  } catch (error) {
    syncing.value = false
    loadError.value = error instanceof Error ? error.message : '项目加载失败'
  } finally {
    loadingProjects.value = false
    restoringView = false
    if (alive && episodeOpen.value) keepViewPosition()
    if (alive && pendingGroupReload) void reloadForActiveGroup()
  }
  // saveProjectNow 在加载期间会直接返回。等分集及本机最新输入都恢复后再补传。
  if (alive && resumeDraftSync && canSend && navigator.onLine) {
    for (const id of pendingEdits.value) void saveProjectNow(id).catch(() => {})
  }
})
watch(groupRevision, () => { void reloadForActiveGroup() })
function coverAsset(card: PreviewCard) {
  return (
    assets.value.find(
      (a) => card.assetIds.includes(a.id) && a.kind === 'scene',
    ) || assets.value.find((a) => a.kind !== 'audio' && card.assetIds.includes(a.id))
  )
}
function updateCard(card: PreviewCard, targetEpisode?: PreviewEpisode) {
  const episode = targetEpisode ?? currentEpisode.value
  const index = episode.cards.findIndex((c) => c.id === card.id)
  if (index < 0) return
  const previous = episode.cards[index]
  const { referenceFrameSettings: _snapshotSettings, ...content } = card
  const settings = previous.referenceFrameSettings
  const nextCard: PreviewCard = {
    ...content,
    ...(settings && { referenceFrameSettings: settings }),
    status: 'draft',
    version: previous.version + 1,
  }
  episode.cards[index] = nextCard
  const overridesChanged = JSON.stringify(previous.assetOverrides ?? null) !== JSON.stringify(nextCard.assetOverrides ?? null)
  const bindingsChanged = JSON.stringify(previous.assetBindingRequirements ?? null) !== JSON.stringify(nextCard.assetBindingRequirements ?? null)
  if ((overridesChanged || bindingsChanged) && !targetEpisode) {
    void saveProjectNow(currentProject.value.id).catch(error => {
      if (error instanceof Error && error.message) toast.error(error.message)
    })
  }
  if (episode.videoDurations?.[card.id] !== undefined) {
    const beforeDuration = extractScriptVideoPromptDuration(
      previous.finalPromptEdit?.text ?? previous.prompt,
      previous.duration,
    )
    const afterDuration = extractScriptVideoPromptDuration(
      nextCard.finalPromptEdit?.text ?? nextCard.prompt,
      nextCard.duration,
    )
    if (
      afterDuration !== undefined &&
      afterDuration !== beforeDuration &&
      afterDuration !== episode.videoDurations[card.id]
    ) {
      const durations = { ...episode.videoDurations }
      delete durations[card.id]
      episode.videoDurations = durations
    }
  }
}

const findReplace = useScriptVideoFindReplace({
  projectId: computed(() => currentProject.value.id),
  episodes: computed(() =>
    currentProject.value.episodes.map((ep) => ({
      id: ep.id,
      number: ep.number,
      title: ep.title,
      loaded: ep._loaded !== false,
      cards: ep.cards,
      production: ep.production,
      allowedAssetIds: ep.allowedAssetIds,
    })),
  ),
  activeEpisodeId: computed(() => currentEpisode.value.id),
  activeCardId: computed(() => selectedCard.value?.id || ''),
  assets: computed(() => assets.value),
  stylePreset: computed(() => currentProject.value.settings?.stylePreset),
  promptMode: computed(() => videoPromptMode.value),
  ensureAllEpisodesLoaded: async () => {
    const projectId = currentProject.value.id
    const pendingIds = currentProject.value.episodes
      .filter((ep) => ep._loaded === false)
      .map((ep) => ep.id)
    const concurrency = 3
    for (let i = 0; i < pendingIds.length; i += concurrency) {
      const batch = pendingIds.slice(i, i + concurrency)
      await Promise.all(
        batch.map((epId) =>
          refreshProject(projectId, epId, requestController.signal, false, 'snapshot'),
        ),
      )
    }
  },
  navigateToCard: async (episodeId, cardId) => {
    if (episodeId === currentEpisode.value.id) {
      selectedCardId.value = cardId
      editorTab.value = 'prompt'
      return
    }
    await selectEpisode(episodeId, { stage: 'production', cardId, tab: 'prompt' })
  },
  applyCardUpdates: async (updates, opts) => {
    const episodesById = new Map(currentProject.value.episodes.map((ep) => [ep.id, ep]))
    for (const item of updates) {
      const episode = episodesById.get(item.episodeId)
      if (episode) updateCard(item.card, episode)
    }
    if (opts?.saveNow) {
      await saveProjectNow(currentProject.value.id).catch((error) => {
        if (error instanceof Error && error.message) toast.error(error.message)
      })
    }
  },
})
function summarizeAIError(message: string) {
  const text = message.trim()
  if (/请确定[^\n：:]+的造型[：:]/u.test(text)) return '上次 AI 编排要求确认人物造型。'
  if (/台词无法在\s*\d+\s*秒内按自然语速完整说完/u.test(text) && /请确认处理方式/u.test(text)) {
    return '上次分镜因台词超时暂停。'
  }
  if (/(?:原稿预计|原文预计|预计时长)\s*[：:]?\s*\d+(?:\.\d+)?\s*秒/u.test(text) &&
      /请确认取舍[：:]\s*(?:[AＡ][.．、]\s*)?(?:按|采用|压到)\s*(?:约)?\s*\d+\s*秒/u.test(text)) {
    return '上次编排因时长确认暂停。'
  }
  const parts = text.split(/[；\n]/u).map(part => part.trim()).filter(Boolean)
  const reason = parts.length > 1 && parts[0].length < 20 && /失败|不完整|未完成|未通过/u.test(parts[0])
    ? parts[1] : parts[0]
  const first = (reason || 'AI 编排未完成').replace(/\s+/gu, ' ')
  return first.length > 60 ? first.slice(0, 59) + '…' : first
}
function storyboardProgressText(state?: AIProgress) {
  if (!state) return ''
  const { phase, completed, total, batchSize } = state.progress
  if (state.status === 'completed' || state.code === 'STALE' || state.code === 'STORYBOARD_SKILL_CHANGED') return ''
  if (state.status === 'canceled') {
    if (!state.resumable || !completed) return ''
    return total ? `已取消，已保存 ${completed}/${total} 段断点，可继续生成。` : `已取消，已保存 ${completed} 段断点，可继续生成。`
  }
  if (phase === 'extracting') return state.status === 'failed' ? '' : '正在提取本集资产…'
  if (phase === 'planning') return state.status === 'failed' ? '' : '正在规划本集分镜与素材…'
  const repairAttempts = batchSize
    ? state.progress.segmentRepairAttempts ?? state.progress.repairAttempts ?? 0
    : state.progress.repairAttempts ?? 0
  if (state.status === 'failed') {
    if (state.code === 'STORYBOARD_REPAIRS_EXHAUSTED') {
      if (!total) return completed ? `当前段自动修复已达 3 次，已保存 ${completed} 段。` : '当前段自动修复已达 3 次，任务已停止。请查看错误详情。'
      return batchSize === 1
        ? `当前段自动修复已达 3 次，已保存 ${completed}/${total} 段。`
        : '自动修复已达 3 次，任务已停止。请查看错误详情。'
    }
    if (phase === 'repairing') return `本轮修复已中断，已用 ${repairAttempts}/3 次。草稿已保存。`
    if (!completed) return ''
    return total ? `已保存 ${completed}/${total} 段草稿。` : `已保存 ${completed} 段草稿。`
  }
  if (!total) {
    const isMultiBatch = Boolean(batchSize && batchSize > 1)
    if (phase === 'repairing') {
      return isMultiBatch
        ? `正在修复第 ${completed + 1}–${completed + batchSize!} 段批次（第 ${repairAttempts}/3 次）${completed ? `，已保存 ${completed} 段` : ''}`
        : `正在修复第 ${completed + 1} 段（第 ${repairAttempts}/3 次）${completed ? `，已保存 ${completed} 段` : ''}`
    }
    if (phase === 'validating') return completed ? `正在校验整集（共 ${completed} 段）…` : '正在校验分镜…'
    if (phase === 'generating' || isCustomScriptVideoStoryboardMode(state.storyboardMode)) {
      if (isMultiBatch) {
        return completed
          ? `正在批量生成第 ${completed + 1}–${completed + batchSize!} 段，已保存 ${completed} 段…`
          : `正在批量生成第 1–${batchSize!} 段…`
      }
      return completed ? `正在逐段生成第 ${completed + 1} 段，已保存 ${completed} 段…` : '正在逐段生成第 1 段…'
    }
    return ''
  }
  if (phase === 'repairing') return `正在${batchSize === 1 ? '修复当前段' : '自动修复'}（第 ${repairAttempts}/3 次），整集共 ${total} 段`
  if (phase === 'validating' && batchSize && completed + batchSize < total)
    return `正在校验当前批次，已保存 ${completed}/${total} 段`
  if (phase === 'validating') return `正在校验整集，共 ${total} 段${repairAttempts ? `，${batchSize === 1 ? '当前段' : '已自动'}修复 ${repairAttempts}/3 次` : ''}`
  if (completed === total) return `${total} 段已生成，等待整集校验…`
  return `正在${batchSize ? '分批' : '整集'}生成，已保存 ${completed}/${total} 段`
}
function showProject(id: string, keepDialog = false) {
  selectedEpisodeId.value = ''
  selectedProjectId.value = id
  restoredStage.value = undefined
  editorTab.value = 'prompt'
  episodeAccessNotice.value = ''
  if (!keepDialog) dialog.value = null
}
async function selectProject(id: string) {
  if (episodeNavigationBusy.value ||
      !projects.value.some((project) => project.id === id)) return
  if (id === selectedProjectId.value) {
    if (!episodeOpen.value) await enterFirstEpisode()
    return
  }
  selectingEpisode.value = true
  try {
    await persistBeforeNavigation()
    showProject(id)
    await refreshProject(id, undefined, undefined, true, 'snapshot')
  } catch (error: any) {
    toast.error(error.name === 'TimeoutError' ? '读取项目超时，请重新选择项目。' : error.message)
    return
  } finally {
    selectingEpisode.value = false
  }
  if (alive && selectedProjectId.value === id) await enterFirstEpisode()
}

async function enterFirstEpisode() {
  const first = currentProject.value.episodes.reduce<PreviewEpisode | undefined>(
    (earliest, episode) => !earliest || episode.number < earliest.number ? episode : earliest,
    undefined,
  )
  if (alive && first) await selectEpisode(first.id)
}
async function moveEpisode(id: string, direction: -1 | 1) {
  const project = currentProject.value
  if (!project || reorderingEpisode.value || episodeNavigationBusy.value || !requireSharedProjectEdit()) return
  const index = project.episodes.findIndex(item => item.id === id)
  const targetIndex = index + direction
  if (index < 0 || targetIndex < 0 || targetIndex >= project.episodes.length) return
  const upperIndex = Math.min(index, targetIndex)
  const lowerIndex = Math.max(index, targetIndex)
  const upperEpisode = project.episodes[upperIndex]!
  const lowerEpisode = project.episodes[lowerIndex]!
  const smallNum = Math.min(upperEpisode.number, lowerEpisode.number)
  const largeNum = Math.max(upperEpisode.number, lowerEpisode.number)
  const nextOrder = project.episodes.map(item => item.id)
  nextOrder[upperIndex] = lowerEpisode.id
  nextOrder[lowerIndex] = upperEpisode.id
  const reorderChanges: ScriptVideoChange[] = []
  if (lowerEpisode.number !== smallNum) {
    reorderChanges.push({ target: 'episode', id: lowerEpisode.id, fields: { number: smallNum } })
  }
  if (upperEpisode.number !== largeNum) {
    reorderChanges.push({ target: 'episode', id: upperEpisode.id, fields: { number: largeNum } })
  }
  reorderChanges.push({ target: 'episode', order: nextOrder })
  reorderingEpisode.value = true
  try {
    await saveProjectNow(project.id)
    if (!alive) return
    if (!canSend || !navigator.onLine) throw new Error('请恢复连接后再调整分集顺序')
    const state = writer(project.id)
    const sequence = ++state.sequence
    const saved = await scriptVideoRequest<SavedChanges>(`/projects/${encodeURIComponent(project.id)}/changes`, 'PATCH', {
      clientId: `${state.clientId}-episode-reorder`,
      sequence,
      expectedUser: draftAccount,
      changes: reorderChanges,
      loadedEpisodeIds: selectedProjectId.value === project.id && selectedEpisodeId.value ? [selectedEpisodeId.value] : [],
    }, AbortSignal.timeout(30_000))
    if (!alive) return
    if (saved.sequence !== sequence) throw new Error('尚未收到分集排序确认，请重试')
    const latest = serverSnapshots.get(project.id)
    const updated = materialize(saved.project, saved.episodes, latest)
    acceptProject(updated)
  } catch (error: any) {
    toast.error(isRequestTimeoutError(error) ? '分集排序响应超时，请刷新页面确认' : (error?.message || '分集排序保存失败，请重试'))
  } finally {
    reorderingEpisode.value = false
  }
}
async function requestEpisodeDeletion(id: string) {
  const confirmation = episodeDeleteDialog.value
  const project = currentProject.value
  const episode = project.episodes.find(item => item.id === id)
  if (!confirmation || confirmation.open || episodeNavigationBusy.value || !episode) return
  pendingEpisodeDeletion.value = { projectId: project.id, id, label: `第${episode.number}集 · ${episode.title}` }
  episodeDeleteError.value = ''
  await nextTick()
  if (confirmation.isConnected && !confirmation.open) confirmation.showModal()
}
async function confirmEpisodeDeletion() {
  const pending = pendingEpisodeDeletion.value
  const project = currentProject.value
  if (!pending || pending.projectId !== project.id || episodeNavigationBusy.value) return
  deletingEpisodeId.value = pending.id
  episodeDeleteError.value = ''
  let nextEpisodeId: string | undefined
  try {
    await saveProjectNow(project.id)
    if (!alive) return
    if (!canSend || !navigator.onLine) throw new Error('请恢复连接后再删除分集')
    const state = writer(project.id)
    const sequence = ++state.sequence
    const saved = await scriptVideoRequest<SavedChanges>(`/projects/${encodeURIComponent(project.id)}/changes`, 'PATCH', {
      clientId: `${state.clientId}-episode-delete`, sequence, expectedUser: draftAccount,
      changes: [{ target: 'episode', id: pending.id, remove: true }],
    }, AbortSignal.timeout(30_000))
    if (!alive) return
    if (saved.sequence !== sequence || saved.project.episodes.some(item => item.id === pending.id)) {
      throw new Error('尚未收到分集删除确认，请重试')
    }
    const index = project.episodes.findIndex(item => item.id === pending.id)
    const latest = serverSnapshots.get(project.id)
    const updated = materialize(saved.project, saved.episodes, latest)
    if (!updated.episodes.some(item => item.id === pending.id)) {
      project.episodes = project.episodes.filter(item => item.id !== pending.id)
    }
    acceptProject(updated)
    const remainingJobs = (assetExtractionJobs.get(project.id) ?? []).filter(job =>
      !(job.episodeIds?.length === 1 && job.episodeIds[0] === pending.id),
    )
    if (remainingJobs.length) assetExtractionJobs.set(project.id, remainingJobs)
    else assetExtractionJobs.delete(project.id)
    if (selectedEpisodeId.value === pending.id && !project.episodes.some(item => item.id === pending.id)) {
      showProject(project.id)
      nextEpisodeId = (project.episodes[index] || project.episodes.at(-1))?.id
    }
    episodeDeleteDialog.value?.close()
    toast.success(`已删除「${pending.label}」`)
  } catch (error) {
    episodeDeleteError.value = error instanceof Error ? error.message : '分集删除失败，请重试'
  } finally {
    deletingEpisodeId.value = ''
  }
  if (nextEpisodeId && alive && selectedProjectId.value === project.id) await selectEpisode(nextEpisodeId)
}
async function deleteProject(projectId: string) {
  if (episodeNavigationBusy.value) return
  const project = projects.value.find((item) => item.id === projectId)
  if (!project) return
  if (project.episodes.some(episode => episode.busy || textRuns.value[`${projectId}/${episode.id}`]) ||
      assetExtractionJobs.get(projectId)?.some(job => job.status === 'running')) {
    toast.info('项目仍有任务正在运行，请完成后再删除')
    return
  }

  deletingProjectId.value = projectId
  const timer = saveTimers.get(projectId)
  if (timer) clearTimeout(timer)
  saveTimers.delete(projectId)
  try {
    await saveQueues.get(projectId)?.catch(() => {})
    await scriptVideoRequest(`/projects/${projectId}`, 'DELETE').catch((error) => {
      if (!(error instanceof ScriptVideoRequestError && error.status === 404)) throw error
    })
    const index = projects.value.findIndex((item) => item.id === projectId)
    projects.value = projects.value.filter((item) => item.id !== projectId)
    saveQueues.delete(projectId)
    writers.delete(projectId)
    await diskQueues.get(projectId)?.catch(() => {})
    await writeScriptVideoDraft(draftAccount, tabId, projectId).catch(() => {})
    textDrafts?.clear(projectId)
    textVersions.delete(projectId)
    unprotectedText.delete(projectId)
    serverSnapshots.delete(projectId)
    sharedLoaded.delete(projectId)
    diskQueues.delete(projectId)
    clearTimeout(timersForRetry.get(projectId))
    timersForRetry.delete(projectId)
    pendingEdits.value.delete(projectId)
    locallySaved.value.delete(projectId)
    delete saveErrors.value[projectId]
    project.assets.forEach(releaseAssetImage)
    if (selectedProjectId.value === projectId) {
      const next = projects.value[index] || projects.value.at(-1)
      showProject(next?.id || '')
      if (next) {
        await refreshProject(next.id).catch(() => toast.error('下一项目的目录读取失败，请重新选择项目'))
      }
    }
    toast.success(`已删除《${project.title}》`)
  } catch (error: any) {
    toast.error(error.message || '项目删除失败，请重试')
  } finally {
    deletingProjectId.value = ''
    if (projects.value.some((item) => item.id === projectId)) {
      void saveProjectNow(projectId).catch(() => {})
    }
  }
}
async function selectEpisode(id: string, position?: ScriptVideoViewPosition, alreadyFetched = false) {
  const projectId = currentProject.value.id
  if (episodeNavigationBusy.value || isSelectedEpisode(projectId, id) ||
      !currentProject.value.episodes.some((episode) => episode.id === id)) return
  selectingEpisode.value = true
  episodeAccessNotice.value = ''
  try {
    await persistBeforeNavigation(projectId)
    const cached = localProject(projectId)?.episodes.find(ep => ep.id === id)
    if (!cached || cached._loaded === false) {
      await refreshProject(projectId, id, requestController.signal, false, 'snapshot')
    } else if (!alreadyFetched && navigator.onLine && serverSnapshots.get(projectId)?.episodes.some(ep => ep.id === id)) {
      void refreshProject(projectId, id, requestController.signal, false, 'snapshot').catch(() => {})
    }
    if (!alive || selectedProjectId.value !== projectId || !localProject(projectId)?.episodes.some(ep => ep.id === id)) return
    selectedEpisodeId.value = id
    restoredStage.value = restoreScriptVideoStage(position?.stage, { hasStoryboard: hasStoryboard.value })
      ?? (currentEpisode.value.stage === 'production' && hasStoryboard.value ? 'production' : 'materials')
    const cardId = position?.cardId
    if (cardId && cards.value.some(card => card.id === cardId)) {
      selectedCardId.value = cardId
      editorTab.value = position?.tab ?? 'prompt'
    } else editorTab.value = 'prompt'
    dialog.value = null
    void restoreEpisodeAIJobs(projectId, id)
  } catch (error: any) {
    episodeAccessNotice.value = error.name === 'TimeoutError'
      ? '读取分集超时，请重新选择分集。' : error.message || '无法进入分集，请重试。'
    toast.error(episodeAccessNotice.value)
  } finally {
    selectingEpisode.value = false
  }
}
async function leaveEpisode() {
  if (episodeNavigationBusy.value) return
  selectingEpisode.value = true
  try {
    await persistBeforeNavigation()
    selectedEpisodeId.value = ''
    restoredStage.value = undefined
    editorTab.value = 'prompt'
    episodeAccessNotice.value = ''
    dialog.value = null
  } catch (error: any) {
    toast.error(error.message)
  } finally {
    selectingEpisode.value = false
  }
}
function navigateStage(next: Stage) {
  stage.value = next
}
function editAsset(id: string) {
  managedAssetChildDraft.value = undefined
  managedAssetMergeDraft.value = undefined
  if (typeof managedAssetCopyDraft !== 'undefined') managedAssetCopyDraft.value = undefined
  if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
  addingAliasForAssetId.value = ''
  aliasInputDraft.value = ''
  editingAssetId.value = id
  assetManageSearch.value = ''
  const targetAsset = assets.value.find(asset => asset.id === id)
  assetManageKind.value = targetAsset?.isCrowd ? 'crowd' : targetAsset?.kind || 'all'
  dialog.value = 'assets'
  if (typeof syncManagedAssetEditorDialog === 'function') void syncManagedAssetEditorDialog(id)
}
function openAssetDetail(id: string, event?: MouseEvent) {
  managedAssetChildDraft.value = undefined
  managedAssetMergeDraft.value = undefined
  if (typeof managedAssetCopyDraft !== 'undefined') managedAssetCopyDraft.value = undefined
  if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
  addingAliasForAssetId.value = ''
  aliasInputDraft.value = ''
  managedAssetReturnFocus = (event?.currentTarget as HTMLElement | null) ?? undefined
  editingAssetId.value = id
  const openedKind = assets.value.find(asset => asset.id === id)?.kind
  if (openedKind === 'character' || openedKind === 'creature') {
    if (typeof wakeVoicePoll === 'function') wakeVoicePoll()
    if (typeof loadVoiceGenerationOptions === 'function') void loadVoiceGenerationOptions()
  }
  if (typeof syncManagedAssetEditorDialog === 'function') void syncManagedAssetEditorDialog(id)
}
function selectManagedAsset(id: string, event: MouseEvent) {
  managedAssetChildDraft.value = undefined
  managedAssetMergeDraft.value = undefined
  if (typeof managedAssetCopyDraft !== 'undefined') managedAssetCopyDraft.value = undefined
  if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
  addingAliasForAssetId.value = ''
  aliasInputDraft.value = ''
  managedAssetReturnFocus = event.currentTarget as HTMLElement
  editingAssetId.value = id
  const selectedKind = assets.value.find(asset => asset.id === id)?.kind
  if (selectedKind === 'character' || selectedKind === 'creature') {
    if (typeof wakeVoicePoll === 'function') wakeVoicePoll()
    if (typeof loadVoiceGenerationOptions === 'function') void loadVoiceGenerationOptions()
  }
  if (typeof syncManagedAssetEditorDialog === 'function') void syncManagedAssetEditorDialog(id)
}
function onManagedAssetEditorClose(event?: Event) {
  if (event?.target && managedAssetEditor.value && event.target !== managedAssetEditor.value) return
  if (managedAssetEditor.value?.open) return
  managedAssetChildDraft.value = undefined
  managedAssetMergeDraft.value = undefined
  if (typeof managedAssetCopyDraft !== 'undefined') managedAssetCopyDraft.value = undefined
  if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
  addingAliasForAssetId.value = ''
  aliasInputDraft.value = ''
  editingAssetId.value = ''
  if (managedAssetReturnFocus?.isConnected) managedAssetReturnFocus.focus()
  managedAssetReturnFocus = undefined
}
function onManagedAssetEditorCancel(event: Event) {
  if (managedAssetChildDraft.value) {
    event.preventDefault()
    event.stopPropagation()
    cancelManagedAssetChild()
    return
  }
  if (managedAssetMergeDraft.value) {
    event.preventDefault()
    event.stopPropagation()
    cancelManagedAssetMerge()
    return
  }
  if (typeof managedAssetCopyDraft !== 'undefined' && managedAssetCopyDraft.value) {
    event.preventDefault()
    event.stopPropagation()
    if (typeof cancelManagedAssetCopy === 'function') cancelManagedAssetCopy()
  }
}
function requireSharedProjectEdit() {
  if (canEditSharedProject.value) return true
  toast.info('请先进入分集。')
  return false
}
async function loadAssetImageModels() {
  if (assetImageModelsLoading.value) return
  assetImageModelsLoading.value = true
  assetImageModelsError.value = ''
  try {
    const models = await galleryAssetAPI.models()
    assetImageModels.value = models.filter(option => option.kind === 'image').map(option => ({ ...option, key: `${option.configId}:${option.model}` }))
    if (!assetImageModels.value.some(option => option.key === assetImageModelKey.value)) assetImageModelKey.value = ''
  } catch (error) {
    assetImageModelsError.value = error instanceof Error ? error.message : '读取生图模型失败'
  } finally {
    assetImageModelsLoading.value = false
  }
}
async function loadAssetReferenceImageModels() {
  if (assetReferenceImageModelsLoading.value) return
  assetReferenceImageModelsLoading.value = true
  assetReferenceImageModelsError.value = ''
  try {
    const models = await scriptVideoRequest<ProjectModelOption[]>('/asset-image-models?mode=reference')
    assetReferenceImageModels.value = models.filter(option => option.kind === 'image').map(option => ({ ...option, key: `${option.configId}:${option.model}` }))
  } catch (error) {
    assetReferenceImageModelsError.value = error instanceof Error ? error.message : '读取垫图模型失败'
  } finally {
    assetReferenceImageModelsLoading.value = false
  }
}
const projectImageAssetsForPrimaryReference = computed(() =>
  assets.value
    .filter(item => item.kind !== 'audio' && !!item.image?.trim())
    .map(item => ({ id: item.id, name: item.name, kind: item.kind, image: item.image })),
)
function openAssetPrimaryReferenceDialog(asset: PreviewAsset, event: MouseEvent) {
  if (asset.kind === 'audio' || !requireSharedProjectEdit()) return
  void loadAssetReferenceImageModels()
  void assetPrimaryReferenceDialog.value?.open(
    { id: asset.id, name: asset.name, kind: asset.kind, image: asset.image, imagePrompt: asset.imagePrompt },
    event.currentTarget,
  )
}
async function submitAssetPrimaryReferenceImageGeneration(payload: PrimaryReferenceImageSubmitPayload) {
  if (assetPrimaryReferenceSubmitting.value || !requireSharedProjectEdit()) return
  const project = currentProject.value
  const projectId = project.id
  const target = project.assets.find(item => item.id === payload.assetId)
  if (!target || target.kind === 'audio') {
    toast.error('当前资产不存在，无法垫图生成')
    return
  }
  const key = `${projectId}/${target.id}`
  assetPrimaryReferenceSubmitting.value = true
  assetImageSubmissions.add(key)
  let startedCount = 0
  try {
    const res = await runPrimaryAssetReferenceGenerate({
      projectId,
      asset: target,
      payload,
      saveProjectNow,
      requestGenerate: body => scriptVideoRequest<{ started: string[] }>(`/projects/${encodeURIComponent(projectId)}/assets/generate`, 'POST', body),
    })
    startedCount = res.startedCount
    assetPrimaryReferenceDialog.value?.close()
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '提交主图垫图生成失败，请重试')
  } finally {
    assetPrimaryReferenceSubmitting.value = false
    if (alive && currentProject.value.id === projectId) {
      if (startedCount) {
        selectedAssetImages.value.delete(target.id)
        toast.success(`已为「${target.name}」提交主图垫图生成`)
      }
      await refreshProject(projectId).catch(() => {})
      requestActivityRefresh?.()
    }
    assetImageSubmissions.delete(key)
  }
}
function openAssetReferenceDialog(asset: PreviewAsset, event: MouseEvent) {
  if (asset.kind === 'audio' || !requireSharedProjectEdit()) return
  void loadAssetReferenceImageModels()
  const subject = projectAssetPackages.value.find(group => group.versions.some(version => version.assetId === asset.id))
  const subjectName = subject?.name || asset.name
  const usedLabels = new Set(subject ? subject.versions.map(({ label, asset: item }) => item.versionLabel ?? label) : [])
  let defaultVersionLabel = '垫图变体'
  for (let suffix = 2; usedLabels.has(defaultVersionLabel); suffix++) defaultVersionLabel = `垫图变体 ${suffix}`
  const defaultChildName = uniqueName(`${subjectName}-${defaultVersionLabel}`)
  const linkedBaseImage = asset.baseAssetId ? assets.value.find(item => item.id === asset.baseAssetId)?.image : undefined
  void assetReferenceDialog.value?.open(
    {
      id: asset.id,
      name: asset.name,
      kind: asset.kind,
      image: asset.image || linkedBaseImage,
      imagePrompt: asset.imagePrompt,
      subjectName,
      defaultVersionLabel,
      defaultChildName,
      presets: managedAssetVariantPresets[asset.kind] ?? [],
    },
    event.currentTarget,
  )
}
async function submitAssetReferenceImageGeneration(payload: ReferenceImageSubmitPayload) {
  if (assetReferenceSubmitting.value || !requireSharedProjectEdit()) return
  const project = currentProject.value
  const projectId = project.id
  const sourceAsset = project.assets.find(item => item.id === payload.sourceAssetId)
  if (!sourceAsset || sourceAsset.kind === 'audio') {
    toast.error('原资产不存在，无法创建子资产')
    return
  }
  const versionLabel = payload.versionLabel.trim()
  const rawName = payload.childName.trim()
  if (!versionLabel || versionLabel.length > 180 || !rawName || rawName.length > 180) {
    toast.error('请填写有效的子资产版本名称与完整名称')
    return
  }
  const subject = projectAssetPackages.value.find(group => group.versions.some(version => version.assetId === sourceAsset.id))
  const primary = subject ? managedAssetPrimary(subject).asset : sourceAsset
  const subjectName = subject?.name || sourceAsset.name
  const subjectId = subject
    ? (subject.id.length <= 180 ? subject.id : previewId('asset-subject'))
    : (sourceAsset.subjectId || previewId('asset-subject'))

  const previousSubjectIds: Array<{ asset: PreviewAsset; subjectId: string | undefined }> = []
  if (subject && subjectId !== subject.id) {
    for (const version of subject.versions) {
      previousSubjectIds.push({ asset: version.asset, subjectId: version.asset.subjectId })
      version.asset.subjectId = subjectId
    }
  } else if (subject && !primary.subjectId && !primary.assetIdentity) {
    previousSubjectIds.push({ asset: primary, subjectId: primary.subjectId })
    primary.subjectId = subjectId
  } else if (!subject && !sourceAsset.subjectId) {
    previousSubjectIds.push({ asset: sourceAsset, subjectId: sourceAsset.subjectId })
    sourceAsset.subjectId = subjectId
  }

  const primaryRefUrl = payload.referenceImages[0]?.trim()
  const matchedRefAsset = primaryRefUrl
    ? (sourceAsset.image?.trim() === primaryRefUrl
        ? sourceAsset
        : project.assets.find(item => item.kind !== 'audio' && item.image?.trim() === primaryRefUrl))
    : undefined
  const linkedBaseAssetId = matchedRefAsset?.id || (sourceAsset.image?.trim() ? sourceAsset.id : sourceAsset.baseAssetId)

  const childId = previewId('asset')
  const childAsset: PreviewAsset = {
    id: childId,
    name: uniqueName(rawName),
    kind: sourceAsset.kind,
    subjectId,
    versionLabel,
    image: '',
    assetIdentity: `${subjectName}｜${versionLabel}`,
    ...(linkedBaseAssetId && { baseAssetId: linkedBaseAssetId }),
    imagePrompt: payload.prompt,
    ...inheritPrimaryAssetVoiceFields(primary),
  }
  const key = `${projectId}/${childId}`
  assetReferenceSubmitting.value = true
  assetImageSubmissions.add(key)
  project.assets.push(childAsset)
  let persistedChild = false
  let startedCount = 0
  try {
    await saveProjectNow(projectId)
    persistedChild = true
    const result = await scriptVideoRequest<{ started: string[] }>(
      `/projects/${encodeURIComponent(projectId)}/assets/generate`,
      'POST',
      {
        assetIds: [childId],
        referenceImages: payload.referenceImages,
        prompt: payload.prompt,
        ...(payload.configId && payload.model ? { configId: payload.configId, model: payload.model } : {}),
      },
    )
    startedCount = result.started.length
    if (!startedCount) {
      throw new Error('未能启动子资产垫图生成，请重试')
    }
    assetReferenceDialog.value?.close()
    assetManageSearch.value = ''
    editingAssetId.value = childId
  } catch (error) {
    const idx = project.assets.findIndex(item => item.id === childId)
    if (idx !== -1) project.assets.splice(idx, 1)
    for (const entry of previousSubjectIds) entry.asset.subjectId = entry.subjectId
    if (persistedChild) {
      await saveProjectNow(projectId).catch(() => {})
    }
    toast.error(error instanceof Error ? error.message : '提交垫图生成失败，请重试')
  } finally {
    assetReferenceSubmitting.value = false
    if (alive && currentProject.value.id === projectId) {
      if (startedCount) {
        selectedAssetImages.value.delete(childId)
        toast.success(`已新建子资产「${childAsset.name}」并提交垫图生成`)
      }
      await refreshProject(projectId).catch(() => {})
      requestActivityRefresh?.()
    }
    assetImageSubmissions.delete(key)
  }
}
function assetImageRunning(asset: PreviewAsset) {
  return asset.imageStatus === 'generating' || assetImageSubmissions.has(`${currentProject.value.id}/${asset.id}`)
}
function preparingMidjourneyPrompt(asset: PreviewAsset) {
  return midjourneyPromptRequests.has(`${currentProject.value.id}/${asset.id}`)
}
function canGenerateAssetImage(asset: PreviewAsset) {
  return asset.kind !== 'audio' && !!asset.imagePrompt?.trim() && !assetImageRunning(asset) &&
    !replacingImages.value.has(asset.id) && !preparingMidjourneyPrompt(asset)
}
function canRetryAssetImageDelivery(asset: PreviewAsset) {
  return asset.kind !== 'audio' && asset.imageStatus === 'delivery_pending' && !!asset.imageTaskId
}
function needsAssetImagePrompt(asset: PreviewAsset) {
  return asset.kind !== 'audio' && asset.imageStatus === 'pending' && !!asset.sourceEpisodes?.length &&
    !asset.image && !asset.imagePrompt?.trim()
}
function assetImageStatusLabel(asset: PreviewAsset) {
  if (replacingImages.value.has(asset.id)) return '替换中…'
  if (asset.imageStatus === 'delivery_pending') return assetImageRunning(asset) ? '正在取回' : '已生成，待取回'
  if (assetImageRunning(asset)) return assetImageSaving(asset) ? '已生成，等待保存' : '生成中'
  if (asset.imageStatus === 'failed') return '生成失败'
  if (needsAssetImagePrompt(asset)) return '待补提示词'
  return asset.image ? '图片已就绪' : '待生成'
}
async function prepareMidjourneyAssetPrompt(asset: PreviewAsset) {
  const { id, name, imagePrompt } = asset
  if (asset.kind !== 'scene' || !canGenerateAssetImage(asset) || !requireSharedProjectEdit()) return

  const projectId = currentProject.value.id
  const key = `${projectId}/${id}`
  const currentTarget = () => {
    if (!alive || currentProject.value.id !== projectId || editingAssetId.value !== id || managedAssetChildDraft.value) return
    const current = currentProject.value.assets.find(item => item.id === id)
    if (current?.kind === 'scene' && current.name === name && current.imagePrompt === imagePrompt &&
      !assetImageRunning(current) && !replacingImages.value.has(id)) return current
  }
  midjourneyPromptRequests.add(key)
  try {
    await saveProjectNow(projectId)
    if (!currentTarget()) return
    const { prompt } = await scriptVideoRequest<{ prompt: string }>(
      `/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(id)}/midjourney-prompt`, 'POST',
    )
    const current = currentTarget()
    if (current) current.imagePrompt = prompt
  } catch (error) {
    if (currentTarget()) toast.error(error instanceof Error ? error.message : '整理 MJ 提示词失败')
  } finally {
    midjourneyPromptRequests.delete(key)
  }
}
async function requestAssetImageGeneration(asset: PreviewAsset, event: MouseEvent, mode?: 'midjourney') {
  if (asset.imagePrompt?.trim()) return generateAssetImages([asset], mode)

  const row = (event.currentTarget as HTMLElement).closest('.vp-asset-edit-row')
  editingAssetImagePromptId.value = asset.id
  await nextTick()
  row?.querySelector<HTMLTextAreaElement>('.vp-asset-image-prompt textarea')?.focus()
}
async function generateAssetImages(targets: PreviewAsset[], mode?: 'midjourney', missingOnly = false) {
  if (!requireSharedProjectEdit()) return
  const assetIds = targets.filter(canGenerateAssetImage).map(asset => asset.id)
  if (!assetIds.length) return
  const projectId = currentProject.value.id
  const selection = mode ? undefined : assetImageModels.value.find(option => option.key === assetImageModelKey.value)
  const keys = assetIds.map(id => `${projectId}/${id}`)
  const started: string[] = []
  const skippedMissingBase: string[] = []
  keys.forEach(key => assetImageSubmissions.add(key))
  try {
    await saveProjectNow(projectId)
    const path = `/projects/${encodeURIComponent(projectId)}/assets/generate`
    for (let index = 0; index < assetIds.length; index += 1000) {
      const result = await scriptVideoRequest<{ started: string[]; skippedMissingBase?: string[] }>(path, 'POST', {
        assetIds: assetIds.slice(index, index + 1000),
        ...(missingOnly && { missingOnly: true }),
        ...(mode ? { mode } : { configId: selection?.configId, model: selection?.model }),
      })
      started.push(...result.started)
      if (result.skippedMissingBase?.length) skippedMissingBase.push(...result.skippedMissingBase)
    }
    if (!started.length) toast.info('所选图片已在生成，请查看进度')
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '提交图片生成失败，请重试')
  } finally {
    if (alive && currentProject.value.id === projectId) {
      started.forEach(id => selectedAssetImages.value.delete(id))
      await refreshProject(projectId).catch(() => {})
      requestActivityRefresh?.()
      if (started.length && skippedMissingBase.length) {
        toast.success(`已提交 ${started.length} 项生图任务；另有 ${skippedMissingBase.length} 项等待关联底图生成后再试`)
      } else if (started.length) {
        toast.success(`已提交 ${started.length} 项生图任务`)
      }
    }
    keys.forEach(key => assetImageSubmissions.delete(key))
  }
}
async function retryAssetImageDelivery(asset: PreviewAsset) {
  if (!canRetryAssetImageDelivery(asset) || assetImageRunning(asset) || replacingImages.value.has(asset.id) || !requireSharedProjectEdit()) return
  const projectId = currentProject.value.id
  const assetId = asset.id
  const key = `${projectId}/${assetId}`
  assetImageSubmissions.add(key)
  try {
    await scriptVideoRequest<{ taskId: number }>(`/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/recover-image`, 'POST')
    if (alive && currentProject.value.id === projectId) {
      selectedAssetImages.value.delete(assetId)
      await refreshProject(projectId).catch(() => {})
      // Poll until background image download & asset writeback settles so the image attaches directly to the asset
      for (let attempt = 0; attempt < 25 && alive && currentProject.value.id === projectId; attempt++) {
        const latest = assets.value.find(item => item.id === assetId)
        if (!latest || latest.imageStatus !== 'generating') break
        await new Promise(resolve => setTimeout(resolve, 1200))
        await refreshProject(projectId).catch(() => {})
      }
      const settled = assets.value.find(item => item.id === assetId)
      if (settled?.imageStatus === 'completed' && settled.image) {
        toast.success('原图已取回并保存到资产')
      } else if (settled?.imageStatus === 'delivery_pending' || settled?.imageStatus === 'failed') {
        toast.error(settled.imageError || '原图拉取失败，链接可能已失效，请点击「重新生成图片」')
      } else {
        toast.success('正在后台取回原图，完成后将自动保存到资产')
      }
    }
  } catch (error) {
    if (alive && currentProject.value.id === projectId) toast.error(error instanceof Error ? error.message : '暂时无法取回原图')
  } finally {
    if (alive && currentProject.value.id === projectId) {
      await refreshProject(projectId).catch(() => {})
      requestActivityRefresh?.()
    }
    assetImageSubmissions.delete(key)
  }
}
function openProjectDialog() {
  newProjectTitle.value = ''
  newProjectStyle.value = { ...(stylePresets.value.find(preset => preset.id === SCRIPT_VIDEO_DEFAULT_STYLE_ID) ?? getScriptVideoStylePreset(SCRIPT_VIDEO_DEFAULT_STYLE_ID)!) }
  if (typeof newProjectCustomStylesDraft !== 'undefined') newProjectCustomStylesDraft.value = {}
  dialog.value = 'project'
  void loadStylePresets()
  if (typeof loadSavedCustomStylePresets === 'function') void loadSavedCustomStylePresets()
}
function openStyleDialog() {
  if (!requireSharedProjectEdit()) return
  styleProjectId.value = currentProject.value.id
  const settings = currentProject.value.settings
  const active = { ...(settings?.stylePreset || stylePresets.value.find(preset => preset.id === SCRIPT_VIDEO_DEFAULT_STYLE_ID) || stylePresets.value[0]!) }
  projectCustomStylesBaseline = { ...settings?.customStylePresets }
  projectCustomStylesDraft.value = { ...projectCustomStylesBaseline }
  const globalIds = new Set(stylePresets.value.map(p => p.id))
  if (active.id === 'custom') active.id = `custom-${createScriptVideoUuid()}`
  if (active.id.startsWith('custom-') && !globalIds.has(active.id)) projectCustomStylesDraft.value[active.id] ??= active
  projectStyleDraft.value = active
  projectStyleBaseline = { ...projectStyleDraft.value }
  dialog.value = 'style'
  void loadStylePresets()
  if (typeof loadSavedCustomStylePresets === 'function') void loadSavedCustomStylePresets()
}
async function saveProjectStyle() {
  if (!validProjectStyle.value || savingStyle.value || !requireSharedProjectEdit()) return
  const project = projects.value.find(item => item.id === styleProjectId.value)
  if (!project) return
  savingStyle.value = true
  const previousSettings = project.settings
  const existing = previousSettings?.customStylePresets
  const customStylePresets = { ...existing }
  for (const id of Object.keys(projectCustomStylesBaseline)) {
    if (!Object.hasOwn(projectCustomStylesDraft.value, id)) delete customStylePresets[id]
  }
  for (const [id, draft] of Object.entries(projectCustomStylesDraft.value)) {
    if (!sameStylePreset(draft, projectCustomStylesBaseline[id])) {
      customStylePresets[id] = { ...draft, name: draft.name.trim() }
    }
  }
  const selected = projectStyleDraft.value
  const reusable = typeof savedCustomStylePresets !== 'undefined'
    ? savedCustomStylePresets.value.find(preset => preset.id === selected.id)
    : undefined
  if (selected.id.startsWith('custom-') && !customStylePresets[selected.id] && reusable) {
    customStylePresets[selected.id] = { ...selected, name: selected.name.trim() }
  }
  const isGlobalPreset = stylePresets.value.some(preset => preset.id === selected.id)
  const style = customStylePresets[selected.id] ??
    (isGlobalPreset ? { ...selected } : selected.id.startsWith('custom-') ? { ...(project.settings?.stylePreset || stylePresets.value[0]!) } : { ...selected })
  project.settings = {
    ...project.settings, stylePreset: style,
    ...((existing || Object.keys(customStylePresets).length > 0) && { customStylePresets }),
  }
  try {
    await saveProjectNow(project.id)
    dialog.value = null
    if (typeof loadSavedCustomStylePresets === 'function') void loadSavedCustomStylePresets()
    toast.success('项目风格已保存，视频提示词前缀已同步')
  } catch (error: any) {
    if (error instanceof ScriptVideoRequestError && error.code === 'STYLE_PRESET_CHANGED') {
      project.settings = { ...project.settings, stylePreset: previousSettings?.stylePreset, customStylePresets: existing }
      await refreshProject(project.id).catch(() => {})
    }
    toast.error(error.message || '风格保存失败，请重试')
  } finally {
    savingStyle.value = false
  }
}
async function createProject() {
  if (!newProjectTitle.value.trim() || !validNewProjectStyle.value || creatingProject.value) return
  creatingProject.value = true
  try {
    const selectedStyle = { ...newProjectStyle.value, name: newProjectStyle.value.name.trim() }
    const project = await scriptVideoRequest<PreviewProject>(
      '/projects',
      'POST',
      { title: newProjectTitle.value.trim(), stylePreset: selectedStyle },
    )
    acceptProject(materialize(project, project.episodes))
    if (selectedStyle.id.startsWith('custom-')) void loadSavedCustomStylePresets()
    await selectProject(project.id)
    toast.success('项目已创建，可以导入单集或多集剧本开始制作')
  } catch (error: any) {
    toast.error(error.message)
  } finally {
    creatingProject.value = false
  }
}
async function cancelAssetImages(assetIds?: string[]) {
  if (cancelingAssetImages.value || !requireSharedProjectEdit()) return
  const projectId = currentProject.value.id
  if (!projectId || projectId === 'loading') return
  cancelingAssetImages.value = true
  try {
    const result = await scriptVideoRequest<{ canceled: string[] }>(
      `/projects/${encodeURIComponent(projectId)}/assets/generate/cancel`,
      'POST',
      assetIds?.length ? { assetIds } : {},
    )
    if (alive && currentProject.value.id === projectId) {
      await refreshProject(projectId).catch(() => {})
      requestActivityRefresh?.()
      if (result.canceled.length) {
        toast.info(assetIds?.length === 1 ? '已取消该资产出图' : `已取消 ${result.canceled.length} 项资产出图`)
      } else {
        toast.info('当前没有正在生成的资产图片')
      }
    }
  } catch (error) {
    if (alive) toast.error(error instanceof Error ? error.message : '取消生图失败，请重试')
  } finally {
    cancelingAssetImages.value = false
  }
}
async function exportProjectAssets() {
  const project = currentProject.value
  if (!project || project.id === 'loading' || exportingAssets.value) return
  if (!project.assets.length) {
    toast.info('当前项目还没有资产可导出')
    return
  }
  exportingAssets.value = true
  try {
    await saveProjectNow(project.id).catch(() => {})
    const { token, count, skipped } = await scriptVideoRequest<{ token: string; count: number; skipped: number }>(
      `/projects/${encodeURIComponent(project.id)}/assets/export`,
      'POST',
    )
    if (!alive) return
    const anchor = document.createElement('a')
    anchor.href = `/api/v1/script-video/projects/${encodeURIComponent(project.id)}/assets/export/${encodeURIComponent(token)}`
    anchor.download = ''
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    toast.success(skipped > 0
      ? `已开始导出 ${count} 个资产文件（${skipped} 项未出图已跳过）`
      : `已开始导出 ${count} 个资产文件`)
  } catch (error) {
    if (alive) toast.error(error instanceof Error ? error.message : '资产导出失败，请重试')
  } finally {
    exportingAssets.value = false
  }
}
async function addEpisode() {
  if (episodeNavigationBusy.value) return
  const project = currentProject.value
  const number =
    Math.max(
      ...project.episodes.map((episode) => episode.number),
      0,
    ) + 1
  const episode = makeEpisode('未命名分集', number)
  project.episodes.push(episode)
  await selectEpisode(episode.id)
}
function setVideoModel(selection: {
  key: string
  label: string
  minDuration: number
  maxDuration: number
  wholeSeconds: boolean
  maxReferences: number | null
  maxTotalReferences: number | null
  maxAudioReferences: number | null
  maxAudioDuration: number
  configId?: number
  model?: string
  provider?: string
}) {
  if (selection.key !== videoModel.value) return
  const episode = currentEpisode.value
  const previousModel = episode.modelName
  const previousConfig = episode.modelConfigId
  const changedModel = !!previousModel && (previousModel !== selection.model ||
    (previousConfig != null && previousConfig !== selection.configId))
  if (episode.modelConfigId !== selection.configId) episode.modelConfigId = selection.configId
  if (episode.modelProvider !== selection.provider) episode.modelProvider = selection.provider
  if (episode.modelName !== selection.model) episode.modelName = selection.model
  if (episode.modelLabel !== selection.label) episode.modelLabel = selection.label
  if (episode.modelMinDuration !== selection.minDuration) episode.modelMinDuration = selection.minDuration
  if (episode.modelMaxDuration !== selection.maxDuration) episode.modelMaxDuration = selection.maxDuration
  if (episode.modelWholeSeconds !== selection.wholeSeconds) episode.modelWholeSeconds = selection.wholeSeconds
  if (episode.modelMaxReferences !== selection.maxReferences) episode.modelMaxReferences = selection.maxReferences
  if (episode.modelMaxTotalReferences !== selection.maxTotalReferences) episode.modelMaxTotalReferences = selection.maxTotalReferences
  if (episode.modelMaxAudioReferences !== selection.maxAudioReferences) episode.modelMaxAudioReferences = selection.maxAudioReferences
  if (episode.modelMaxAudioDuration !== selection.maxAudioDuration) episode.modelMaxAudioDuration = selection.maxAudioDuration
  const legacyResolution = normalizeScriptVideoResolution(episode.resolution)
  if (selection.model && !normalizeScriptVideoResolution(currentProject.value.settings?.defaultVideoResolution) &&
      (changedModel || !legacyResolution || !modelResolutions.value.includes(legacyResolution))) {
    const nextResolution = resolveScriptVideoResolution({ supported: modelResolutions.value })
    if (episode.resolution !== nextResolution) episode.resolution = nextResolution
  }
  const legacyAspectRatio = normalizeScriptVideoEpisodeAspectRatio(episode.aspectRatio)
  if (selection.model && !normalizeScriptVideoAspectRatio(currentProject.value.settings?.defaultVideoAspectRatio) &&
      !episode.aspectRatioOverride && (!legacyAspectRatio || !modelAspectRatios.value.includes(legacyAspectRatio))) {
    const nextRatio = modelAspectRatios.value.includes('16:9') ? '16:9' : modelAspectRatios.value[0] || '16:9'
    if (episode.aspectRatio !== nextRatio) episode.aspectRatio = nextRatio
  }
  videoSelectionPending.value = false
}
function beginTextRun(projectId: string, episodeId: string, action: TextAction, cardId?: string, jobId?: string) {
  const key = `${projectId}/${episodeId}`
  if (textRuns.value[key]) return undefined
  const run = reactive<TextRun>({ projectId, episodeId, action, cardId, jobId, cancelRequested: false, controller: new AbortController() })
  textRuns.value[key] = run
  delete aiErrors.value[episodeId]
  delete aiProgress.value[key]
  return run
}
function finishTextRun(run: TextRun) {
  const key = `${run.projectId}/${run.episodeId}`
  if (textRuns.value[key] === run) delete textRuns.value[key]
}
async function cancelTextGeneration() {
  const run = currentTextRun.value
  if (!run || run.cancelRequested) return
  run.cancelRequested = true
  await cancelReservedTextRun(run)
}
async function cancelReservedTextRun(run: TextRun) {
  if (!run.jobId) return
  try {
    const job = await scriptVideoRequest<ScriptVideoClientJob>(
      `/projects/${run.projectId}/jobs/${run.jobId}/cancel`,
      'POST',
    )
    if (job.status === 'canceled') {
      const key = `${run.projectId}/${run.episodeId}`
      if (job.resumable && (job.progress?.completed ?? 0) > 0) {
        aiProgress.value[key] = {
          status: 'canceled',
          progress: job.progress ?? { phase: 'generating', completed: 0, total: 0 },
          code: job.code,
          jobId: job.id,
          resumable: true,
          storyboardMode: job.storyboardMode,
        }
      }
      run.controller.abort()
      if (alive) {
        toast.info(
          job.resumable && (job.progress?.completed ?? 0) > 0
            ? `生成已暂停，已保存 ${job.progress!.completed} 段断点（可继续生成）`
            : '生成已取消，现有内容已保留',
        )
      }
    } else {
      run.cancelRequested = false
    }
  } catch (error) {
    run.cancelRequested = false
    if (alive) toast.error(error instanceof Error ? error.message : '取消生成失败，请重试')
  }
}
async function submitTextRun(run: TextRun, body: unknown) {
  try {
    await saveProjectNow(run.projectId)
  } catch (error) {
    if (!run.cancelRequested) throw error
  }
  if (run.cancelRequested) {
    if (alive) toast.info('生成已取消，现有内容已保留')
    throw new DOMException('生成已取消', 'AbortError')
  }
  requestController.signal.throwIfAborted()
  // Keep the reservation request open to obtain its job ID if cancellation is requested in flight.
  const job = await scriptVideoRequest<ScriptVideoClientJob>(
    `/projects/${run.projectId}/episodes/${run.episodeId}/${run.action}`,
    'POST',
    body,
  )
  run.jobId = job.id
  if (run.cancelRequested) await cancelReservedTextRun(run)
  return monitorTextRun(run, job)
}
async function monitorTextRun(run: TextRun, job: ScriptVideoClientJob) {
  const signal = AbortSignal.any([requestController.signal, run.controller.signal])
  return monitorAIJob(run.projectId, run.episodeId, job, signal)
}
async function monitorAIJob(projectId: string, episodeId: string, job: ScriptVideoClientJob, signal = requestController.signal) {
  const key = `${projectId}/${episodeId}`
  const update = (progress: ScriptVideoJobProgress, status: ScriptVideoClientJob['status'], current: ScriptVideoClientJob) => {
    aiProgress.value[key] = {
      status, progress, code: current.code, jobId: current.id,
      resumable: current.resumable, staleResult: current.staleResult,
      staleCardCount: current.staleCardCount, storyboardMode: current.storyboardMode,
    }
  }
  if (job.progress) update(job.progress, job.status, job)
  try {
    const completed = await waitScriptVideoJob(projectId, job.id, signal, update)
    if (job.action !== 'review' && job.action !== 'revisions') {
      await refreshProject(projectId, episodeId)
    }
    return completed
  } finally {
    const current = aiProgress.value[key]
    const keepState = current?.status === 'failed' || (current?.status === 'canceled' && !!current.resumable)
    if (current?.jobId === job.id && !keepState) {
      delete aiProgress.value[key]
    }
  }
}
async function restoreEpisodeAIJobs(projectId: string, episodeId: string, attachActive = true) {
  let jobs: ScriptVideoClientJob[]
  try {
    jobs = await scriptVideoRequest<ScriptVideoClientJob[]>(
      `/projects/${projectId}/jobs?episodeId=${encodeURIComponent(episodeId)}&view=restore`,
      'GET', undefined, requestController.signal,
    )
  } catch {
    return
  }
  const episode = videoEpisode(projectId, episodeId)
  if (!episode || !isSelectedEpisode(projectId, episodeId)) return

  const key = `${projectId}/${episodeId}`
  const last = jobs.findLast(job => job.action !== 'video' && job.action !== 'review')
  if (textRuns.value[key]) return
  if (last?.status === 'failed' && last.code !== 'ASSET_VARIANT_REQUIRED') {
    aiErrors.value[episodeId] = scriptVideoJobError(last)
    if (last.progress || last.resumable || last.staleResult) {
      aiProgress.value[key] = {
        status: last.status,
        progress: last.progress ?? { phase: 'planning', completed: 0, total: 0 },
        code: last.code,
        jobId: last.id,
        resumable: last.resumable,
        staleResult: last.staleResult,
        staleCardCount: last.staleCardCount,
        storyboardMode: last.storyboardMode,
      }
    }
  } else if (last?.status === 'canceled' && last.resumable) {
    delete aiErrors.value[episodeId]
    aiProgress.value[key] = {
      status: 'canceled',
      progress: last.progress ?? { phase: 'generating', completed: 0, total: 0 },
      code: last.code,
      jobId: last.id,
      resumable: true,
      storyboardMode: last.storyboardMode,
    }
  }
  if (!attachActive) return
  const active = jobs.findLast(job => job.action && job.action !== 'video' &&
    (job.status === 'queued' || job.status === 'running'))
  if (episode.busy || !active?.action || active.action === 'video') return
  const run = beginTextRun(projectId, episodeId, active.action, active.cardId, active.id)
  if (!run) return
  let completedOk = false
  try {
    const completed = await monitorTextRun(run, active)
    completedOk = true
    if (run.action === 'storyboard' && episodeKey.value === key && hasStoryboard.value) restoredStage.value = 'production'
    if (run.action === 'revisions') {
      const result = completed.result as ScriptVideoRevisionCandidate | undefined
      if (result?.card) restoredRevisions.value[`${key}/${result.card.id}`] = result
    }
  } catch (error: any) {
    if (alive && error.name !== 'AbortError') {
      aiErrors.value[episodeId] = error.message || 'AI 编排未完成'
      toast.error(summarizeAIError(aiErrors.value[episodeId]))
    }
  } finally {
    finishTextRun(run)
    if (!completedOk && alive && isSelectedEpisode(projectId, episodeId)) {
      void restoreEpisodeAIJobs(projectId, episodeId, false)
    }
  }
}
let wakeAssetExtractionPoll: (() => void) | undefined
const notifiedExtractionJobs = new Set<string>()
function upsertProjectExtractionJob(projectId: string, job: EpisodeExtractionJob) {
  const list = [...(assetExtractionJobs.get(projectId) ?? [])]
  const index = list.findIndex(item => item.id === job.id || (
    job.episodeIds?.length === 1 && item.episodeIds?.length === 1 && item.episodeIds[0] === job.episodeIds[0]
  ))
  if (index >= 0) list.splice(index, 1, job)
  else list.unshift(job)
  assetExtractionJobs.set(projectId, list)
}
async function extractEpisodeAssets(options?: { restartJobId?: string }) {
  if (!requireSharedProjectEdit()) return
  const project = currentProject.value
  const episode = currentEpisode.value
  if (!episode.script.trim()) {
    toast.info('请先输入或导入本集剧本')
    return
  }
  try {
    await ensureTextModelOptionsLoaded()
    await saveProjectNow(project.id)
    if (!alive) return
    const result = await scriptVideoRequest<EpisodeExtractionJob | { status: 'up-to-date' }>(
      `/projects/${encodeURIComponent(project.id)}/assets/extract`,
      'POST',
      {
        sources: [{
          episodeId: episode.id,
          title: (episode.title || `第 ${episode.number} 集`).slice(0, 400),
          script: episode.script.trim(),
          episodeNumber: episode.number,
        }],
        ...textRequestOptions(project),
        assetExtractionMode: projectAssetExtractionMode.value,
        ...(options?.restartJobId ? { restartJobId: options.restartJobId } : {}),
      },
    )
    if ('id' in result) {
      upsertProjectExtractionJob(project.id, result)
      notifiedExtractionJobs.delete(result.id)
      wakeAssetExtractionPoll?.()
      toast.info(`已开始提取第 ${episode.number} 集资产`)
    }
  } catch (error: any) {
    if (error instanceof ScriptVideoRequestError && error.code === 'ASSET_EXTRACTION_RESUME_REQUIRED') {
      wakeAssetExtractionPoll?.()
    }
    toast.error(error?.message || '资产提取启动失败，请重试')
  }
}
async function extractAllPendingAssets(options?: { restartJobId?: string; episodeIds?: string[] }) {
  const project = currentProject.value
  if (!project || project.id === 'loading') return
  try {
    await ensureTextModelOptionsLoaded()
    await saveProjectNow(project.id)
    if (!alive) return
    const result = await scriptVideoRequest<{ status: 'running' | 'up-to-date'; started: number; concurrency: number; jobs: EpisodeExtractionJob[] }>(
      `/projects/${encodeURIComponent(project.id)}/assets/extract/batch`,
      'POST',
      {
        ...(options?.episodeIds?.length ? { episodeIds: options.episodeIds } : {}),
        ...textRequestOptions(project),
        assetExtractionMode: projectAssetExtractionMode.value,
      },
    )
    if (Array.isArray(result.jobs)) {
      assetExtractionJobs.set(project.id, result.jobs)
      for (const job of result.jobs) {
        if (job.status === 'running') notifiedExtractionJobs.delete(job.id)
      }
    }
    if (result.status === 'running' && result.started > 0) {
      wakeAssetExtractionPoll?.()
      toast.info(`已启动 ${result.started} 集并发提取（最多 ${result.concurrency} 集同时运行）`)
    } else if (result.status === 'up-to-date') {
      toast.info('所有分集资产均已是最新')
    } else {
      wakeAssetExtractionPoll?.()
      toast.info('所选分集已在后台并发提取中')
    }
  } catch (error: any) {
    wakeAssetExtractionPoll?.()
    toast.error(error?.message || '批量并发提取启动失败，请重试')
  }
}
async function resumeAssetExtraction(jobId?: string) {
  const project = currentProject.value
  const target = (jobId ? projectExtractionJobs.value.find(item => item.id === jobId) : undefined)
    ?? currentEpisodeExtractionJob.value
    ?? failedResumableExtractionJobs.value[0]
  if (!project || project.id === 'loading' || !target) return
  try {
    await ensureTextModelOptionsLoaded()
    const resumed = await scriptVideoRequest<EpisodeExtractionJob>(
      `/projects/${encodeURIComponent(project.id)}/assets/extract/${encodeURIComponent(target.id)}/resume`,
      'POST',
      textRequestOptions(project),
    )
    upsertProjectExtractionJob(project.id, resumed)
    notifiedExtractionJobs.delete(resumed.id)
    wakeAssetExtractionPoll?.()
    toast.info('已从断点继续提取资产')
  } catch (error: any) {
    wakeAssetExtractionPoll?.()
    toast.error(error?.message || '继续提取失败，请重试')
  }
}
async function cancelAssetExtraction(jobId?: string) {
  const project = currentProject.value
  const target = (jobId ? projectExtractionJobs.value.find(item => item.id === jobId) : undefined)
    ?? currentEpisodeExtractionJob.value
    ?? runningExtractionJobs.value[0]
    ?? failedResumableExtractionJobs.value[0]
  if (!project || project.id === 'loading' || !target || assetExtractionCanceling.value) return
  assetExtractionCanceling.value = true
  try {
    const canceled = await scriptVideoRequest<EpisodeExtractionJob>(
      `/projects/${encodeURIComponent(project.id)}/assets/extract/${encodeURIComponent(target.id)}/cancel`,
      'POST',
    )
    upsertProjectExtractionJob(project.id, canceled)
    toast.info(target.status === 'running' ? '已取消该集资产提取' : '已清除中断的提取断点')
  } catch (error: any) {
    wakeAssetExtractionPoll?.()
    toast.error(error?.message || '取消提取失败，请重试')
  } finally {
    assetExtractionCanceling.value = false
  }
}
async function cancelAllAssetExtractions() {
  const project = currentProject.value
  if (!project || project.id === 'loading' || assetExtractionCanceling.value) return
  assetExtractionCanceling.value = true
  try {
    const result = await scriptVideoRequest<{ canceledCount: number; jobs: EpisodeExtractionJob[] }>(
      `/projects/${encodeURIComponent(project.id)}/assets/extract/cancel-all`,
      'POST',
    )
    assetExtractionJobs.set(project.id, result.jobs ?? [])
    toast.info(result.canceledCount ? `已停止 ${result.canceledCount} 个并发提取任务` : '当前没有运行中的提取任务')
  } catch (error: any) {
    wakeAssetExtractionPoll?.()
    toast.error(error?.message || '停止并发提取失败，请重试')
  } finally {
    assetExtractionCanceling.value = false
  }
}
const applyingStaleJobId = ref('')
async function applyStaleStoryboard(jobId: string) {
  if (!requireSharedProjectEdit() || applyingStaleJobId.value) return
  const projectId = currentProject.value.id
  const episodeId = currentEpisode.value.id
  const key = `${projectId}/${episodeId}`
  applyingStaleJobId.value = jobId
  try {
    const applied = await scriptVideoRequest<{ cardCount: number }>(
      `/projects/${projectId}/jobs/${jobId}/apply-stale`,
      'POST',
    )
    delete aiErrors.value[episodeId]
    if (aiProgress.value[key]?.jobId === jobId) delete aiProgress.value[key]
    await refreshProject(projectId, episodeId)
    if (alive && episodeKey.value === key && hasStoryboard.value) {
      restoredStage.value = 'production'
    }
    toast.success(`已采用 ${applied.cardCount} 段分镜到视频制作列表`)
  } catch (error: any) {
    toast.error(error instanceof Error ? error.message : '采用分镜结果失败，请重试')
  } finally {
    if (applyingStaleJobId.value === jobId) applyingStaleJobId.value = ''
  }
}
const pendingStoryboardRestart = ref<{ episodeId: string; episodeNumber: number; savedSegments: number; isStaleResult?: boolean } | null>(null)
function cancelStoryboardRestart() {
  pendingStoryboardRestart.value = null
  if (dialog.value === 'storyboard-restart') dialog.value = null
}
function confirmStoryboardRestart() {
  pendingStoryboardRestart.value = null
  if (dialog.value === 'storyboard-restart') dialog.value = null
  void generateEpisodeStoryboard({ restartFromScript: true, confirmedRestart: true })
}
let wakeStoryboardBatchPoll: (() => void) | undefined
const notifiedStoryboardBatchJobs = new Set<string>()
async function generateAllPendingStoryboards(options?: { episodeIds?: string[]; force?: boolean }) {
  if (!requireSharedProjectEdit()) return
  const project = currentProject.value
  if (!project || project.id === 'loading') return
  try {
    await ensureTextModelOptionsLoaded()
    await saveProjectNow(project.id)
    if (!alive) return
    const result = await scriptVideoRequest<{
      status: 'running' | 'up-to-date'
      started: number
      concurrency: number
      skippedUnextracted?: number
      skippedExtracting?: number
      jobs: ScriptVideoClientJob[]
    }>(
      `/projects/${encodeURIComponent(project.id)}/storyboards/batch`,
      'POST',
      {
        ...(options?.episodeIds?.length ? { episodeIds: options.episodeIds } : {}),
        ...(options?.force ? { force: true } : {}),
        concurrency: DEFAULT_BATCH_STORYBOARD_CONCURRENCY,
        storyboardMode: projectStoryboardMode.value,
        ...textRequestOptions(project),
        combatEnabled: projectCombatEnabled.value,
        combatMode: projectCombatMode.value,
        assetExtractionMode: projectAssetExtractionMode.value,
        ...(projectSystemPrompt.value.trim() ? { systemPrompt: projectSystemPrompt.value.trim() } : {}),
      },
    )
    if (Array.isArray(result.jobs)) {
      storyboardBatchJobs.set(project.id, result.jobs)
      for (const job of result.jobs) {
        if (job.status === 'queued' || job.status === 'running') notifiedStoryboardBatchJobs.delete(job.id)
      }
    }
    if (result.status === 'running' && result.started > 0) {
      wakeStoryboardBatchPoll?.()
      if (selectedEpisodeId.value && result.jobs?.some(job =>
        job.episodeId === selectedEpisodeId.value && (job.status === 'queued' || job.status === 'running'))) {
        void restoreEpisodeAIJobs(project.id, selectedEpisodeId.value, true)
      }
      const extra: string[] = []
      if (result.skippedUnextracted) extra.push(`另有 ${result.skippedUnextracted} 集需先提取资产`)
      if (result.skippedExtracting) extra.push(`另有 ${result.skippedExtracting} 集正在提取资产`)
      toast.info(`已启动 ${result.started} 集分镜生成（最多 ${result.concurrency} 集并发）${extra.length ? `；${extra.join('，')}` : ''}`)
    } else if (result.status === 'up-to-date') {
      toast.info('所有已提取资产的分集均已生成分镜')
    } else {
      wakeStoryboardBatchPoll?.()
      toast.info('所选分集的分镜已在后台生成中')
    }
  } catch (error: any) {
    wakeStoryboardBatchPoll?.()
    toast.error(error?.message || '一键生成分镜启动失败，请重试')
  }
}
async function cancelAllBatchStoryboards() {
  const project = currentProject.value
  if (!project || project.id === 'loading' || batchStoryboardCanceling.value) return
  batchStoryboardCanceling.value = true
  try {
    const result = await scriptVideoRequest<{ canceledCount: number; jobs: ScriptVideoClientJob[] }>(
      `/projects/${encodeURIComponent(project.id)}/storyboards/cancel-all`,
      'POST',
    )
    storyboardBatchJobs.set(project.id, result.jobs ?? [])
    for (const run of Object.values(textRuns.value)) {
      if (run.projectId === project.id && run.action === 'storyboard') {
        run.cancelRequested = true
        run.controller.abort()
      }
    }
    toast.info(result.canceledCount ? `已停止 ${result.canceledCount} 个分镜生成任务` : '当前没有运行中的分镜生成任务')
  } catch (error: any) {
    wakeStoryboardBatchPoll?.()
    toast.error(error?.message || '停止批量分镜生成失败，请重试')
  } finally {
    batchStoryboardCanceling.value = false
  }
}
async function generateEpisodeStoryboard(options?: GenerateStoryboardPayload) {
  if (!requireSharedProjectEdit()) return
  const project = currentProject.value
  const episode = currentEpisode.value
  const projectId = project.id
  const episodeId = episode.id
  const key = `${projectId}/${episodeId}`
  if (currentEpisodeExtractionJob.value?.status === 'running') {
    toast.info('本集正在提取资产，请等提取完成后再生成分镜')
    return
  }
  if (!episode.script.trim()) {
    toast.info('请先输入或导入本集剧本')
    return
  }
  if (!episode.assetExtractionReady) {
    toast.info('请先提取本集资产，核对后再生成分镜')
    return
  }
  if (options?.restartFromScript && !options.confirmedRestart) {
    const existingProgress = aiProgress.value[key]
    const staleCount = existingProgress?.code === 'STALE' && existingProgress.staleResult ? (existingProgress.staleCardCount ?? 0) : 0
    const savedCount = staleCount || (existingProgress?.resumable ? (existingProgress.progress?.completed ?? 0) : 0)
    if (savedCount > 0) {
      pendingStoryboardRestart.value = {
        episodeId,
        episodeNumber: episode.number,
        savedSegments: savedCount,
        ...(staleCount > 0 ? { isStaleResult: true } : {}),
      }
      dialog.value = 'storyboard-restart'
      return
    }
  }
  // 一步直出正式分镜：自动锁定当前剧本快照，满足后端确认校验并保留原文用于核对。
  if (!episode.confirmed || scriptDraftEdited.value) {
    episode.confirmedScript = episode.script
    episode.confirmed = true
  }
  const run = beginTextRun(projectId, episodeId, 'storyboard')
  if (!run) {
    toast.info('本集已有编排任务正在执行，请稍候')
    return
  }
  if (typeof ensureTextModelOptionsLoaded === 'function') await ensureTextModelOptionsLoaded()
  const body: Record<string, unknown> = {
    storyboardMode: projectStoryboardMode.value,
    ...textRequestOptions(project),
    combatEnabled: projectCombatEnabled.value,
    combatMode: projectCombatMode.value,
    assetExtractionMode: projectAssetExtractionMode.value,
    ...(projectSystemPrompt.value.trim() ? { systemPrompt: projectSystemPrompt.value.trim() } : {}),
    ...(options?.resumeFromJobId ? { resumeFromJobId: options.resumeFromJobId } : {}),
    ...(options?.retryCurrentSegment ? { retryCurrentSegment: true } : {}),
    ...(options?.restartFromScript ? { restartFromScript: true } : {}),
  }
  let completedOk = false
  try {
    await submitTextRun(run, body)
    completedOk = true
    if (alive && episodeKey.value === key && hasStoryboard.value) {
      restoredStage.value = 'production'
      toast.success(`第 ${episode.number} 集分镜已生成`)
    }
  } catch (error: any) {
    if (alive && error?.name !== 'AbortError') {
      const message = error instanceof Error ? error.message : '分镜生成未完成，请重试'
      aiErrors.value[episodeId] = message
      toast.error(summarizeAIError(message))
    }
  } finally {
    finishTextRun(run)
    if (!completedOk && alive && isSelectedEpisode(projectId, episodeId)) {
      void restoreEpisodeAIJobs(projectId, episodeId, false)
    }
  }
}
function removeCard(id: string) {
  tasks.value = tasks.value.filter(task => task.cardId !== id)
  cards.value = cards.value.filter(card => card.id !== id)
  if (selectedCardId.value === id) selectedCardId.value = cards.value[0]?.id || ''
}
function insertCard(position: SegmentInsertPosition = { mode: 'end' }) {
  if (!requireSharedProjectEdit()) return
  const id = previewId('card')
  const referenceCard = position.mode === 'end'
    ? cards.value.at(-1)
    : cards.value.find(item => item.id === position.cardId)
  const card = buildInsertedSegmentCard({ id, assets: assets.value, referenceCard })
  const { nextCards, insertIndex } = insertSegmentCardAt(cards.value, card, position)
  cards.value = nextCards
  selectedCardId.value = id
  editorTab.value = 'prompt'
  const newNum = String(insertIndex + 1).padStart(2, '0')
  if (position.mode === 'before') {
    toast.success(`已在前面插入新片段（当前第 ${newNum} 段）`)
  } else if (position.mode === 'after') {
    toast.success(`已在后面插入新片段（当前第 ${newNum} 段）`)
  }
  void nextTick(() => {
    const track = segmentTrack.value
    const selectedEl = track?.querySelector('.vp-segment-card.selected')
    selectedEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
    updateSegmentRailEdges()
  })
}
const selectedCardNumber = computed(() => {
  const index = cards.value.findIndex(item => item.id === selectedCardId.value)
  return index >= 0 ? index + 1 : undefined
})
function onAddSegmentDirection(direction: 'before' | 'after' | 'end') {
  if (direction === 'end' || !selectedCardId.value) {
    insertCard({ mode: 'end' })
    return
  }
  insertCard({ mode: direction, cardId: selectedCardId.value })
}
function addCard() {
  insertCard({ mode: 'end' })
}
const processingSegmentIds = computed(() => new Set(tasks.value.filter(task => task.status === 'processing').map(task => task.cardId)))
function segmentDisplayStatus(card: PreviewCard) {
  const latest = latestTaskByCard.value.get(card.id)
  return resolveSegmentVideoDisplayStatus({
    card,
    queuedCardIds: queuedCardIds.value,
    activeCardIds: activeCardIds.value,
    processingSegmentIds: processingSegmentIds.value,
    runStatus: videoRunForCard(episodeKey.value, card.id)?.cardStatuses.get(card.id),
    playbackKind: segmentPlayback.value.get(card.id)?.kind,
    latestTaskStatus: latest?.status,
    isDeliveryRecovery: isVideoDeliveryRecovery(latest),
  })
}

const pendingSegmentDeletion = ref<{ scope: string; id: string; title: string }>()
function openSegmentDeletion(card: PreviewCard) {
  pendingSegmentDeletion.value = { scope: episodeKey.value, id: card.id, title: card.title }
  dialog.value = 'segment-delete'
}
async function confirmSegmentDeletion() {
  const pending = pendingSegmentDeletion.value
  if (!pending || pending.scope !== episodeKey.value || busy.value || videoRequestPending.value) return
  const index = cards.value.findIndex(card => card.id === pending.id)
  const card = cards.value[index]
  const project = currentProject.value
  const episode = currentEpisode.value
  const segStatus = card ? segmentDisplayStatus(card) : ''
  if (!card || segStatus === 'generating' || segStatus === 'queued' || !isSelectedEpisode(project.id, episode.id)) return
  const selected = selectedCardId.value === card.id
  const neighbor = cards.value[index + 1] || cards.value[index - 1]
  removeCard(card.id)
  if (episode.outlineSummaries) delete episode.outlineSummaries[card.id]
  if (selected) selectedCardId.value = neighbor?.id || ''
  dialog.value = null
  pendingSegmentDeletion.value = undefined
  await saveProjectNow(project.id).catch(error => toast.error(error.message || '删除片段失败'))
}

type SegmentExport = { id: number; status: 'processing' | 'completed' | 'failed'; videoUrl?: string; error?: string }
const selectedExportIds = ref<string[]>([])
const segmentExport = ref<SegmentExport | null>(null)
const segmentExportLoading = ref(false)
const segmentExportSubmitting = ref(false)
const segmentExportError = ref('')
const segmentExportBusy = computed(() => segmentExportSubmitting.value || segmentExport.value?.status === 'processing')
const exportableCardIds = computed(() => new Set(cards.value.filter(card =>
  segmentPlayback.value.get(card.id),
).map(card => card.id)))
const officialVideoCount = computed(() => cards.value.filter(card => officialScriptVideoUrl(card)).length)
function exportCardLabel(card: PreviewCard) {
  if (officialScriptVideoUrl(card)) return '正片'
  const playback = segmentPlayback.value.get(card.id)
  if (playback?.kind === 'previous') return '上一版成片'
  return statusLabel(segmentDisplayStatus(card))
}
const selectedExportCards = computed(() => cards.value.filter(card =>
  selectedExportIds.value.includes(card.id) && exportableCardIds.value.has(card.id),
))
const segmentExportFilename = computed(() => `第${currentEpisode.value.number}集-${currentEpisode.value.title || '成片'}.mp4`)
let segmentExportRequest = 0
watch(episodeKey, () => {
  ++segmentExportRequest
  segmentExport.value = null
  segmentExportLoading.value = false
  segmentExportSubmitting.value = false
  segmentExportError.value = ''
  pendingSegmentDeletion.value = undefined
  if (dialog.value === 'video-export' || dialog.value === 'segment-delete') dialog.value = null
})
function segmentExportPath() {
  return `/projects/${currentProject.value.id}/episodes/${currentEpisode.value.id}/video-export`
}
async function pollSegmentExport(path: string, request: number, download: boolean) {
  const id = segmentExport.value?.id
  if (!id) return
  let failures = 0
  while (alive && request === segmentExportRequest && segmentExport.value?.status === 'processing') {
    await new Promise(resolve => setTimeout(resolve, 1500))
    if (!alive || request !== segmentExportRequest) return
    try {
      const { merge: state } = await scriptVideoRequest<{ merge: SegmentExport | null }>(
        `${path}?id=${id}`, 'GET', undefined, requestController.signal,
      )
      if (!alive || request !== segmentExportRequest) return
      segmentExport.value = state
      failures = 0
      if (download && state?.status === 'completed' && state.videoUrl) {
        const anchor = document.createElement('a')
        anchor.href = state.videoUrl
        anchor.download = segmentExportFilename.value
        anchor.click()
      }
    } catch (error) {
      if (!alive || request !== segmentExportRequest) return
      if (++failures < 3) continue
      segmentExport.value = null
      segmentExportError.value = error instanceof Error ? error.message : '暂时无法获取拼接进度'
    }
  }
}
async function openSegmentExport() {
  dialog.value = 'video-export'
  if (segmentExportBusy.value || segmentExportLoading.value) return
  selectedExportIds.value = [...exportableCardIds.value]
  const path = segmentExportPath()
  const request = ++segmentExportRequest
  segmentExportLoading.value = true
  segmentExportError.value = ''
  try {
    const { merge: state } = await scriptVideoRequest<{ merge: SegmentExport | null }>(path, 'GET', undefined, requestController.signal)
    if (!alive || request !== segmentExportRequest) return
    segmentExport.value = state
    void pollSegmentExport(path, request, false)
  } catch (error) {
    if (alive && request === segmentExportRequest)
      segmentExportError.value = error instanceof Error ? error.message : '暂时无法获取导出记录'
  } finally {
    if (request === segmentExportRequest) segmentExportLoading.value = false
  }
}
async function exportSelectedSegments() {
  const cardIds = selectedExportCards.value.map(card => card.id)
  if (!cardIds.length || segmentExportBusy.value || segmentExportLoading.value) return
  const path = segmentExportPath()
  const request = ++segmentExportRequest
  segmentExportSubmitting.value = true
  segmentExport.value = null
  segmentExportError.value = ''
  try {
    await saveProjectNow(currentProject.value.id)
    if (!alive || request !== segmentExportRequest) return
    const state = await scriptVideoRequest<SegmentExport>(path, 'POST', { cardIds }, requestController.signal)
    if (!alive || request !== segmentExportRequest) return
    segmentExport.value = state
    void pollSegmentExport(path, request, true)
  } catch (error) {
    if (alive && request === segmentExportRequest)
      segmentExportError.value = error instanceof Error ? error.message : '视频导出失败'
  } finally {
    if (request === segmentExportRequest) segmentExportSubmitting.value = false
  }
}

const segmentTrack = ref<HTMLElement>()
const segmentTrackId = useId()
const segmentRailCompact = ref(false)
const segmentRailStorageKey = 'script-video-segment-rail-compact'
const segmentRailOffsets = new Map<string, { thumbnails?: number; compact?: number }>()
const segmentRailItems = computed(() => cards.value.map((card, index) => {
  const status = segmentDisplayStatus(card)
  const label = statusLabel(status)
  const number = index + 1
  return {
    card, number, status, label,
    cover: segmentRailCompact.value ? undefined : coverAsset(card),
    playable: !!segmentPlayback.value.get(card.id),
    description: `第 ${number} 段 ${card.title}，${card.duration} 秒，${card.shots.length} 镜，${label}`,
  }
}))
const generatingVideoCount = computed(() => segmentRailItems.value.filter(item => item.status === 'generating').length)
const queuedVideoCount = computed(() => segmentRailItems.value.filter(item => item.status === 'queued').length)
const activeVideoTotalCount = computed(() => generatingVideoCount.value + queuedVideoCount.value)
const canScrollLeft = ref(false)
const canScrollRight = ref(false)
function updateSegmentRailEdges() {
  const track = segmentTrack.value
  if (!track) return
  canScrollLeft.value = track.scrollLeft > 1
  canScrollRight.value = track.scrollWidth - track.clientWidth - track.scrollLeft > 1
}
watch(segmentTrack, (track, _, onCleanup) => {
  if (!track) return
  const observer = new ResizeObserver(updateSegmentRailEdges)
  observer.observe(track)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })
watch(() => segmentTrack.value && segmentRailItems.value, updateSegmentRailEdges, { flush: 'post' })
function pageSegmentRail(direction: -1 | 1) {
  const track = segmentTrack.value
  if (!track) return
  track.scrollBy({
    left: direction * track.clientWidth * 0.85,
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  })
}
function onSegmentRailWheel(event: WheelEvent) {
  const track = segmentTrack.value
  if (!track || event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
    : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? track.clientWidth : 1
  const before = track.scrollLeft
  track.scrollLeft += event.deltaY * unit
  if (track.scrollLeft !== before) event.preventDefault()
}
onMounted(() => {
  try { segmentRailCompact.value = sessionStorage.getItem(segmentRailStorageKey) === '1' } catch { /* The rail remains usable without browser storage. */ }
})
async function toggleSegmentRail() {
  const track = segmentTrack.value
  const scope = episodeKey.value
  const oldMode = segmentRailCompact.value ? 'compact' : 'thumbnails'
  const newMode = segmentRailCompact.value ? 'thumbnails' : 'compact'
  const offsets = segmentRailOffsets.get(scope) ?? {}
  if (track) {
    offsets[oldMode] = track.scrollLeft
    segmentRailOffsets.set(scope, offsets)
  }
  segmentRailCompact.value = newMode === 'compact'
  try { sessionStorage.setItem(segmentRailStorageKey, segmentRailCompact.value ? '1' : '0') } catch { /* This toggle is still applied. */ }
  await nextTick()
  if (track && segmentTrack.value === track && episodeKey.value === scope && segmentRailCompact.value === (newMode === 'compact')) {
    const offset = offsets[newMode]
    if (offset !== undefined) {
      track.scrollLeft = offset
    } else {
      const card = track.querySelector('.vp-segment-card.selected')?.getBoundingClientRect()
      const rail = track.getBoundingClientRect()
      if (card && card.left < rail.left) track.scrollLeft -= rail.left - card.left
      else if (card && card.right > rail.right) track.scrollLeft += card.right - rail.right
    }
  }
}

const taskActions = ref(new Set<string>())
const currentFinalPrompt = shallowRef<{ delivery?: FinalPromptDelivery; error?: string }>({})
const finalPromptRefresh = ref(0)
type VideoGenerationRequest = {
  projectId: string
  episodeId: string
  cardIds: string[]
  durations?: Record<string, number>
  promptMode: ScriptVideoPromptMode
  allowMissingReferences: boolean
  forceRegenerate?: boolean
  skipCompleted?: boolean
  useSceneBatch?: boolean
}
const pendingVideoRetry = ref<(VideoGenerationRequest & { jobs: Map<string, string> }) | null>(null)
const { activeVideoRequests, activeVideoRuns, videoRunForCard, startVideoRun, finishVideoRun, enqueueVideoSubmission } = useScriptVideoRuns(episodeKey)
const cancelingVideo = ref(new Set<string>())
const videoCanceling = computed(() => cancelingVideo.value.has(episodeKey.value))
const videoRequestPending = computed(() => activeVideoRuns.value.length > 0)
const latestTaskByCard = computed(
  () => indexVideoTasks(tasks.value),
)
const videoGenerationTaskByCard = computed(() => indexVideoTasksForGeneration(tasks.value))
const selectedVideoFailure = computed(() => {
  const task = videoGenerationTaskByCard.value.get(selectedCardId.value)
  if (task?.status !== 'failed') return undefined
  return { message: videoTaskError(task) || '服务未提供具体原因，请检查配置后重试。', canRecover: isVideoDeliveryRecovery(task) }
})
const selectedVideoTask = computed(() => {
  const task = latestTaskByCard.value.get(selectedCardId.value)
  return task?.status === 'processing' ? task : undefined
})
const selectedJimengDraftWaiting = computed(() => {
  const task = selectedVideoTask.value
  if (!task?.jimengDraftOnly) return undefined
  return { canvasUrl: task.jimengCanvasUrl, nodeId: task.jimengNodeId }
})
const selectedVideoRun = computed(() => videoRunForCard(episodeKey.value, selectedCardId.value))
const selectedVideoCanceling = computed(() => videoCanceling.value || cancelingVideo.value.has(`${episodeKey.value}/${selectedCardId.value}`))
const selectedCardQueued = computed(() => selectedCard.value ? segmentDisplayStatus(selectedCard.value) === 'queued' : false)
const selectedCardActiveJobIds = computed(() =>
  selectedCardId.value ? collectCardActiveVideoJobIds(selectedCardId.value, tasks.value, sharedActivity.value, episodeKey.value) : [],
)
const activeEpisodeVideoJobIds = computed(() =>
  collectEpisodeActiveVideoJobIds(tasks.value, sharedActivity.value, episodeKey.value),
)
const episodeHasActiveVideo = computed(() =>
  videoRequestPending.value
  || videoCanceling.value
  || activeCardIds.value.length > 0
  || queuedCardIds.value.length > 0
  || activeEpisodeVideoJobIds.value.length > 0
  || processingSegmentIds.value.size > 0,
)
const selectedVideoRunning = computed(() => !!selectedVideoRun.value || selectedVideoCanceling.value ||
  activeCardIds.value.includes(selectedCardId.value) || queuedCardIds.value.includes(selectedCardId.value) ||
  tasks.value.some(task => task.cardId === selectedCardId.value && task.status === 'processing'))
const canCancelSelectedVideo = computed(() =>
  !!selectedVideoTask.value
  || selectedCardActiveJobIds.value.length > 0
  || selectedVideoRun.value?.cardIds.length === 1
  || selectedVideoCanceling.value,
)
async function cancelVideoGeneration(task?: Task, cardId?: string) {
  const projectId = currentProject.value.id, episodeId = currentEpisode.value.id
  const scope = `${projectId}/${episodeId}`
  const targetCardId = task?.cardId ?? cardId
  const key = targetCardId ? `${scope}/${targetCardId}` : scope
  if (cancelingVideo.value.has(key) || videoCanceling.value || !isSelectedEpisode(projectId, episodeId)) return
  const runs = task ? [] : activeVideoRuns.value.filter(run => !cardId || run.cardIds.length === 1 && run.cardIds[0] === cardId)
  const targetJobIds = targetCardId
    ? [...new Set([
        ...(task?.id ? [task.id] : []),
        ...collectCardActiveVideoJobIds(targetCardId, tasks.value, sharedActivity.value, scope),
      ])]
    : collectEpisodeActiveVideoJobIds(tasks.value, sharedActivity.value, scope)
  const wasSelectedQueued = Boolean(targetCardId && targetCardId === selectedCardId.value && selectedCardQueued.value)
  if (!runs.length && !targetJobIds.length) return
  cancelingVideo.value.add(key)
  for (const run of runs) run.controller.abort()
  try {
    const cancel = (target: { jobIds?: string[]; requestId?: string }) =>
      scriptVideoRequest<{ canceled: number; upstreamUnconfirmed: number }>(
        `/projects/${projectId}/episodes/${episodeId}/video-cancel`, 'POST',
        { ...target, ...(targetCardId && { cardId: targetCardId }) },
      )
    const calls: Array<Promise<{ canceled: number; upstreamUnconfirmed: number }>> = runs.map(async run => {
      const result = await cancel({ requestId: run.id })
      finishVideoRun(run)
      return result
    })
    if (targetJobIds.length) {
      calls.push(cancel({ jobIds: targetJobIds }))
    }
    const results = await Promise.allSettled(calls)
    sharedActivity.value = clearCanceledFromActivity(sharedActivity.value, scope, targetCardId)
    await refreshProject(projectId, episodeId).catch(() =>
      toast.error('取消请求已处理，任务列表加载失败。刷新页面可查看最新状态。'),
    )
    if (isSelectedEpisode(projectId, episodeId)) requestActivityRefresh?.()
    const failure = results.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    if (results.some(result => result.status === 'fulfilled' && result.value.upstreamUnconfirmed)) toast.info('已停止站内等待。未确认服务商已取消，可能仍在生成或已计费。')
    else if (runs.length || results.some(result => result.status === 'fulfilled' && result.value.canceled)) toast.info(wasSelectedQueued ? '已取消排队' : '视频生成已取消')
    else toast.info('该视频任务已结束')
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '取消视频生成失败，请重试')
  } finally {
    cancelingVideo.value.delete(key)
  }
}
const latestCompletedVideoUrls = computed(() => latestScriptVideoTaskUrls(tasks.value))
const selectedVideoVersions = computed(() => selectedCard.value ? listScriptVideoVersions(selectedCard.value, tasks.value) : [])
const segmentPlayback = computed(() => new Map(cards.value.map(card =>
  [card.id, scriptVideoCardPlayback(card, latestCompletedVideoUrls.value.get(card.id))] as const,
)))
const episodePreview = ref<InstanceType<typeof ScriptVideoEpisodePreview>>()
const episodePreviewClips = computed(() => cards.value.flatMap((card, index) => {
  const playback = segmentPlayback.value.get(card.id)
  if (!playback) return []
  return [{ number: index + 1, title: card.title, url: playback.url, previous: playback.kind === 'previous' }]
}))
const promotingVideoVersion = ref('')
async function promoteVideoVersion(cardId: string, url: string) {
  if (promotingVideoVersion.value) return
  const projectId = currentProject.value.id, episodeId = currentEpisode.value.id
  promotingVideoVersion.value = url
  try {
    await saveProjectNow(projectId)
    await scriptVideoRequest(
      `/projects/${projectId}/episodes/${episodeId}/cards/${cardId}/video-version`, 'POST', { url },
    )
    await refreshProject(projectId, episodeId, requestController.signal, false)
    toast.success('已设为正片')
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '设置正片失败，请重试')
  } finally {
    promotingVideoVersion.value = ''
  }
}
function openSegmentCard(card: PreviewCard, event: MouseEvent, play = false) {
  selectedCardId.value = card.id
  if (segmentPlayback.value.get(card.id) && (play || event.detail === 0)) {
    editorTab.value = 'preview'
  }
}
const missingVideoVoicesByCard = computed(() => {
  const context = deliveryOptions(currentProject.value, currentEpisode.value, videoPromptMode.value)
  return new Map(cards.value.map(card => [card.id, getScriptVideoMissingVoices(card, assets.value, context)]))
})
const videoVoiceHelp = '请检查角色绑定，在「项目资产」上传声音或允许模型配音。'
const batchVideoVoicesByCard = computed(() => new Map(cards.value.flatMap(card => {
  const names = missingVoicesForCard(card.id)
  return names.length ? [[card.id, names] as const] : []
})))
const batchVideoAssetBindingCheck = ref({ checking: false, cardIds: [] as string[] })
const pendingBatchVideoInfo = computed(() => resolvePendingBatchVideoCards(cards.value, {
  activeCardIds: activeCardIds.value,
  queuedCardIds: queuedCardIds.value,
  processingCardIds: processingSegmentIds.value,
  hasActiveRun: cardId => Boolean(videoRunForCard(episodeKey.value, cardId)),
}))
const pendingBatchVideoCards = computed(() => pendingBatchVideoInfo.value.pendingCards)
const batchVideoButtonLabel = computed(() => resolveBatchVideoButtonLabel({
  totalCards: cards.value.length,
  pendingCount: pendingBatchVideoCards.value.length,
  completedCount: officialVideoCount.value,
  activeCount: pendingBatchVideoInfo.value.activeCount,
  jimengDraftOnly: isJimengDraftOnlyActive.value,
}))
const batchVideoBlocked = computed(() => {
  const blocked = new Set([...batchVideoVoicesByCard.value.keys(), ...batchVideoAssetBindingCheck.value.cardIds])
  const targets = pendingBatchVideoCards.value
  return targets.length > 0 && targets.every(card => blocked.has(card.id))
})
watch(
  () => episodeOpen.value && stage.value === 'production' ? {
    episodeKey: episodeKey.value, cards: cards.value, assets: assets.value, tasks: videoGenerationTaskByCard.value,
  } : undefined,
  async (input, _, onCleanup) => {
    if (!input?.cards.length) {
      batchVideoAssetBindingCheck.value = { checking: false, cardIds: [] }
      return
    }

    const controller = new AbortController()
    onCleanup(() => controller.abort())
    batchVideoAssetBindingCheck.value = { checking: true, cardIds: [] }
    const cardIds: string[] = []
    for (const card of input.cards) {
      const task = input.tasks.get(card.id)
      if (task?.status === 'processing' || isVideoDeliveryRecovery(task)) continue
      if (card.assetPlan) {
        if (card.assetPlan.issues.length) cardIds.push(card.id)
        continue
      }
      if (!card.assetBindingRequirements?.length) continue
      // Let the browser handle scrolling and input while checking the next segment.
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      if (controller.signal.aborted) return
      if (scriptVideoAssetBindingIssues(card, input.assets).length) cardIds.push(card.id)
    }
    batchVideoAssetBindingCheck.value = { checking: false, cardIds }
  },
  // Track card replacements and asset fields without traversing media and occurrence histories.
  { immediate: true, deep: 3 },
)
function indexVideoTasks(list: Task[]) {
  return new Map(list.map((task) => [task.cardId, task] as const))
}
function isVideoDeliveryRecovery(task?: Task) {
  return task?.status === 'failed' && !!task.taskId && !task.code?.endsWith('_ACKNOWLEDGED') &&
    (task.code === 'DELIVERY_FAILED' || task.canRecover === true)
}
function indexVideoTasksForGeneration(tasks: Task[]) {
  const selected = indexVideoTasks(tasks)
  for (const task of tasks) {
    if (selected.get(task.cardId)?.status === 'processing') continue
    if (isVideoDeliveryRecovery(task) && !task.code?.endsWith('_ACKNOWLEDGED')) selected.set(task.cardId, task)
  }
  return selected
}
function missingVideoVoiceMessage(names: readonly string[]) {
  return names.length ? `缺少角色参考音频：${names.join('、')}。${videoVoiceHelp}` : ''
}

function missingVoicesForCard(cardId: string) {
  const task = videoGenerationTaskByCard.value.get(cardId)
  if (task?.status === 'processing' || isVideoDeliveryRecovery(task)) return []
  return missingVideoVoicesByCard.value.get(cardId) || []
}
function videoVoiceWarningForCard(cardId: string) {
  return missingVideoVoiceMessage(missingVoicesForCard(cardId))
}
function videoMaterialWarning(card: PreviewCard, assets: PreviewAsset[], options: ReturnType<typeof deliveryOptions>, allowMissingReferences: boolean) {
  if (allowMissingReferences) return ''
  const bindingIssue = card.assetPlan
    ? card.assetPlan.issues[0]
    : card.assetBindingRequirements?.length
      ? scriptVideoAssetBindingIssues(card, assets)[0]
      : undefined
  if (bindingIssue) return bindingIssue.message
  return missingVideoVoiceMessage(getScriptVideoMissingVoices(card, assets, options))
}
function readyVideoCardIds(request: VideoGenerationRequest) {
  const project = projects.value.find(item => item.id === request.projectId)
  const episode = project?.episodes.find(item => item.id === request.episodeId)
  if (!project || !episode) return []
  const taskIndex = indexVideoTasksForGeneration(episode.tasks)
  const requested = new Set(request.cardIds)
  const options = deliveryOptions(project, episode, request.promptMode)
  const ready: string[] = []
  const warnings: string[] = []
  for (const card of episode.cards) {
    if (!requested.has(card.id)) continue
    if (request.skipCompleted && officialScriptVideoUrl(card)) continue
    const task = taskIndex.get(card.id)
    const warning = task?.status === 'processing' || (!request.forceRegenerate && isVideoDeliveryRecovery(task))
      ? '' : videoMaterialWarning(card, project.assets, options, request.allowMissingReferences)
    if (warning) warnings.push(warning)
    else ready.push(card.id)
  }
  if (warnings.length) {
    if (requested.size === 1) toast.error(warnings[0]!)
    else if (ready.length) toast.info(`已跳过 ${warnings.length} 段素材待处理的分镜。`)
    else toast.info('所选片段的素材均待处理，请打开各段的「本段检查」。')
  }
  return ready
}
function videoEpisode(projectId: string, episodeId: string) {
  return projects.value
    .find((project) => project.id === projectId)
    ?.episodes.find((item) => item.id === episodeId)
}
function videoTaskError(task: { status?: Task['status']; code?: string; error?: string; canRecover?: boolean }) {
  if (task.status === 'canceled') return task.error || ''
  if (task.canRecover) return task.error || '原任务尚未返回结果，可点击「查询原任务」继续查询。'
  if (task.code === 'SUBMISSION_UNKNOWN') return task.error || '上次提交结果待确认，重新生成可能重复计费。'
  if (task.code === 'SUBMISSION_UNKNOWN_ACKNOWLEDGED') return '提交结果待确认，已选择重新生成。'
  return task.error || ''
}
function retryJobs(request: Pick<VideoGenerationRequest, 'projectId' | 'episodeId' | 'cardIds' | 'forceRegenerate'>) {
  const tasks = videoEpisode(request.projectId, request.episodeId)?.tasks || []
  const latest = indexVideoTasksForGeneration(tasks)
  const jobs = new Map<string, string>()
  // The server guards every unacknowledged submission, including older attempts
  // followed by another failure. Keep the approval tied to that original job.
  for (const task of tasks) {
    if (!request.cardIds.includes(task.cardId) || latest.get(task.cardId)?.status === 'processing') continue
    if (!request.forceRegenerate && isVideoDeliveryRecovery(latest.get(task.cardId))) continue
    const unacknowledgedUnknown = (task.status === 'failed' || task.status === 'canceled') && task.code === 'SUBMISSION_UNKNOWN'
    const unacknowledgedRecovery = !!request.forceRegenerate && isVideoDeliveryRecovery(task)
    if (unacknowledgedRecovery || (unacknowledgedUnknown && !isVideoDeliveryRecovery(task))) jobs.set(task.cardId, task.id)
  }
  return jobs
}
function openVideoRetry(request: VideoGenerationRequest, jobs = retryJobs(request)) {
  if (!jobs.size) return false
  // A different workspace may be visible by the time a provider reports an
  // uncertain submission. The failed task in the source episode retains its retry action.
  if (!isSelectedEpisode(request.projectId, request.episodeId) || dialog.value === 'video-retry' && pendingVideoRetry.value) return true
  pendingVideoRetry.value = { ...request, jobs }
  dialog.value = 'video-retry'
  return true
}
async function requestVideoGeneration(
  cardIds: string[],
  { allowMissingReferences = false, forceRegenerate = false, skipCompleted = false, useSceneBatch = false } = {},
) {
  let targetCardIds = cardIds
  if (skipCompleted) {
    const busyIds = new Set([...activeCardIds.value, ...queuedCardIds.value, ...processingSegmentIds.value])
    const completedIds = new Set(cards.value.filter(card => officialScriptVideoUrl(card)).map(card => card.id))
    targetCardIds = cardIds.filter(id => !busyIds.has(id) && !completedIds.has(id) && !videoRunForCard(episodeKey.value, id))
    if (!targetCardIds.length) {
      toast.info('本集未出片分镜均已在处理中或已全部生成成片。')
      return
    }
  } else if (cardIds.some(id => activeCardIds.value.includes(id) || queuedCardIds.value.includes(id) || videoRunForCard(episodeKey.value, id))) {
    return
  }
  if (videoModelLoading.value || videoSelectionPending.value) { toast.info('正在读取视频模型，请稍后再试'); return }
  if (!navigator.onLine) { toast.info('联网后可生成视频'); return }
  const episode = currentEpisode.value
  const request: VideoGenerationRequest = {
    projectId: currentProject.value.id, episodeId: episode.id, cardIds: targetCardIds,
    durations: { ...episode.videoDurations }, promptMode: videoPromptMode.value, allowMissingReferences,
    ...(forceRegenerate && { forceRegenerate: true }),
    ...(skipCompleted && { skipCompleted: true }),
    ...(useSceneBatch && { useSceneBatch: true }),
  }
  const voiceReplacement = pendingAudioEdits(request.projectId)
  if (voiceReplacement) {
    await voiceReplacement
    if (!alive || !isSelectedEpisode(request.projectId, request.episodeId)) return
  }
  request.cardIds = readyVideoCardIds(request)
  if (!request.cardIds.length) return
  let jobs = retryJobs(request)
  if (jobs.size) {
    // A stored unknown submission may have since resolved to an ordinary failure or completed clip.
    const checkedJobs = new Map(jobs)
    const uncertain = (videoEpisode(request.projectId, request.episodeId)?.tasks || [])
      .filter((task) => task.taskId && jobs.get(task.cardId) === task.id)
    await Promise.allSettled(uncertain.map((task) =>
      scriptVideoRequest(`/projects/${request.projectId}/video/${task.taskId}`),
    ))
    try {
      await refreshProject(request.projectId, request.episodeId)
      if (request.forceRegenerate) {
        const refreshedTasks = videoEpisode(request.projectId, request.episodeId)?.tasks || []
        const completedCards = new Set(
          refreshedTasks
            .filter((task) => checkedJobs.get(task.cardId) === task.id && task.status === 'completed')
            .map((task) => task.cardId),
        )
        if (completedCards.size) {
          request.cardIds = request.cardIds.filter((id) => !completedCards.has(id))
          if (!request.cardIds.length) {
            toast.info('原任务已完成并同步成片，无需重新生成。')
            return
          }
        }
      }
      jobs = retryJobs(request)
    } catch { /* Keep the local uncertainty if status is temporarily unavailable. */ }
  }
  if (!openVideoRetry(request, jobs)) await runVideoRequests(request)
}
async function confirmVideoRetry(confirmed: boolean) {
  const request = pendingVideoRetry.value
  if (!request || !isSelectedEpisode(request.projectId, request.episodeId)) return
  pendingVideoRetry.value = null
  dialog.value = null
  const retry = { ...request, cardIds: confirmed ? request.cardIds : request.cardIds.filter(id => !request.jobs.has(id)) }
  retry.cardIds = readyVideoCardIds(retry)
  if (retry.cardIds.length) await runVideoRequests(retry, confirmed ? request.jobs : undefined)
}
function reportVideoError(projectId: string, episodeId: string, message: string) {
  if (!alive) return
  if (isSelectedEpisode(projectId, episodeId)) return toast.error(message)
  const project = projects.value.find(item => item.id === projectId)
  const episode = project?.episodes.find(item => item.id === episodeId)
  const source = [project?.title, episode?.number ? `第${episode.number}集` : episode?.title].filter(Boolean).join(' · ')
  toast.error(`${source || '原分集'}：${message}`)
}
async function refreshVideoEpisodeAfterTaskUpdate(projectId: string, episodeId: string) {
  try {
    await refreshProject(projectId, episodeId, AbortSignal.any([requestController.signal, AbortSignal.timeout(8000)]))
  } catch { /* The next episode activity refresh will update the cached snapshot. */ }
}
async function runVideoRequests(request: VideoGenerationRequest, approvedJobs?: Map<string, string>) {
  const { projectId, episodeId } = request
  const scope = `${projectId}/${episodeId}`
  const episode = videoEpisode(projectId, episodeId)
  if (!alive || !episode || !isSelectedEpisode(projectId, episodeId) || videoModelLoading.value || videoSelectionPending.value ||
      cancelingVideo.value.has(scope) || request.cardIds.some(id => videoRunForCard(scope, id) || cancelingVideo.value.has(`${scope}/${id}`))) return
  const run = startVideoRun({
    id: previewId('video-request'), scope, cardIds: request.cardIds,
    promptMode: request.promptMode, allowMissingReferences: request.allowMissingReferences,
  })
  const canContinue = () => alive && !run.controller.signal.aborted && !!videoEpisode(projectId, episodeId)
  const initialTasks = indexVideoTasksForGeneration(episode.tasks)
  async function submit(cardId: string): Promise<'needs-approval' | undefined> {
    if (!canContinue()) return
    const current = videoEpisode(projectId, episodeId)
    const card = current?.cards.find(item => item.id === cardId)
    if (!current || !card) return
    if (request.skipCompleted && officialScriptVideoUrl(card)) return
    const task = indexVideoTasksForGeneration(current.tasks).get(cardId)
    if (task?.status === 'processing') return
    if (task && isVideoDeliveryRecovery(task) && !request.forceRegenerate) {
      await recoverFailedVideo(projectId, episodeId, task)
      return
    }
    const uncertainJob = retryJobs({ ...request, cardIds: [cardId] }).get(cardId)
    const approved = !!uncertainJob && approvedJobs?.get(cardId) === uncertainJob
    if (uncertainJob && !approved) return 'needs-approval'
    return generateCard(card, projectId, episodeId, approved, request.durations?.[cardId], run)
  }

  const queuePath = `/projects/${projectId}/episodes/${episodeId}/video-queue`
  const toReserve = request.cardIds.filter(id => initialTasks.get(id)?.status !== 'processing' && (request.forceRegenerate || !isVideoDeliveryRecovery(initialTasks.get(id))))
  let reserved = false, renewing = false
  let keepQueue: ReturnType<typeof setInterval> | undefined
  try {
    await enqueueVideoSubmission(scope, async () => {
      if (canContinue()) await saveProjectNow(projectId)
    })
    if (!canContinue()) return
    if (toReserve.length) {
      await scriptVideoRequest(queuePath, 'POST', { requestId: run.id, cardIds: toReserve }, run.controller.signal)
      reserved = true
      for (const id of toReserve) run.waitingToSubmit.add(id)
      if (!canContinue()) return
      keepQueue = setInterval(async () => {
        if (renewing || run.controller.signal.aborted) return
        const waiting = [...run.waitingToSubmit]
        if (!waiting.length) return
        renewing = true
        try { await scriptVideoRequest(queuePath, 'POST', { requestId: run.id, cardIds: waiting }, run.controller.signal) }
        catch { /* The submit endpoint validates reservations atomically. */ }
        finally { renewing = false }
      }, 30_000)
    }
    if (request.useSceneBatch || request.cardIds.length > 1) {
      const current = videoEpisode(projectId, episodeId)
      const saved = projects.value.find(item => item.id === projectId)
      if (saved && current && current.modelConfigId && current.modelName && current.modelMaxDuration > 0) {
        const needsApproval: string[] = []
        const recoveryTasks: Task[] = []
        const batchItems: Array<{
          cardId: string
          expectedCardVersion: number
          duration?: number
          resolution: string
          confirmRetryAfterUnknown?: boolean
        }> = []

        for (const id of request.cardIds) {
          const card = current.cards.find(item => item.id === id)
          if (!card) continue
          if (request.skipCompleted && officialScriptVideoUrl(card)) continue
          const task = indexVideoTasksForGeneration(current.tasks).get(id)
          if (task?.status === 'processing') continue
          if (task && isVideoDeliveryRecovery(task) && !request.forceRegenerate) {
            recoveryTasks.push(task)
            continue
          }
          const uncertainJob = retryJobs({ ...request, cardIds: [id] }).get(id)
          const approved = !!uncertainJob && approvedJobs?.get(id) === uncertainJob
          if (uncertainJob && !approved) {
            needsApproval.push(id)
            continue
          }
          const dur = request.durations?.[id]
          const durIssue = videoDurationIssue(current, dur ?? resolveScriptVideoCardDuration(card))
          if (durIssue) {
            reportVideoError(projectId, episodeId, durIssue)
            continue
          }
          batchItems.push({
            cardId: card.id,
            expectedCardVersion: card.version,
            ...(dur !== undefined && { duration: dur }),
            resolution: effectiveVideoResolution(current, saved, card.id),
            ...(approved && { confirmRetryAfterUnknown: true }),
          })
        }

        for (const rTask of recoveryTasks) {
          await recoverFailedVideo(projectId, episodeId, rTask)
        }

        if (batchItems.length >= (request.useSceneBatch ? 1 : 2)) {
          for (const item of batchItems) run.cardStatuses.set(item.cardId, 'queued')
          const earlyRefreshTimer = setTimeout(() => {
            if (isSelectedEpisode(projectId, episodeId) && !run.controller.signal.aborted) requestActivityRefresh?.()
          }, 600)
          try {
            const batchRes = await scriptVideoRequest<{
              startedCount: number
              queuedCount: number
              skippedCompleted?: number
              startedCardIds?: string[]
              queuedCardIds?: string[]
              jimengDraftOnly?: boolean
            }>(`/projects/${projectId}/episodes/${episodeId}/video-batch`, 'POST', {
              requestId: run.id,
              configId: current.modelConfigId,
              model: current.modelName,
              aspectRatio: effectiveVideoAspectRatio(current, saved),
              promptMode: request.promptMode,
              ...(request.allowMissingReferences && { allowMissingReferences: true }),
              ...(request.skipCompleted && { skipCompleted: true }),
              items: batchItems,
            }, run.controller.signal)
            for (const item of batchItems) run.waitingToSubmit.delete(item.cardId)
            sharedActivity.value = mergeBatchResponseIntoActivity(sharedActivity.value, scope, batchRes)
            if (batchRes.startedCount === 0 && batchRes.queuedCount === 0 && (batchRes.skippedCompleted ?? 0) > 0) {
              toast.info('所选片段均已生成成片，已自动跳过。')
            } else if (batchRes.jimengDraftOnly) {
              const skippedText = (batchRes.skippedCompleted ?? 0) > 0 ? `，已跳过 ${batchRes.skippedCompleted} 段已出片` : ''
              const queueText = batchRes.queuedCount > 0 ? `；另有 ${batchRes.queuedCount} 段同场景后续将在前段回填成片后自动推草稿` : ''
              toast.info(`已推送 ${batchRes.startedCount} 段草稿到即梦画布，请在即梦网页端点击生成（完成后将自动同步回成片）${queueText}${skippedText}`)
            } else if (batchRes.queuedCount > 0) {
              const skippedText = (batchRes.skippedCompleted ?? 0) > 0 ? `，已自动跳过 ${batchRes.skippedCompleted} 段已出片` : ''
              toast.info(`已按场景智能排队：${batchRes.startedCount} 个场景首段并发生成中，${batchRes.queuedCount} 个同场景后续片段将在前段出片截尾帧后自动续抽${skippedText}`)
            } else if ((batchRes.skippedCompleted ?? 0) > 0) {
              toast.info(`已提交 ${batchRes.startedCount} 段未出片分镜，自动跳过 ${batchRes.skippedCompleted} 段已出片`)
            }
            await refreshVideoEpisodeAfterTaskUpdate(projectId, episodeId)
            if (isSelectedEpisode(projectId, episodeId)) requestActivityRefresh?.()
          } finally {
            clearTimeout(earlyRefreshTimer)
            for (const item of batchItems) {
              run.cardStatuses.delete(item.cardId)
              run.waitingToSubmit.delete(item.cardId)
            }
          }
          if (needsApproval.length && canContinue()) openVideoRetry({ ...request, cardIds: needsApproval })
          return
        }
        if (request.useSceneBatch) {
          if (needsApproval.length && canContinue()) openVideoRetry({ ...request, cardIds: needsApproval })
          return
        }
      }
    }

    const results = await Promise.all(request.cardIds.map(async id => {
      try {
        return await submit(id) === 'needs-approval' ? id : undefined
      } finally {
        run.cardStatuses.delete(id)
        run.waitingToSubmit.delete(id)
      }
    }))
    if (!canContinue()) return
    const needsApproval = results.filter(id => id !== undefined)
    if (needsApproval.length) openVideoRetry({ ...request, cardIds: needsApproval })
  } catch (error) {
    if (!run.controller.signal.aborted) reportVideoError(projectId, episodeId, error instanceof Error ? error.message : '生成任务未提交')
  } finally {
    clearInterval(keepQueue)
    if (reserved) void scriptVideoRequest(queuePath, 'DELETE', { requestId: run.id }).catch(() => {})
    if (isSelectedEpisode(projectId, episodeId)) requestActivityRefresh?.()
    finishVideoRun(run)
  }
}
async function recoverFailedVideo(projectId: string, episodeId: string, task: Task) {
  const taskId = task.taskId
  if (!taskId || taskActions.value.has(task.id)) return
  taskActions.value.add(task.id)
  try {
    await scriptVideoRequest(`/projects/${projectId}/video/${taskId}/recover`, 'POST')
    await refreshVideoEpisodeAfterTaskUpdate(projectId, episodeId)
  } catch (error) {
    reportVideoError(projectId, episodeId, error instanceof Error ? error.message : '恢复视频任务失败')
  } finally {
    taskActions.value.delete(task.id)
  }
}
const multiEpisodeBatchModal = ref<InstanceType<typeof ScriptVideoMultiEpisodeBatchModal> | null>(null)
const cardVideoUploadInput = ref<HTMLInputElement | null>(null)
const pendingCardVideoUploadTarget = ref<{ projectId: string; episodeId: string; cardId: string; cardTitle: string; segmentNumber: number } | null>(null)
const uploadingCardVideoId = ref('')
function triggerCardVideoUpload(card: PreviewCard) {
  if (!requireSharedProjectEdit() || uploadingCardVideoId.value) return
  const segIndex = cards.value.findIndex(item => item.id === card.id)
  pendingCardVideoUploadTarget.value = {
    projectId: currentProject.value.id,
    episodeId: currentEpisode.value.id,
    cardId: card.id,
    cardTitle: card.title,
    segmentNumber: segIndex >= 0 ? segIndex + 1 : 1,
  }
  const el = cardVideoUploadInput.value
  if (el) {
    el.value = ''
    el.click()
  }
}
async function onCardVideoFileSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  const target = pendingCardVideoUploadTarget.value
  pendingCardVideoUploadTarget.value = null
  if (!file || !target) return
  uploadingCardVideoId.value = target.cardId
  try {
    await saveProjectNow(target.projectId)
    const res = await uploadScriptVideoCardFile({
      projectId: target.projectId,
      episodeId: target.episodeId,
      cardId: target.cardId,
      file,
    })
    await refreshVideoEpisodeAfterTaskUpdate(target.projectId, target.episodeId)
    toast.success(
      res.replaced
        ? `第 ${target.segmentNumber} 段视频已替换（原版本仍保留在版本记录中）`
        : `第 ${target.segmentNumber} 段视频已上传`,
    )
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '上传视频失败，请重试')
  } finally {
    if (uploadingCardVideoId.value === target.cardId) uploadingCardVideoId.value = ''
  }
}
async function openMultiEpisodeVideoBatch() {
  if (!requireSharedProjectEdit()) return
  if (videoModelLoading.value || videoSelectionPending.value) {
    toast.info('正在读取视频模型，请稍后再试')
    return
  }
  if (!navigator.onLine) {
    toast.info('联网后可生成视频')
    return
  }
  if (!currentEpisode.value.modelConfigId || !currentEpisode.value.modelName) {
    toast.info('请先在上方「生成设置」中选择视频模型')
    return
  }
  await saveProjectNow(currentProject.value.id)
  if (!alive) return
  multiEpisodeBatchModal.value?.open()
}
async function onMultiEpisodeBatchUpdated() {
  requestActivityRefresh?.()
  await refreshVideoEpisodeAfterTaskUpdate(currentProject.value.id, currentEpisode.value.id)
}
function videoDurationIssue(episode: PreviewEpisode, duration: number) {
  const max = Math.min(30, episode.modelMaxDuration)
  const min = episode.modelMinDuration ?? 0
  const seconds = scriptVideoModelDuration(duration, episode.modelWholeSeconds)
  if (seconds > max) return `当前模型单次最多 ${max} 秒，请调整生成时长，或在镜头切点拆分本段。`
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds < min) return `当前模型的最短生成时长为 ${Math.max(1, min)} 秒。`
  return ''
}
async function generateCard(
  card: PreviewCard,
  projectId: string,
  episodeId: string,
  confirmedRetry: boolean,
  duration: number | undefined,
  run: VideoRun,
): Promise<'needs-approval' | undefined> {
  const voiceReplacement = pendingAudioEdits(projectId)
  if (voiceReplacement) await voiceReplacement
  if (!alive || run.controller.signal.aborted) return
  const project = projects.value.find((item) => item.id === projectId)!
  const episode = project?.episodes.find((item) => item.id === episodeId)
  if (!project || !episode) return
  if (
    !episode.modelConfigId ||
    !episode.modelName ||
    episode.modelMaxDuration <= 0
  ) {
    reportVideoError(projectId, episodeId, '请先选择已配置的视频模型')
    return
  }
  const durationIssue = videoDurationIssue(episode, duration ?? resolveScriptVideoCardDuration(card))
  if (durationIssue) {
    reportVideoError(projectId, episodeId, durationIssue)
    return
  }
  const { promptMode } = run
  const options = deliveryOptions(project, episode, promptMode)
  let imageCount: number
  let voiceCount: number
  try {
    const delivered = buildScriptVideoDelivery(card, project.assets, { ...options, allowMissingReferences: run.allowMissingReferences })
    imageCount = delivered.images?.length ?? 0
    voiceCount = delivered.voices?.length ?? 0
  } catch (error: any) {
    reportVideoError(projectId, episodeId, error.message)
    return
  }
  if (episode.modelMaxReferences !== null && episode.modelMaxReferences !== undefined && imageCount > episode.modelMaxReferences) {
    reportVideoError(projectId, episodeId, `当前模型最多支持 ${episode.modelMaxReferences} 张参考图（本段已包含 ${imageCount} 张），请调整本段资产或模型`)
    return
  }
  if (episode.modelMaxAudioReferences !== null && voiceCount > (episode.modelMaxAudioReferences || 0)) {
    reportVideoError(projectId, episodeId, episode.modelMaxAudioReferences
      ? `当前模型最多支持 ${episode.modelMaxAudioReferences} 段角色声音参考，请调整片段或模型`
      : '当前模型不支持角色声音参考，请选择支持音频参考的视频模型')
    return
  }
  if (episode.modelMaxTotalReferences !== null && episode.modelMaxTotalReferences !== undefined &&
      imageCount + voiceCount + (card.referenceVideos?.length ?? 0) > episode.modelMaxTotalReferences) {
    reportVideoError(projectId, episodeId, `当前模型最多支持 ${episode.modelMaxTotalReferences} 项参考素材，请调整本段资产或模型`)
    return
  }
  if (card.manuallyAdded) {
    if (card.finalPromptEdit ? !card.finalPromptEdit.text.trim() : !hasScriptVideoPromptBody(card.prompt, options.stylePreset)) {
      reportVideoError(projectId, episodeId, '请先输入本段视频提示词')
      return
    }
  } else {
    const preflight = validatePreviewCards([card], project.assets, options)
    if (!preflight.ok) {
      reportVideoError(projectId, episodeId,
        preflight.issues.find((issue) => issue.level === 'ERROR')?.message ||
          '分镜需要调整',
      )
      return
    }
  }
  try {
    const result = await enqueueVideoSubmission(run.scope, async () => {
      if (!alive || run.controller.signal.aborted) return
      run.cardStatuses.set(card.id, 'generating')
      await saveProjectNow(project.id)
      if (!alive || run.controller.signal.aborted) return
      const saved = projects.value.find(item => item.id === projectId)
      const current = saved?.episodes.find(item => item.id === episodeId)
      const latest = current?.cards.find(item => item.id === card.id)
      if (!saved || !current || !latest) return
      const savedDurationIssue = videoDurationIssue(current, duration ?? resolveScriptVideoCardDuration(latest))
      if (savedDurationIssue) {
        reportVideoError(projectId, episodeId, savedDurationIssue)
        return
      }
      const materialWarning = videoMaterialWarning(latest, saved.assets, deliveryOptions(saved, current, promptMode), run.allowMissingReferences)
      if (materialWarning) {
        reportVideoError(projectId, episodeId, materialWarning)
        return
      }
      const path = `/projects/${project.id}/episodes/${episode.id}/cards/${card.id}/video`
      const payload = {
        expectedCardVersion: latest.version,
        configId: current.modelConfigId,
        model: current.modelName,
        aspectRatio: effectiveVideoAspectRatio(current, saved),
        resolution: effectiveVideoResolution(current, saved, latest.id),
        requestId: run.id,
        promptMode,
        ...(run.allowMissingReferences && { allowMissingReferences: true }),
        ...(duration === undefined ? {} : { duration }),
        ...(confirmedRetry ? { confirmRetryAfterUnknown: true } : {}),
      }
      run.waitingToSubmit.delete(card.id)
      return scriptVideoRequest<{ taskId: number; jimengDraft?: { projectId: string; nodeId: string; canvasUrl: string } }>(path, 'POST', payload)
    })
    if (!result || run.controller.signal.aborted) return
    if (result.jimengDraft && isSelectedEpisode(projectId, episodeId)) {
      toast.info('草稿已推送至即梦画布，请在即梦网页端点击生成，完成后本页将自动同步成片。')
    }
    await refreshVideoEpisodeAfterTaskUpdate(project.id, episodeId)
  } catch (error: any) {
    if (run.controller.signal.aborted || error instanceof ScriptVideoRequestError && error.code === 'CANCELED') return
    if (
      error instanceof ScriptVideoRequestError &&
      (error.code === 'SUBMISSION_UNKNOWN' || error.code === 'DELIVERY_FAILED')
    ) {
      try {
        await refreshProject(project.id, episodeId)
        if (error.status === 409 && retryJobs({ projectId, episodeId, cardIds: [card.id] }).size) return 'needs-approval'
      } catch {
        reportVideoError(projectId, episodeId, '任务列表更新失败，刷新项目可重新读取')
      }
    }
    reportVideoError(projectId, episodeId, videoTaskError({ code: error.code, error: error.message }) || '视频提交失败')
  }
}
function deliveryOptions(project: PreviewProject, episode: PreviewEpisode, promptMode?: ScriptVideoPromptMode) {
  const plannedIds = episode.assetPlan?.assetIds ?? episode.allowedAssetIds
  const hasSourceEpisodes = !plannedIds &&
    project.assets.some(asset => Array.isArray(asset.sourceEpisodes) && asset.sourceEpisodes.length > 0)
  const episodeAssetIds = plannedIds
    ? [...plannedIds]
    : hasSourceEpisodes
      ? (() => {
          const cardIds = new Set((episode.cards ?? []).flatMap(card => [...(card.assetIds ?? []), ...(card.manualAssetIds ?? [])]))
          return project.assets
            .filter(asset => cardIds.has(asset.id) || asset.sourceEpisodes?.includes(episode.number))
            .map(asset => asset.id)
        })()
      : undefined
  return {
    model: episode.modelName, provider: episode.modelProvider,
    stylePreset: episode.production?.stylePreset || project.settings?.stylePreset,
    cast: episode.production?.characters,
    promptMode,
    ...(episodeAssetIds && { episodeAssetIds }),
  }
}
function manualVideoReferenceChoices(card: PreviewCard) {
  return [card.referenceFrameSettings?.tail, ...Object.values(card.referenceFrameSettings?.lighting ?? {}), ...Object.values(card.referenceFrameSettings?.frames ?? {})]
    .flatMap(choice => choice?.mode === 'manual' ? [choice] : [])
}
async function deliveryContinuations(project: PreviewProject, episode: PreviewEpisode, cards: PreviewCard[], promptMode: ScriptVideoPromptMode) {
  const cardIds = cards.filter(card => manualVideoReferenceChoices(card).length > 0).map(card => card.id)
  if (!cardIds.length) return { continuations: {}, lightingRanges: {} }
  await saveProjectNow(project.id)
  const prepared = await scriptVideoRequest<{
    continuations: Record<string, ScriptVideoContinuation>; lightingRanges?: Record<string, ScriptVideoLightingRange[]>
  }>(
    `/projects/${project.id}/episodes/${episode.id}/continuations`, 'POST', {
      cardIds, ...(episode.modelConfigId && episode.modelName && { configId: episode.modelConfigId, model: episode.modelName }),
      promptMode,
    },
  )
  return { continuations: prepared.continuations, lightingRanges: prepared.lightingRanges ?? {} }
}
function draftFinalPrompt(project: PreviewProject, episode: PreviewEpisode, card: PreviewCard, duration: number | undefined, saveWarning: string, promptMode: ScriptVideoPromptMode): FinalPromptDelivery {
  const options = deliveryOptions(project, episode, promptMode)
  if (!card.finalPromptEdit && !hasScriptVideoPromptBody(card.prompt, options.stylePreset)) throw new Error('本段还没有视频提示词')
  const effectiveDuration = scriptVideoModelDuration(duration ?? card.duration, episode.modelWholeSeconds)
  const delivery = buildScriptVideoDelivery(card, project.assets, { ...options, duration: effectiveDuration || undefined, preview: true })
  const { imageTag, audioTag, videoTag } = scriptVideoDeliveryTags(options)
  const imageOffset = options.provider === 'jimeng' ? delivery.images.length : 0
  const videos = delivery.videos ?? []
  const prompt = options.provider === 'jimeng'
    ? formatJimengScriptPrompt(delivery.prompt, imageOffset, delivery.voices.length, videos.length)
    : delivery.prompt
  const { prefix, style } = splitScriptVideoPromptStyle(prompt, options.stylePreset)
  const { bodyStart } = splitScriptVideoDeliveryPrefix(prompt, { stylePreset: options.stylePreset })
  function reference(index: number, tag: string, name: string, url: string): FinalPromptReference {
    const local = /^\/?static\/[^?#%\\\0]+$/u.test(url) && !url.split('/').some(part => part === '.' || part === '..')
    return { index, tag, name, url: local ? '/' + url.replace(/^\//u, '') : '' }
  }
  return {
    source: 'draft', prompt,
    ...(bodyStart > 0 && { bodyStart }),
    ...(style && { style: { ...style, bodyStart: prefix.length } }),
    images: delivery.images.map((asset, i) => ({ ...reference(i + 1, imageTag(i + 1), asset.name, asset.image), key: `image:${asset.id}` })),
    ...(videos.length && { videos: videos.map(({ key, name, url }, i) => {
      const index = imageOffset + i + 1
      return { ...reference(index, videoTag(index), name, url), key }
    }) }),
    audios: delivery.voices.map(({ asset, roles }, i) => {
      const index = imageOffset + (options.provider === 'jimeng' ? videos.length : 0) + i + 1
      return reference(index, audioTag(index), roles.map(role => role.name).join('、'), asset.voiceAudio!.url)
    }),
    missingVoices: delivery.missingVoices,
    warnings: [...new Set([saveWarning, ...(delivery.warnings || [])])],
    ...(manualVideoReferenceChoices(card).length > 0 && { pending: '本机草稿未核对已选参考帧，需同步后确认。' }),
  }
}
async function loadFinalPrompt(
  projectId: string, episodeId: string, cardId: string, promptMode: ScriptVideoPromptMode,
  signal: AbortSignal, active: () => boolean,
): Promise<FinalPromptDelivery | undefined> {
  const path = `/projects/${projectId}/episodes/${episodeId}/final-prompt`
  const voiceReplacement = pendingAudioEdits(projectId)
  if (voiceReplacement) await voiceReplacement
  if (!active()) return
  let saveWarning: ScriptVideoRequestError | undefined
  if (writeStatus(projectId) || saveQueues.has(projectId)) {
    try { await saveProjectNow(projectId) }
    catch (error) {
      if (!(error instanceof ScriptVideoRequestError && error.status === 409 && error.code === 'ASSET_REMOVED')) throw error
      saveWarning = error
    }
  }
  if (!active()) return
  const episode = currentEpisode.value, project = currentProject.value
  const card = episode.cards.find(item => item.id === cardId)
  if (!card) throw new Error('分镜已变更，请重新选择片段')
  const duration = episode.videoDurations?.[cardId]
  if (saveWarning) return draftFinalPrompt(project, episode, card, duration, saveWarning.message, promptMode)
  const hasModel = episode.modelConfigId && episode.modelName
  const delivery = await scriptVideoRequest<FinalPromptDelivery>(path, 'POST', {
    cardId, cardVersion: card.version,
    ...(hasModel && { configId: episode.modelConfigId, model: episode.modelName,
      aspectRatio: effectiveVideoAspectRatio(episode, project), resolution: effectiveVideoResolution(episode, project, cardId) }),
    ...(duration !== undefined && { duration }),
    promptMode,
  }, signal)
  if (!delivery.prompt && !card.finalPromptEdit) throw new Error('本段还没有视频提示词')
  return delivery
}
async function resolveCurrentFinalPrompt() {
  const card = selectedCard.value
  if (!card) return
  const projectId = currentProject.value.id, episodeId = currentEpisode.value.id, cardId = card.id
  const mode = videoPromptMode.value
  const active = () => alive && currentProject.value.id === projectId && currentEpisode.value.id === episodeId &&
    selectedCard.value?.id === cardId && videoPromptMode.value === mode
  const delivery = await loadFinalPrompt(projectId, episodeId, cardId, mode, requestController.signal, active)
  return active() ? delivery : undefined
}
function checkForAction(list: PreviewCard[], promptMode?: ScriptVideoPromptMode) {
  const result = validatePreviewCards(list, assets.value, {
    ...deliveryOptions(currentProject.value, currentEpisode.value, promptMode),
    script: confirmedScript.value, episodeNumber: currentEpisode.value.number, production: currentEpisode.value.production,
    scope: 'card',
  })
  if (result.ok) return true
  validation.value = result
  validationScope.value = `${projectTitle.value} · 第 ${currentEpisode.value.number} 集`
  dialog.value = 'validation'
  toast.error('发现需要调整的片段，请查看提示')
  return false
}
async function exportCards(list: PreviewCard[]) {
  const promptMode = videoPromptMode.value
  if (!list.length || exporting.value || !checkForAction(list, promptMode)) return
  const projectId = currentProject.value.id, episodeId = currentEpisode.value.id
  const requestedIds = new Set(list.map(card => card.id))
  exporting.value = true
  try {
    await saveProjectNow(projectId)
    const project = projects.value.find(item => item.id === projectId)!
    const episode = project.episodes.find(item => item.id === episodeId)!
    const exportAssets = JSON.parse(JSON.stringify(project.assets)) as PreviewAsset[]
    const episodeCards = JSON.parse(JSON.stringify(episode.cards)) as PreviewCard[]
    const exportList = episodeCards.filter(card => requestedIds.has(card.id))
    if (!exportList.length || exportList.length !== requestedIds.size) throw new Error('分镜已变更，请重新选择要导出的片段')
    const { continuations, lightingRanges } = await deliveryContinuations(project, episode, exportList, promptMode)
    const exportContext = JSON.parse(JSON.stringify({
      production: episode.production, episodeCards,
      delivery: deliveryOptions(project, episode, promptMode), continuations, lightingRanges,
    }))
    const name = `${project.title}-第${episode.number}集`
    const validated = await scriptVideoRequest<{ referenceImages?: Record<string, string> }>(
      `/projects/${projectId}/episodes/${episodeId}/validate`, 'POST', {
        expectedRevision: project.revision,
        prepareReferenceImages: true,
        promptMode,
        ...(exportList.length === episodeCards.length ? {} : { cardIds: [...requestedIds] }),
      },
    )
    exportContext.referenceImages = validated.referenceImages
    await exportPreviewPackage(exportList, exportAssets, `${name}-视频交付.zip`, exportContext)
    toast.success('交付文件已导出')
  } catch (error: any) {
    toast.error(error.message || '导出失败，请重试')
  } finally {
    exporting.value = false
  }
}
function sourceChapterCount(chapters: NonNullable<PreviewEpisode['sourceChapters']>) {
  return new Set(chapters.map(chapter => chapter.sourcePath || chapter.title)).size
}
function uniqueName(name: string, except?: string, collection = assets.value) {
  let next = name,
    suffix = 2
  while (collection.some((a) => a.id !== except && a.name === next))
    next = `${name}-${suffix++}`
  return next
}
function promptAudioName(name: string) {
  const label = name.replaceAll('@', ' ').trim() || '自定义音频'
  return /^(?:音频|图片)\s*\d/u.test(label.normalize('NFKC')) ? `素材-${label}` : label
}
function validReferenceAudio(file: File) {
  const error = referenceAudioError(file)
  if (!error) return true
  toast.error(error)
  return false
}
async function uploadReferenceAudio(file: File) {
  const { url } = await uploadAPI.audio(file)
  return {
    url, name: file.name,
    mimeType: file.type.startsWith('audio/') ? file.type : undefined,
  }
}
const uploadingPromptMedia = ref(new Map<string, 'image' | 'audio'>())
async function uploadPromptMedia(file: File, kind: 'image' | 'audio') {
  const projectId = currentProject.value.id
  const episodeId = currentEpisode.value.id
  const cardId = selectedCard.value?.id
  if (!cardId || uploadingPromptMedia.value.has(projectId) || !requireSharedProjectEdit()) return
  if (kind === 'audio') {
    if (!validReferenceAudio(file)) return
  } else if (!file.size || !/\.(?:png|jpe?g|webp)$/iu.test(file.name) ||
    file.type && !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    toast.error('请选择 PNG、JPEG 或 WebP 图片')
    return
  }
  const label = kind === 'audio' ? '音频' : '图片'
  uploadingPromptMedia.value.set(projectId, kind)
  try {
    const media = kind === 'audio'
      ? { kind: 'audio' as const, image: '', voiceAudio: await uploadReferenceAudio(file) }
      : { kind: 'prop' as const, image: (await uploadAPI.image(await prepareImageUpload(file))).url }
    const project = projects.value.find(item => item.id === projectId)
    if (!alive || !project) return
    const stem = file.name.replace(/\.[^.]+$/u, '').trim()
    const name = uniqueName(kind === 'audio' ? promptAudioName(stem) : stem.replaceAll('@', '＠') || '自定义图片', undefined, project.assets)
    const asset: PreviewAsset = { id: previewId('asset'), name, sourcePath: file.name, requiresPromptMention: true, ...media }
    project.assets.push(asset)
    const episode = project.episodes.find(item => item.id === episodeId)
    const card = episode?.cards.find(item => item.id === cardId)
    if (episode && card) updateCard({ ...card, assetIds: [...card.assetIds, asset.id],
      manualAssetIds: [...(card.manualAssetIds ?? []), asset.id] }, episode)
    await saveProjectNow(projectId)
    toast.success(card ? `已加入本段参考素材，输入 @${name} 引用` : `${label}已保存到项目资产，输入 @${name} 引用`)
  } catch (error) {
    toast.error(error instanceof Error ? error.message : `${label}上传失败`)
  } finally {
    uploadingPromptMedia.value.delete(projectId)
  }
}
async function importAssetFiles(
  files?: FileList | File[] | null,
  project = currentProject.value,
) {
  if (!files?.length || assetImporting.value || !requireSharedProjectEdit()) return
  if (!alive || !projects.value.some((item) => item.id === project.id)) return
  const fileList = Array.from(files)
  assetImporting.value = true
  assetImportProgress.value = {
    phase: 'reading',
    label: '1/3 正在读取素材文件…',
    currentName: fileList[0]?.name || '',
    done: 0,
    total: fileList.length,
    percent: 0,
    created: 0,
    filled: 0,
    duplicated: 0,
    failed: 0,
  }
  try {
    const result = await importPreviewAssets(fileList, {
      onProgress(progress) {
        if (!alive) return
        const readPercent = progress.inArchive
          ? null
          : progress.total
            ? Math.min(20, Math.round((progress.processed / progress.total) * 20))
            : 0
        assetImportProgress.value = {
          phase: 'reading',
          label: progress.inArchive
            ? `1/3 正在解压 ZIP（已识别 ${progress.foundImages} 张图片）…`
            : '1/3 正在读取素材文件…',
          currentName: progress.currentName,
          done: progress.inArchive ? progress.foundImages : progress.processed,
          total: progress.inArchive ? 0 : progress.total,
          percent: readPercent,
          created: 0,
          filled: 0,
          duplicated: 0,
          failed: 0,
        }
      },
    })
    if (!alive || !projects.value.some((item) => item.id === project.id)) {
      result.assets.forEach(releaseAssetImage)
      return
    }
    const plan = planPreviewAssetImport(result.assets, project.assets)
    plan.duplicates.forEach(item => releaseAssetImage(item.asset))
    const queue = [
      ...plan.create.map(asset => ({ mode: 'create' as const, asset })),
      ...plan.fillExisting.map(item => ({ mode: 'fill' as const, targetId: item.targetId, targetName: item.targetName, asset: item.asset })),
    ]
    const uploaded: PreviewAsset[] = []
    const filled: Array<{ targetId: string; targetName: string; sourcePath: string; kind: PreviewAsset['kind']; url: string }> = []
    let uploadCursor = 0
    let uploadDone = 0
    let uploadFailed = 0
    const duplicatedCount = plan.duplicates.length

    if (queue.length) {
      assetImportProgress.value = {
        phase: 'uploading',
        label: '2/3 正在压缩并上传图片…',
        currentName: queue[0]!.asset.name,
        done: 0,
        total: queue.length,
        percent: 20,
        created: 0,
        filled: 0,
        duplicated: duplicatedCount,
        failed: 0,
      }
      await Promise.all(
        Array.from({ length: Math.min(4, queue.length) }, async () => {
          while (uploadCursor < queue.length) {
            const task = queue[uploadCursor++]!
            const asset = task.asset
            if (alive && assetImportProgress.value) {
              assetImportProgress.value = {
                ...assetImportProgress.value,
                currentName: asset.name,
              }
            }
            try {
              const blob = await (await fetch(asset.image)).blob()
              const extension = blob.type.includes('jpeg')
                ? 'jpg'
                : blob.type.includes('webp')
                  ? 'webp'
                  : 'png'
              const uploadedFile = await uploadAPI.image(
                await prepareImageUpload(new File([blob], `${asset.name}.${extension}`, {
                  type: blob.type,
                })),
              )
              if (task.mode === 'create') {
                uploaded.push({
                  ...asset,
                  id: previewId('asset'),
                  image: uploadedFile.url,
                })
              } else {
                filled.push({
                  targetId: task.targetId,
                  targetName: task.targetName,
                  sourcePath: asset.sourcePath,
                  kind: asset.kind,
                  url: uploadedFile.url,
                })
              }
            } catch (error: any) {
              uploadFailed++
              result.errors.push(
                `${asset.sourcePath}: ${error.message || '上传失败'}`,
              )
            } finally {
              releaseAssetImage(asset)
              uploadDone++
              if (alive) {
                assetImportProgress.value = {
                  phase: 'uploading',
                  label: '2/3 正在压缩并上传图片…',
                  currentName: asset.name,
                  done: uploadDone,
                  total: queue.length,
                  percent: 20 + Math.round((uploadDone / queue.length) * 75),
                  created: uploaded.length,
                  filled: filled.length,
                  duplicated: duplicatedCount,
                  failed: uploadFailed,
                }
              }
            }
          }
        }),
      )
    }
    if (!alive || !requireSharedProjectEdit()) return
    const appliedFilled: typeof filled = []
    if (uploaded.length || filled.length) {
      assetImportProgress.value = {
        phase: 'saving',
        label: '3/3 正在保存资产到项目…',
        currentName: '',
        done: queue.length,
        total: queue.length,
        percent: 98,
        created: uploaded.length,
        filled: filled.length,
        duplicated: duplicatedCount,
        failed: uploadFailed,
      }
      for (const item of filled) {
        const existing = project.assets.find(asset => asset.id === item.targetId)
        if (!existing || existing.image) continue
        existing.image = item.url
        existing.imageStatus = undefined
        existing.imageError = undefined
        appliedFilled.push(item)
      }
      if (uploaded.length) project.assets.push(...uploaded)
      if (uploaded.length || appliedFilled.length) await saveProjectNow(project.id)
    }
    const counts = uploaded.reduce<Record<string, number>>((sum, asset) => {
      const label = kindLabel(asset.kind)
      sum[label] = (sum[label] || 0) + 1
      return sum
    }, {})
    const summaryParts: string[] = []
    if (uploaded.length) {
      summaryParts.push(`新增 ${uploaded.length} 张（${Object.entries(counts).map(([kind, count]) => `${kind} ${count}`).join(' / ')}）`)
    }
    if (appliedFilled.length) summaryParts.push(`同名补图 ${appliedFilled.length} 张`)
    if (duplicatedCount) summaryParts.push(`去重跳过 ${duplicatedCount} 张`)
    if (result.skipped.length) summaryParts.push(`跳过 ${result.skipped.length} 个非图片或隐藏文件`)
    const summary = summaryParts.join(' · ') || '没有可导入的图片'
    assetReports.value[project.id] = {
      title: '资产包导入结果',
      summary,
      details: [
        ...uploaded.map(
          (asset) =>
            `新增 · ${kindLabel(asset.kind)} · ${asset.sourcePath} → @${asset.name}`,
        ),
        ...appliedFilled.map(
          (item) =>
            `补图 · ${kindLabel(item.kind)} · ${item.sourcePath} → @${item.targetName}`,
        ),
        ...plan.duplicates.map(
          (item) =>
            `去重跳过（${item.reason === 'existing' ? '项目中已存在' : '本次重复'}）：${item.asset.sourcePath} → @${item.existingName}`,
        ),
        ...result.skipped.map((path) => `已跳过：${path}`),
      ],
      errors: result.errors,
    }
    const importedTotal = uploaded.length + appliedFilled.length
    if (importedTotal) {
      const extra = [
        appliedFilled.length ? `补图 ${appliedFilled.length} 张` : '',
        duplicatedCount ? `去重跳过 ${duplicatedCount} 张` : '',
      ].filter(Boolean).join('，')
      toast.success(`已向《${project.title}》导入 ${importedTotal} 张资产图${extra ? `（${extra}）` : ''}`)
    } else if (duplicatedCount) {
      toast.info(`所选 ${duplicatedCount} 张资产均已存在，已自动去重跳过`)
    } else {
      toast.info('没有可导入的图片，请查看导入结果')
    }
    if (result.errors.length)
      toast.error(`${result.errors.length} 项读取或上传失败，展开导入结果查看`)
  } catch (error) {
    const message = error instanceof Error ? error.message : '资产包读取失败'
    assetReports.value[project.id] = {
      title: '资产包导入结果',
      summary: '导入未完成',
      details: [],
      errors: [message],
    }
    toast.error(message)
  } finally {
    assetImporting.value = false
    assetImportProgress.value = null
  }
}
async function importAssets(event: Event) {
  const input = event.target as HTMLInputElement
  try {
    await importAssetFiles(input.files)
  } finally {
    input.value = ''
  }
}
async function dropAssets(event: DragEvent) {
  const project = currentProject.value
  if (assetImporting.value) return
  // Capture entry handles synchronously before the browser clears the drag data store.
  const entries = Array.from(event.dataTransfer?.items || [])
    .map((item) => item.webkitGetAsEntry?.())
    .filter(Boolean) as FileSystemEntry[]
  const fallback = Array.from(event.dataTransfer?.files || [])
  if (!entries.length) return importAssetFiles(fallback)
  const files: File[] = []
  async function walk(entry: FileSystemEntry, parent = ''): Promise<void> {
    const path = `${parent}${entry.name}`
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      )
      Object.defineProperty(file, 'webkitRelativePath', { value: path })
      files.push(file)
      if (alive && assetImportProgress.value) {
        assetImportProgress.value = {
          ...assetImportProgress.value,
          done: files.length,
          currentName: entry.name,
          label: `正在扫描文件夹（已发现 ${files.length} 个文件）…`,
        }
      }
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        )
        if (!batch.length) break
        for (const child of batch) await walk(child, `${path}/`)
      }
    }
  }
  assetImporting.value = true
  assetImportProgress.value = {
    phase: 'scanning',
    label: '正在扫描文件夹…',
    currentName: '',
    done: 0,
    total: 0,
    percent: null,
    created: 0,
    filled: 0,
    duplicated: 0,
    failed: 0,
  }
  try {
    for (const entry of entries) await walk(entry)
    assetImporting.value = false
    assetImportProgress.value = null
    await importAssetFiles(files, project)
  } catch {
    toast.error('文件夹读取失败，请使用“导入文件夹”选择素材目录')
  } finally {
    assetImporting.value = false
    assetImportProgress.value = null
  }
}
const replacingImages = ref(new Set<string>())
const replacingImagePreviews = ref<Record<string, string>>({})
const replacingImageErrors = ref<Record<string, string>>({})
function openAssetImageReplaceDialog(asset: PreviewAsset, event: MouseEvent) {
  if (asset.kind === 'audio' || replacingImages.value.has(asset.id) || assetImageRunning(asset) || !requireSharedProjectEdit()) return
  void loadCrossProjectImageLibrary()
  const subject = projectAssetPackages.value.find(group => group.versions.some(version => version.assetId === asset.id))
  void assetImageReplaceDialog.value?.open(
    {
      id: asset.id,
      name: asset.name,
      kind: asset.kind,
      image: asset.image,
      versionLabel: asset.versionLabel,
      subjectName: subject?.name || asset.name,
      aliases: asset.aliases,
    },
    event.currentTarget,
  )
}
async function replaceAssetImageFile(id: string, file: File) {
  if (!file || replacingImages.value.has(id) || !requireSharedProjectEdit()) return
  const projectId = currentProject.value.id
  const nextActive = new Set(replacingImages.value)
  nextActive.add(id)
  replacingImages.value = nextActive
  if (replacingImageErrors.value[id]) {
    const { [id]: _removedError, ...restErrors } = replacingImageErrors.value
    replacingImageErrors.value = restErrors
  }
  const previewUrl = typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(file) : ''
  if (previewUrl) replacingImagePreviews.value = { ...replacingImagePreviews.value, [id]: previewUrl }
  try {
    const uploaded = await uploadAPI.image(await prepareImageUpload(file))
    const project = typeof localProject === 'function' ? localProject(projectId) : currentProject.value
    const asset = project?.assets.find(item => item.id === id)
    if (!asset) throw new Error('素材已移除')
    asset.image = uploaded.url
    await saveProjectNow(projectId)
    toast.success('素材图片已替换')
  } catch (error) {
    const message = error instanceof Error ? error.message : '图片替换失败'
    replacingImageErrors.value = { ...replacingImageErrors.value, [id]: message }
    toast.error(message)
  } finally {
    const remaining = new Set(replacingImages.value)
    remaining.delete(id)
    replacingImages.value = remaining
    if (previewUrl) {
      if (replacingImagePreviews.value[id] === previewUrl) {
        const { [id]: _removedPreview, ...restPreviews } = replacingImagePreviews.value
        replacingImagePreviews.value = restPreviews
      }
      if (typeof URL?.revokeObjectURL === 'function') URL.revokeObjectURL(previewUrl)
    }
  }
}
async function replaceAssetImageFromLibrary(id: string, chosen: { image: string; projectTitle: string; name: string }) {
  const nextUrl = chosen?.image?.trim()
  if (!nextUrl || replacingImages.value.has(id) || !requireSharedProjectEdit()) return
  const projectId = currentProject.value.id
  const project = typeof localProject === 'function' ? localProject(projectId) : currentProject.value
  const asset = project?.assets.find(item => item.id === id)
  if (!asset) {
    toast.error('素材已移除')
    return
  }
  const previousImage = asset.image
  const nextActive = new Set(replacingImages.value)
  nextActive.add(id)
  replacingImages.value = nextActive
  if (replacingImageErrors.value[id]) {
    const { [id]: _removedError, ...restErrors } = replacingImageErrors.value
    replacingImageErrors.value = restErrors
  }
  replacingImagePreviews.value = { ...replacingImagePreviews.value, [id]: nextUrl }
  try {
    asset.image = nextUrl
    await saveProjectNow(projectId)
    toast.success(chosen.projectTitle ? `已替换为「${chosen.projectTitle} · ${chosen.name}」的图片` : '素材图片已替换')
  } catch (error) {
    asset.image = previousImage
    const message = error instanceof Error ? error.message : '图片替换失败'
    replacingImageErrors.value = { ...replacingImageErrors.value, [id]: message }
    toast.error(message)
  } finally {
    const remaining = new Set(replacingImages.value)
    remaining.delete(id)
    replacingImages.value = remaining
    if (replacingImagePreviews.value[id] === nextUrl) {
      const { [id]: _removedPreview, ...restPreviews } = replacingImagePreviews.value
      replacingImagePreviews.value = restPreviews
    }
  }
}
async function replaceAssetImage(id: string, event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await replaceAssetImageFile(id, file)
}
function releaseAssetImage(asset: { image: string }) {
  if (asset.image.startsWith('blob:')) URL.revokeObjectURL(asset.image)
}
function saveAudioEdit(projectId: string, assetId: string, operation: 'upload' | 'save' | 'age',
  edit: () => Promise<void>, failureMessage: string,
) {
  const completion = Promise.resolve().then(edit).catch((error: unknown) => {
    toast.error(error instanceof Error ? error.message : failureMessage)
  }).finally(() => { voiceEdits.value.delete(assetId) })
  voiceEdits.value.set(assetId, { projectId, operation, completion })
  return completion
}
function replacePromptAudio(assetId: string, event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) return applyPickedAudio(assetId, { file })
}
function openAudioPicker(asset: PreviewAsset, event: MouseEvent) {
  if (!requireSharedProjectEdit() || voiceEditForAsset(asset) || voiceIsGenerating(asset)) return
  const shared = !!asset.voiceProfile && !asset.voiceProfile.audioConflict && voiceProfileAssets(asset).length > 1
  audioPicker.value?.open(asset, shared, event.currentTarget)
}
function applyPickedAudio(assetId: string, choice: PickedAudio) {
  const target = currentProject.value.assets.find(asset => asset.id === assetId)
  if (!target || !requireSharedProjectEdit() || voiceEditForAsset(target) || voiceIsGenerating(target)) return
  if ('file' in choice && !validReferenceAudio(choice.file)) return
  const next = () => 'file' in choice ? uploadReferenceAudio(choice.file) : choice.audio
  if (isVoiceAssetKind(target.kind)) return saveCharacterVoiceAudio(assetId, next, 'file' in choice ? 'upload' : 'save')
  if (target.kind !== 'audio') return
  const projectId = currentProject.value.id
  return saveAudioEdit(projectId, assetId, 'file' in choice ? 'upload' : 'save', async () => {
    const voiceAudio = await next()
    const project = projects.value.find(item => item.id === projectId)
    const asset = project?.assets.find(item => item.id === assetId && item.kind === 'audio')
    if (!alive || !project || !asset) return
    const hadAudio = Boolean(asset.voiceAudio?.url)
    asset.voiceAudio = voiceAudio
    await saveProjectNow(projectId)
    toast.success(hadAudio ? '素材音频已替换' : '素材音频已上传')
  }, '音频替换失败')
}
function changeAssetKind(asset: PreviewAsset, kind: string) {
  if ((asset.isCrowd ? 'crowd' : asset.kind) === kind || !['character', 'crowd', 'scene', 'prop', 'creature'].includes(kind) || !requireSharedProjectEdit()) return
  asset.kind = kind === 'crowd' ? 'character' : kind as PreviewAsset['kind']
  if (kind === 'crowd') {
    asset.isCrowd = true
    if (asset.imagePrompt) asset.imagePrompt = stripCharacterLayout(asset.imagePrompt)
  }
  else delete asset.isCrowd
  delete asset.subjectId
  if (asset.kind !== 'character' && asset.kind !== 'creature') {
    delete asset.voiceAudio
    delete asset.voiceMode
  }
}
function saveCharacterVoiceAudio(
  assetId: string, next: () => NonNullable<PreviewAsset['voiceAudio']> | null | Promise<NonNullable<PreviewAsset['voiceAudio']> | null>,
  operation: 'upload' | 'save' = 'save',
) {
  const project = currentProject.value
  const asset = project.assets.find(item => item.id === assetId)
  if (!episodeOpen.value || !asset || !isVoiceAssetKind(asset.kind) || voiceEditForAsset(asset) || voiceIsGenerating(asset)) return
  const episodeId = currentEpisode.value.id
  const expected = asset.voiceAudio ?? null
  return saveAudioEdit(project.id, assetId, operation, async () => {
    const value = await next()
    if (!alive) return
    const current = project.assets.find(item => item.id === assetId)
    if (!current || !isVoiceAssetKind(current.kind)) throw new Error('资产已移除')
    const currentSubject = (current.subjectId?.trim() || current.assetIdentity?.split(/[｜|]/u, 1)[0]?.trim() || '')
      .replace(/^subject-/u, '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
    const hasSharedSubjectVoice = !current.isCrowd && Boolean(currentSubject && project.assets.some(item =>
      item.id !== current.id && !item.isCrowd && item.kind === current.kind
      && (item.subjectId?.trim() || item.assetIdentity?.split(/[｜|]/u, 1)[0]?.trim() || '')
        .replace(/^subject-/u, '').normalize('NFKC').toLowerCase().replace(/\s+/gu, '') === currentSubject))
    if (current.voiceProfile || hasSharedSubjectVoice) {
      await saveProjectNow(project.id)
      const assetPath = `/projects/${encodeURIComponent(project.id)}/episodes/${encodeURIComponent(episodeId)}/assets/${encodeURIComponent(assetId)}`
      await scriptVideoRequest(`${assetPath}/voice`, 'PATCH', { field: 'voiceAudio', expected, value })
      await refreshProject(project.id)
    } else {
      if (value === null) delete current.voiceAudio
      else current.voiceAudio = value
      await saveProjectNow(project.id)
    }
    toast.success(value ? `${current.name}的声音参考已保存` : '已移除声音参考')
  }, '声音保存失败')
}
function setCharacterModelVoice(assetId: string, enabled: boolean) {
  if (!episodeOpen.value || voiceEdits.value.has(assetId)) return
  const asset = currentProject.value.assets.find(item => item.id === assetId)
  if (isVoiceAssetKind(asset?.kind)) asset.voiceMode = enabled ? 'model' : 'reference'
}
function uploadCharacterVoice(assetId: string, file: File) {
  if (validReferenceAudio(file)) return saveCharacterVoiceAudio(assetId, () => uploadReferenceAudio(file), 'upload')
}
function voiceProfileAssets(asset: PreviewAsset) {
  if (!asset.voiceProfile || asset.voiceProfile.ageConflict?.length) return [asset]
  return voiceProfileGroups.value.get(asset.voiceProfile.id) ?? [asset]
}
function sharedVoicePresent(asset: PreviewAsset) {
  return voiceProfileAssets(asset).some(member => member.id !== asset.id && !!member.voiceAudio?.url)
}
function voiceEditForAsset(asset: PreviewAsset) {
  for (const member of voiceProfileAssets(asset)) {
    const edit = voiceEdits.value.get(member.id)
    if (edit) return edit
  }
}
function voiceStartKey(projectId: string, asset: PreviewAsset) {
  return asset.voiceProfile ? `${projectId}/voice/${asset.voiceProfile.id}` : `${projectId}/asset/${asset.id}`
}
function voiceIsGenerating(asset: PreviewAsset, reserved = false) {
  return (!reserved && !!projectVoices.lookup(asset)) || voiceStarts.value.has(voiceStartKey(currentProject.value.id, asset)) ||
    voiceProfileAssets(asset).some(member => voiceJobs.value.get(member.id)?.status === 'processing')
}
function voiceWasGenerated(asset: PreviewAsset) {
  return !!asset.voiceProfile && voiceProfileAssets(asset).some(member =>
    !!member.voiceProfile?.generatedOutputId || voiceJobs.value.get(member.id)?.status === 'completed')
}
function assetActiveWorkLabel(asset: PreviewAsset) {
  const imageBusy = assetImageRunning(asset)
  const voiceBusy = voiceIsGenerating(asset)
  if (imageBusy && assetImageSaving(asset)) return voiceBusy ? '图片待保存，声音生成中' : '已生成，等待保存'
  if (imageBusy && voiceBusy) return '图/声音生成中'
  if (imageBusy) return asset.imageStatus === 'delivery_pending' ? '取回中' : '生成中'
  if (voiceBusy) return projectVoices.lookup(asset)?.state === 'queued' ? '声音排队中' : '声音生成中'
  if (replacingImages.value.has(asset.id)) return '替换中'
  return ''
}
function assetImageSaving(asset: PreviewAsset) {
  return asset.imageStatus === 'generating' && !!imageQueueStatus.value?.savingIds?.includes(asset.id)
}
function subjectActiveWorkLabel(versions: ReadonlyArray<{ asset: PreviewAsset }>) {
  const assets = versions.map(item => item.asset)
  const count = countGeneratingAssets(assets)
  if (count > 1) return `生成中（${count}）`
  if (count === 1) {
    for (const asset of assets) {
      const label = assetActiveWorkLabel(asset)
      if (label) return label
    }
  }
  return ''
}
function managedPackageGeneratingLabel(subject: { primary: { asset: PreviewAsset }; children: ReadonlyArray<{ asset: PreviewAsset }> }) {
  return subjectActiveWorkLabel([subject.primary, ...subject.children])
}
function countGeneratingAssets(list: ReadonlyArray<PreviewAsset>) {
  const projectId = currentProject.value.id
  const activeVoiceKeys = new Set<string>()
  let count = 0
  for (const asset of list) {
    if (assetImageRunning(asset) || replacingImages.value.has(asset.id)) {
      count++
      continue
    }
    if (voiceIsGenerating(asset)) {
      const key = voiceStartKey(projectId, asset)
      if (!activeVoiceKeys.has(key)) {
        activeVoiceKeys.add(key)
        count++
      }
    }
  }
  return count
}
const projectGeneratingAssetsCount = computed(() => countGeneratingAssets(assets.value))
const episodeGeneratingAssetsCount = computed(() => countGeneratingAssets(episodeAssets.value))
function confirmCharacterVoiceAge(assetId: string, ageStage: PreviewVoiceAgeStage) {
  const project = currentProject.value
  const asset = project.assets.find(item => item.id === assetId && isVoiceAssetKind(item.kind))
  if (!asset?.voiceProfile?.ageConflict?.includes(ageStage) || asset.voiceAudio?.url || !requireSharedProjectEdit() || voiceEditForAsset(asset) || voiceIsGenerating(asset)) return
  return saveAudioEdit(project.id, assetId, 'age', async () => {
    await saveProjectNow(project.id)
    await scriptVideoRequest(`/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(assetId)}/voice-age`, 'PATCH', { ageStage })
    await refreshProject(project.id)
  }, '声音年龄确认失败')
}
async function generateAssetVoiceDescription(assetId: string, force = false) {
  const project = currentProject.value
  const asset = project.assets.find(item => item.id === assetId && isVoiceAssetKind(item.kind))
  if (!asset || !episodeOpen.value || voiceIsGenerating(asset) || voiceDescriptionLoading.has(assetId)) return
  voiceDescriptionLoading.add(assetId)
  voiceDescriptionErrors.delete(assetId)
  try {
    await saveProjectNow(project.id)
    const description = await scriptVideoRequest<NonNullable<PreviewAsset['voiceDescription']>>(
      `/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(assetId)}/voice-description`,
      'POST',
      { episodeId: currentEpisode.value.id, ...(force ? { force: true } : {}) },
    )
    if (!alive) return
    const current = currentProject.value.assets.find(item => item.id === assetId)
    if (current) current.voiceDescription = description
  } catch (error) {
    if (alive) {
      voiceDescriptionErrors.set(assetId, error instanceof Error ? error.message : '自动生成声音描述失败，可直接手动输入。')
    }
  } finally {
    voiceDescriptionLoading.delete(assetId)
  }
}
async function generateCharacterVoice(assetId: string, input: PreviewVoiceGenerationRequest) {
  const project = currentProject.value
  const asset = project.assets.find(asset => asset.id === assetId && isVoiceAssetKind(asset.kind))
  if (!asset || asset.isCrowd || !episodeOpen.value || !requireSharedProjectEdit() || voiceIsGenerating(asset) || voiceEditForAsset(asset) ||
      !voiceGenerationOptions.value.some(option => option.configId === input.configId && option.model === input.model)) return
  const expectedAudio = asset.voiceAudio?.url ?? null
  const previousJob = voiceJobs.value.get(assetId)
  const startKey = voiceStartKey(project.id, asset)
  const errorKey = `${project.id}/${assetId}`
  voiceStarts.value.add(startKey)
  voiceStartErrors.value.delete(errorKey)
  try {
    await saveProjectNow(project.id)
    const job = await scriptVideoRequest<VoiceGenerationJob>(`/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(assetId)}/voice-generation`, 'POST', { ...input, expectedAudio })
    if (!alive) return
    if (currentProject.value.id === project.id) voiceJobs.value.set(assetId, job)
    if (job.status === 'failed') notifyVoiceGenerationFailure(asset.name, voiceFailureDetail(job.error))
  } catch (error) {
    if (alive) {
      if (['VOICE_GENERATION_ACTIVE', 'VOICE_CHANGED'].includes((error as ScriptVideoRequestError)?.code ?? '')) {
        toast.info((error as Error).message)
        void projectVoices.refresh(project.id)
        return
      }
      const detail = voiceFailureDetail(error instanceof Error ? error.message : undefined)
      voiceStartErrors.value.set(errorKey, { detail, previousJobId: previousJob?.id })
      notifyVoiceGenerationFailure(asset.name, detail)
    }
  } finally { voiceStarts.value.delete(startKey); if (alive && currentProject.value.id === project.id) wakeVoicePoll?.() }
}
async function cancelCharacterVoiceGeneration(assetId: string) {
  const project = currentProject.value
  const asset = project.assets.find(item => item.id === assetId && isVoiceAssetKind(item.kind))
  if (!asset || !episodeOpen.value || voiceCanceling.has(assetId)) return
  voiceCanceling.add(assetId)
  try {
    const result = await scriptVideoRequest<{ canceled: boolean }>(
      `/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(assetId)}/voice-generation/cancel`,
      'POST',
    )
    if (!alive) return
    if (currentProject.value.id === project.id) {
      for (const member of voiceProfileAssets(asset)) {
        if (voiceJobs.value.get(member.id)?.status === 'processing') voiceJobs.value.delete(member.id)
      }
      wakeVoicePoll?.()
    }
    toast.info(result.canceled ? '已取消角色声音生成' : '当前没有进行中的声音生成任务')
  } catch (error) {
    if (alive) toast.error(error instanceof Error ? error.message : '取消声音生成失败，请重试')
  } finally {
    voiceCanceling.delete(assetId)
  }
}
function removeCharacterVoice(assetId: string) {
  return saveCharacterVoiceAudio(assetId, () => null)
}
function renameAsset(asset: PreviewAsset, value: string) {
  if (!requireSharedProjectEdit()) return asset.name
  if (!value.trim()) {
    toast.error('资产名称不能为空')
    return asset.name
  }
  const nextName = uniqueName(value, asset.id)
  if (nextName === asset.name) return asset.name
  const oldName = asset.name
  asset.originalName ||= oldName
  asset.name = nextName
  syncRenamedAssetInProjectPrompts(currentProject.value, asset.id, oldName, nextName)
  void saveProjectNow(currentProject.value.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '资产名称保存失败')
  })
  return nextName
}
function renameManagedAssetVersion(asset: PreviewAsset, event: Event) {
  if (!requireSharedProjectEdit()) return
  const input = event.currentTarget as HTMLInputElement
  const name = input.value.trim()
  input.value = name
  if (name === (asset.versionLabel ?? '')) return
  if (name) asset.versionLabel = name
  else delete asset.versionLabel
  void saveProjectNow(currentProject.value.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '资产版本保存失败')
  })
}
function setManagedAssetBaseAsset(asset: PreviewAsset, baseAssetId?: string) {
  if (!requireSharedProjectEdit()) return
  const nextId = baseAssetId?.trim() || ''
  if (nextId === asset.id) return
  if (nextId === (asset.baseAssetId ?? '')) return
  if (nextId) asset.baseAssetId = nextId
  else delete asset.baseAssetId
  void saveProjectNow(currentProject.value.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '关联底图保存失败')
  })
}
function beginManagedAssetChild(primary: PreviewAsset) {
  if (!requireSharedProjectEdit()) return
  const subject = projectAssetPackages.value.find(group => managedAssetPrimary(group).assetId === primary.id)
  if (!subject) return
  const usedLabels = new Set(subject.versions.map(({ label, asset }) => asset.versionLabel ?? label))
  let versionLabel = '子资产'
  for (let suffix = 2; usedLabels.has(versionLabel); suffix++) versionLabel = `子资产 ${suffix}`
  managedAssetChildDraft.value = {
    projectId: currentProject.value.id, parentId: primary.id, name: uniqueName(`${subject.name}-${versionLabel}`), versionLabel,
  }
  void nextTick(() => managedAssetChildName.value?.select())
}
function cancelManagedAssetChild() {
  managedAssetChildDraft.value = undefined
  void nextTick(() => managedAssetAddButton.value?.focus())
}
function createManagedAssetChild() {
  const draft = managedAssetChildDraft.value
  const project = currentProject.value
  const selected = editingManagedAsset.value
  if (!draft || draft.projectId !== project.id || !selected?.primary || selected.assetId !== draft.parentId || !requireSharedProjectEdit()) return
  const name = draft.name.trim(), versionLabel = draft.versionLabel.trim()
  if (!name || name.length > 180 || !versionLabel || versionLabel.length > 180) return
  const primary = selected.asset
  const subject = projectAssetPackages.value.find(group => managedAssetPrimary(group).assetId === primary.id)
  if (!subject) return
  managedAssetChildDraft.value = undefined
  const subjectId = subject.id.length <= 180 ? subject.id : previewId('asset-subject')
  if (subjectId !== subject.id) {
    for (const version of subject.versions) version.asset.subjectId = subjectId
  } else if (!primary.subjectId && !primary.assetIdentity) {
    primary.subjectId = subjectId
  }
  const id = previewId('asset')
  const inheritedVoice = typeof inheritPrimaryAssetVoiceFields === 'function'
    ? inheritPrimaryAssetVoiceFields(primary)
    : ((primary.kind === 'character' || primary.kind === 'creature') ? {
        ...(primary.voiceAudio && { voiceAudio: { ...primary.voiceAudio } }),
        ...(primary.voiceMode && { voiceMode: primary.voiceMode }),
        ...(primary.voiceDescription && { voiceDescription: { ...primary.voiceDescription } }),
        ...(primary.voiceProfile && { voiceProfile: JSON.parse(JSON.stringify(primary.voiceProfile)) }),
      } : {})
  project.assets.push({
    id, name: uniqueName(name), kind: primary.kind, subjectId, versionLabel, image: '',
    assetIdentity: `${subject.name}｜${versionLabel}`,
    ...(primary.kind !== 'audio' && { baseAssetId: primary.id }),
    ...(primary.kind !== 'audio' && { imagePrompt: '' }),
    ...inheritedVoice,
  })
  assetManageSearch.value = ''
  editingAssetId.value = id
  void saveProjectNow(project.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '新增子资产保存失败')
  })
}
function applyManagedAssetChildPreset(preset: string) {
  const draft = managedAssetChildDraft.value
  const primary = editingManagedAsset.value?.asset
  if (!draft || !primary) return
  const subject = projectAssetPackages.value.find(group => managedAssetPrimary(group).assetId === primary.id)
  const baseName = subject?.name || primary.name
  draft.versionLabel = preset
  draft.name = uniqueName(`${baseName}-${preset}`)
}
function addManagedAssetAlias(asset: PreviewAsset) {
  if (!requireSharedProjectEdit()) return
  const nextAlias = aliasInputDraft.value.trim()
  if (!nextAlias || nextAlias.length > 120) return
  const norm = (value: string) => value.normalize('NFKC').trim().toLowerCase()
  const existing = asset.aliases ?? []
  if (norm(nextAlias) === norm(asset.name) || existing.some(item => norm(item) === norm(nextAlias))) {
    addingAliasForAssetId.value = ''
    aliasInputDraft.value = ''
    return
  }
  asset.aliases = [...existing, nextAlias]
  addingAliasForAssetId.value = ''
  aliasInputDraft.value = ''
  void saveProjectNow(currentProject.value.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '别名保存失败')
  })
}
function removeManagedAssetAlias(asset: PreviewAsset, alias: string) {
  if (!requireSharedProjectEdit()) return
  const next = (asset.aliases ?? []).filter(item => item !== alias)
  if (next.length) asset.aliases = next
  else delete asset.aliases
  void saveProjectNow(currentProject.value.id).catch(error => {
    toast.error(error instanceof Error ? error.message : '别名移除失败')
  })
}
function managedAssetImageFilename(asset: Pick<PreviewAsset, 'name' | 'image'>, mimeType?: string) {
  const safeName = (asset.name || '资产图片').trim().replace(/[\\/:*?"<>|\u0000-\u001F]/gu, '_') || '资产图片'
  const mimeExt: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
  }
  const fromMime = mimeType ? mimeExt[mimeType.toLowerCase()] : undefined
  const fromUrl = /\.(jpe?g|png|webp|gif|avif)(?:[?#]|$)/iu.exec(asset.image || '')?.[1]?.toLowerCase().replace('jpeg', 'jpg')
  const ext = fromMime || fromUrl || 'png'
  const suffixPattern = ext === 'jpg' ? /\.jpe?g$/iu : new RegExp(`\\.${ext}$`, 'iu')
  return suffixPattern.test(safeName) ? safeName : `${safeName}.${ext}`
}
async function downloadManagedAssetImage(asset: PreviewAsset) {
  const url = asset.image?.trim()
  if (!url || downloadingAssetImageId.value === asset.id) return
  downloadingAssetImageId.value = asset.id
  try {
    if (url.startsWith('blob:') || url.startsWith('data:')) {
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = managedAssetImageFilename(asset, url.startsWith('data:') ? /^data:([^;,]+)/iu.exec(url)?.[1] : undefined)
      anchor.click()
      return
    }
    const response = await fetch(url)
    if (!response.ok) throw new Error('图片下载失败')
    const blob = await response.blob()
    downloadPreviewFile(managedAssetImageFilename(asset, blob.type), blob)
  } catch {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = managedAssetImageFilename(asset)
    anchor.rel = 'noopener'
    anchor.click()
  } finally {
    if (downloadingAssetImageId.value === asset.id) downloadingAssetImageId.value = ''
  }
}
function beginManagedAssetMerge(source: PreviewAsset) {
  if (!requireSharedProjectEdit()) return
  const candidates = mergeCandidateAssets.value
  if (!candidates.length) return
  managedAssetChildDraft.value = undefined
  addingAliasForAssetId.value = ''
  if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
  managedAssetMergeDraft.value = {
    projectId: currentProject.value.id,
    sourceId: source.id,
    targetAssetId: candidates[0].id,
    mode: 'attach-variant',
    versionLabel: source.versionLabel?.trim() || source.name,
  }
}
function cancelManagedAssetMerge() {
  if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
  managedAssetMergeDraft.value = undefined
}
async function commitManagedAssetMerge() {
  const draft = managedAssetMergeDraft.value
  const project = currentProject.value
  if (!draft || draft.projectId !== project.id || assetMerging.value || !requireSharedProjectEdit()) return
  assetMerging.value = true
  try {
    await saveProjectNow(project.id)
    if (!alive) return
    const result = await scriptVideoRequest<{
      mode: 'attach-variant' | 'consolidate'
      targetAssetId: string
      targetName: string
      versionLabel?: string
      reboundCards: number
    }>(
      `/projects/${encodeURIComponent(project.id)}/assets/${encodeURIComponent(draft.sourceId)}/merge-into`,
      'POST',
      {
        targetAssetId: draft.targetAssetId,
        mode: draft.mode,
        ...(draft.mode === 'attach-variant' && draft.versionLabel.trim() ? { versionLabel: draft.versionLabel.trim() } : {}),
        keepSourceNameAsAlias: true,
      },
    )
    if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
    managedAssetMergeDraft.value = undefined
    await refreshProject(project.id, selectedEpisodeId.value || undefined).catch(() => {})
    if (!alive) return
    editingAssetId.value = result.targetAssetId
    if (result.mode === 'attach-variant') {
      toast.success(`已归入「${result.targetName}」作为子形态「${result.versionLabel || '变体'}」`)
    } else {
      toast.success(`已无损合并到「${result.targetName}」${result.reboundCards ? `，同步改绑 ${result.reboundCards} 张分镜` : ''}`)
    }
  } catch (error: any) {
    if (typeof closeManagedAssetMergeConfirmation === 'function') closeManagedAssetMergeConfirmation()
    toast.error(error?.message || '资产合并失败，请重试')
  } finally {
    assetMerging.value = false
  }
}
const assetDeleteDialog = ref<HTMLDialogElement>()
const assetDeleteTitleId = useId()
const assetDeleteMessageId = useId()
const assetMergeConfirmDialog = ref<HTMLDialogElement>()
const assetMergeConfirmTitleId = useId()
const assetMergeConfirmMessageId = useId()
const mergeHoverPreview = ref<{ image: string; name: string; left: number; top: number }>()
const pendingAssetMergeConfirmation = ref<{
  projectId: string
  sourceId: string
  sourceName: string
  sourceVersionLabel: string
  sourceKindLabel: string
  sourceHasImage: boolean
  sourceHasVoice: boolean
  sourceEpisodes: number[]
  sourceAsset: PreviewAsset
  targetAssetId: string
  targetName: string
  targetVersionLabel: string
  targetHasImage: boolean
  targetHasVoice: boolean
  targetAsset: PreviewAsset
  mode: 'attach-variant' | 'consolidate'
  versionLabel: string
}>()
function showMergeHoverPreview(asset: Pick<PreviewAsset, 'image' | 'name'>, event: Event) {
  const image = asset.image?.trim()
  const target = event.currentTarget as HTMLElement | null
  if (!image || !target || typeof window === 'undefined') return
  const rect = target.getBoundingClientRect()
  const previewW = Math.min(340, Math.max(220, window.innerWidth - 24))
  const previewH = 260
  const gap = 12
  const dialogRect = assetMergeConfirmDialog.value?.getBoundingClientRect()
  const anchorRight = dialogRect ? dialogRect.right : rect.right
  const anchorLeft = dialogRect ? dialogRect.left : rect.left
  let left = anchorRight + gap
  if (left + previewW > window.innerWidth - 12) {
    left = anchorLeft - previewW - gap
  }
  if (left < 12) {
    left = Math.max(12, Math.min(window.innerWidth - previewW - 12, rect.right + gap))
  }
  const top = Math.max(12, Math.min(window.innerHeight - previewH - 12, rect.top - 24))
  mergeHoverPreview.value = { image, name: asset.name, left, top }
}
function hideMergeHoverPreview() {
  mergeHoverPreview.value = undefined
}
function openMergeConfirmAssetImage(asset: Pick<PreviewAsset, 'image' | 'name'>, trigger: EventTarget | null) {
  hideMergeHoverPreview()
  if (asset.image) void assetImagePreview.value?.open(asset.image, asset.name, trigger)
}
function closeManagedAssetMergeConfirmation() {
  hideMergeHoverPreview()
  if (assetMergeConfirmDialog.value?.open) assetMergeConfirmDialog.value.close()
  pendingAssetMergeConfirmation.value = undefined
}
async function requestManagedAssetMergeConfirmation() {
  const draft = managedAssetMergeDraft.value
  const project = currentProject.value
  const confirmation = assetMergeConfirmDialog.value
  if (!draft || draft.projectId !== project.id || assetMerging.value || !requireSharedProjectEdit()) return
  const source = assets.value.find(item => item.id === draft.sourceId)
  const target = assets.value.find(item => item.id === draft.targetAssetId)
  if (!source || !target) return
  const kindLabel = assetKinds.find(kind => kind.value === source.kind)?.label ?? source.kind
  hideMergeHoverPreview()
  pendingAssetMergeConfirmation.value = {
    projectId: project.id,
    sourceId: source.id,
    sourceName: source.name,
    sourceVersionLabel: source.versionLabel?.trim() || '',
    sourceKindLabel: kindLabel,
    sourceHasImage: Boolean(source.image),
    sourceHasVoice: Boolean(source.voiceAudio?.url),
    sourceEpisodes: [...(source.sourceEpisodes ?? [])],
    sourceAsset: { ...source },
    targetAssetId: target.id,
    targetName: target.name,
    targetVersionLabel: target.versionLabel?.trim() || '',
    targetHasImage: Boolean(target.image),
    targetHasVoice: Boolean(target.voiceAudio?.url),
    targetAsset: { ...target },
    mode: draft.mode,
    versionLabel: draft.versionLabel.trim() || source.name,
  }
  await nextTick()
  if (confirmation?.isConnected && !confirmation.open) confirmation.showModal()
}
async function confirmManagedAssetMerge() {
  const pending = pendingAssetMergeConfirmation.value
  const draft = managedAssetMergeDraft.value
  if (!pending || !draft || pending.projectId !== currentProject.value.id || assetMerging.value) return
  await commitManagedAssetMerge()
}
const deletingAssets = ref(false)
const pendingAssetDeletion = ref<
  { kind: 'single'; projectId: string; id: string; name: string } |
  { kind: 'all'; projectId: string; ids: string[] }
>()
async function requestAssetDeletion(asset: PreviewAsset) {
  const confirmation = assetDeleteDialog.value
  if (!confirmation || confirmation.open || deletingAssets.value || !requireSharedProjectEdit()) return
  pendingAssetDeletion.value = { kind: 'single', projectId: currentProject.value.id, id: asset.id, name: asset.name }
  await nextTick()
  if (confirmation.isConnected && !confirmation.open) confirmation.showModal()
}
async function requestAllAssetDeletion() {
  const confirmation = assetDeleteDialog.value
  if (!confirmation || confirmation.open || deletingAssets.value || !requireSharedProjectEdit() || !assets.value.length) return
  pendingAssetDeletion.value = { kind: 'all', projectId: currentProject.value.id, ids: assets.value.map(asset => asset.id) }
  await nextTick()
  if (confirmation.isConnected && !confirmation.open) confirmation.showModal()
}
async function confirmAssetDeletion() {
  const pending = pendingAssetDeletion.value
  const project = currentProject.value
  if (!pending || deletingAssets.value || pending.projectId !== project.id || !requireSharedProjectEdit()) return
  assetDeleteDialog.value?.close()
  const ids = new Set(pending.kind === 'all' ? pending.ids : [pending.id])
  const removed = project.assets.filter(asset => ids.has(asset.id))
  if (!removed.length) return
  let removedCount = 0
  deletingAssets.value = true
  try {
    for (let offset = 0; offset < removed.length; offset += 1000) {
      if (!alive || currentProject.value.id !== project.id || !episodeOpen.value) throw new Error('项目已切换，请重新确认剩余资产')
      const batchIds = new Set(removed.slice(offset, offset + 1000).map(asset => asset.id))
      const batch = project.assets.filter(asset => batchIds.has(asset.id))
      batch.forEach(releaseAssetImage)
      project.assets = project.assets.filter(asset => !batchIds.has(asset.id))
      for (const remaining of project.assets) {
        if (remaining.baseAssetId && batchIds.has(remaining.baseAssetId)) delete remaining.baseAssetId
      }
      batch.forEach(asset => selectedAssetImages.value.delete(asset.id))
      await saveProjectNow(project.id)
      removedCount += batch.length
    }
    toast.success(pending.kind === 'all' ? `已从项目资产移除 ${removedCount} 项资产` : `已从项目资产移除 ${pending.name}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : '资产删除失败'
    toast.error(pending.kind === 'all' ? `删除未全部完成。${message}` : message)
  } finally {
    deletingAssets.value = false
  }
}
const sharedActivity = ref<SharedEpisodeActivityState>(createEmptySharedEpisodeActivity())
const activeCardIds = computed(() => sharedActivity.value.scope === episodeKey.value ? sharedActivity.value.activeCardIds : [])
const queuedCardIds = computed(() => sharedActivity.value.scope === episodeKey.value ? sharedActivity.value.queuedCardIds : [])
const frameEditor = useScriptVideoReferenceFrames(
  () => episodeOpen.value && stage.value === 'production' && selectedCard.value
    ? { projectId: currentProject.value.id, episodeId: currentEpisode.value.id, card: selectedCard.value } : undefined,
  () => {
    const card = selectedCard.value, episode = currentEpisode.value, project = currentProject.value
    if (!episodeOpen.value || stage.value !== 'production' || !card) return ''
    const cardIdx = episode.cards.findIndex(item => item.id === card.id)
    const epIdx = project.episodes.findIndex(item => item.id === episode.id)
    const prevEpisode = epIdx > 0 ? project.episodes[epIdx - 1] : undefined
    const predCard = cardIdx > 0 ? episode.cards[cardIdx - 1] : prevEpisode?.cards.at(-1)
    return JSON.stringify([
      predCard ? [predCard.id, officialScriptVideoUrl(predCard)] : null,
      manualVideoReferenceChoices(card).map(choice => {
        const source = choice.sourceEpisodeId ? project.episodes.find(item => item.id === choice.sourceEpisodeId) : episode
        const sourceCard = source?.cards.find(item => item.id === choice.sourceCardId)
        return [sourceCard?.title, sourceCard && officialScriptVideoUrl(sourceCard), sourceCard?.videoVersions,
          source?.tasks.filter(task => task.cardId === choice.sourceCardId && task.status === 'completed').map(task => task.videoUrl)]
      }),
    ])
  },
  (projectId: string) => (writeStatus(projectId) || saveQueues.has(projectId)) ? saveProjectNow(projectId) : Promise.resolve(),
  (path, body, signal) => scriptVideoRequest(path, 'POST', body, signal),
)
const pageVisible = ref(false)
const FINAL_PROMPT_CACHE_LIMIT = 40
const finalPromptCache = new Map<string, FinalPromptDelivery>()
function rememberFinalPrompt(key: string, delivery: FinalPromptDelivery) {
  if (finalPromptCache.has(key)) finalPromptCache.delete(key)
  finalPromptCache.set(key, delivery)
  if (finalPromptCache.size > FINAL_PROMPT_CACHE_LIMIT) {
    const oldest = finalPromptCache.keys().next().value
    if (oldest !== undefined) finalPromptCache.delete(oldest)
  }
}
function deliveryMatchesActiveFrames(delivery: FinalPromptDelivery | undefined, activeFrames: readonly unknown[]) {
  if (!delivery) return false
  const readyUrls = activeFrames
    .map(row => Array.isArray(row) && row[1] === 'ready' && typeof row[5] === 'string' ? row[5] : '')
    .filter(Boolean)
  if (!readyUrls.length) {
    return !delivery.firstFrame?.url &&
      !(delivery.images ?? []).some(image => image.category === 'continuation' || image.category === 'style')
  }
  const deliveryFrameUrls = new Set([
    ...(delivery.firstFrame?.url ? [delivery.firstFrame.url] : []),
    ...(delivery.images ?? []).filter(image => image.category === 'continuation' || image.category === 'style').map(image => image.url),
  ])
  return readyUrls.every(url => deliveryFrameUrls.has(url))
}
watch([episodeKey, stage, () => selectedCard.value?.id, editorTab, videoPromptMode], () => {
  editingVideoPrompt.value = false
}, { flush: 'sync' })
watch([episodeKey, () => selectedCard.value?.id], () => {
  currentFinalPrompt.value = {}
}, { flush: 'sync' })
watch(videoPromptMode, () => {
  finalPromptCache.clear()
  currentFinalPrompt.value = {}
  loadedFinalPromptKey = ''
  loadedFinalPromptCoreKey = ''
}, { flush: 'sync' })

const finalPromptAssets = computed(() => JSON.stringify(assets.value.map(asset => [
  asset.id, asset.name, asset.kind, asset.isCrowd, asset.image, asset.voiceMode, asset.voiceAudio, asset.voiceProfile?.id, asset.assetIdentity,
  asset.requiresPromptMention, asset.originalName, asset.sourcePath, asset.versionLabel, asset.aliases, asset.subjectId,
])))
const finalPromptState = computed(() => {
  const project = currentProject.value, episode = currentEpisode.value, card = selectedCard.value
  if (!import.meta.client || !episodeOpen.value || stage.value !== 'production' ||
    videoSelectionPending.value || !card || card.promptNeedsSync) {
    return { key: '', coreKey: '', activeFrames: [] as unknown[] }
  }
  const tab = editorTab.value
  // The editor temporarily renders the prompt when a remembered video tab is unavailable.
  const showingPrompt = tab === 'prompt' ||
    (tab === 'preview' && !scriptVideoCardPlayback(card, latestCompletedVideoUrls.value.get(card.id))) ||
    (tab === 'versions' && !selectedVideoVersions.value.length)
  if (!showingPrompt) return { key: '', coreKey: '', activeFrames: [] as unknown[] }
  const style = episode.production?.stylePreset || project.settings?.stylePreset
  if (!card.finalPromptEdit && !hasScriptVideoPromptBody(card.prompt, style)) {
    return { key: '', coreKey: '', activeFrames: [] as unknown[] }
  }

  const frames = frameEditor.frames.value
  const activeFrames = [frames?.tail, ...(frames?.lighting || []), ...(frames?.frames || [])]
    .filter(row => row?.mode === 'manual' && row.state === 'ready')
    .map(row => row && [row.kind, row.state, row.startShot, row.endShot, row.sceneName,
      row.imageUrl, row.videoUrl, row.seconds, row.sourceCardId, row.sourceEpisodeId])
  const coreKey = JSON.stringify([
    project.id, episode.id, card.id, card.version, card.prompt, card.finalPromptEdit, card.referenceFrameSettings,
    card.assetIds, card.manualAssetIds, card.excludedAssetIds, card.excludeBlackVideoReference, card.referenceVideos, card.assetOverrides,
    style, episode.production?.characters, episode.modelConfigId, episode.modelName, episode.modelProvider,
    effectiveVideoAspectRatio(episode, project), effectiveVideoResolution(episode, project, card.id), episode.videoDurations?.[card.id],
    videoPromptMode.value, voiceSettingsRevision.value, finalPromptAssets.value, finalPromptRefresh.value,
  ])
  return { key: JSON.stringify([coreKey, activeFrames]), coreKey, activeFrames }
})
const finalPromptKey = computed(() => finalPromptState.value.key)
let loadedFinalPromptKey = ''
let loadedFinalPromptCoreKey = ''
let loadedFinalPromptBody = ''
let inFlightFinalPrompt: { coreKey: string; key: string; controller: AbortController } | undefined
let pendingFinalPromptTimer: ReturnType<typeof setTimeout> | undefined
watch([finalPromptKey, editingVideoPrompt], ([key, editing], _previous, onCleanup) => {
  const card = selectedCard.value
  const { coreKey, activeFrames } = finalPromptState.value
  if (pendingFinalPromptTimer !== undefined) {
    clearTimeout(pendingFinalPromptTimer)
    pendingFinalPromptTimer = undefined
  }
  if (!key || !card) {
    inFlightFinalPrompt?.controller.abort()
    inFlightFinalPrompt = undefined
    if (!card || card.promptNeedsSync || !(card.finalPromptEdit?.text ?? card.prompt).trim()) currentFinalPrompt.value = {}
    return
  }
  if (editing) {
    inFlightFinalPrompt?.controller.abort()
    inFlightFinalPrompt = undefined
    return
  }
  const body = JSON.stringify([card.prompt, card.finalPromptEdit])
  if (key === loadedFinalPromptKey && currentFinalPrompt.value.delivery) return
  // 命中缓存立即展示（切回已浏览的分段 0ms 瞬开）
  const cached = finalPromptCache.get(key)
  if (cached) {
    inFlightFinalPrompt?.controller.abort()
    inFlightFinalPrompt = undefined
    loadedFinalPromptKey = key
    loadedFinalPromptCoreKey = coreKey
    loadedFinalPromptBody = body
    currentFinalPrompt.value = { delivery: cached }
    return
  }
  // 同一片段内容未变、仅 reference-frames 返回且当前 delivery 已包含对应帧时，免发重复请求
  if (coreKey === loadedFinalPromptCoreKey && currentFinalPrompt.value.delivery &&
      deliveryMatchesActiveFrames(currentFinalPrompt.value.delivery, activeFrames)) {
    loadedFinalPromptKey = key
    rememberFinalPrompt(key, currentFinalPrompt.value.delivery)
    return
  }
  // 同一 coreKey 的请求正在飞行中（仅因 reference-frames 同步更新了 activeFrames），不中断它，等待落地后核对
  if (inFlightFinalPrompt && inFlightFinalPrompt.coreKey === coreKey) {
    inFlightFinalPrompt.key = key
    return
  }
  inFlightFinalPrompt?.controller.abort()
  inFlightFinalPrompt = undefined
  // Keep the editor on the last prepared prompt while reference or model data changes.
  // A different authored body falls back to the current card text until verification.
  if (loadedFinalPromptBody !== body) currentFinalPrompt.value = {}
  const projectId = currentProject.value.id, episodeId = currentEpisode.value.id, cardId = card.id
  const promptMode = videoPromptMode.value
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, requestController.signal])
  const request = { coreKey, key, controller }
  inFlightFinalPrompt = request
  const active = () => alive && !signal.aborted && !editingVideoPrompt.value && finalPromptState.value.coreKey === coreKey
  // 首次进入/切换片段 0ms 立即发起，已有提示词在场时做轻量 120ms 合并防抖
  const delay = currentFinalPrompt.value.delivery ? 120 : 0
  pendingFinalPromptTimer = setTimeout(async () => {
    pendingFinalPromptTimer = undefined
    if (!active()) return
    try {
      const delivery = await loadFinalPrompt(projectId, episodeId, cardId, promptMode, signal, active)
      if (inFlightFinalPrompt === request) inFlightFinalPrompt = undefined
      if (active() && delivery) {
        const latestState = finalPromptState.value
        loadedFinalPromptCoreKey = coreKey
        loadedFinalPromptBody = body
        rememberFinalPrompt(request.key, delivery)
        if (deliveryMatchesActiveFrames(delivery, latestState.activeFrames) || latestState.key === request.key) {
          loadedFinalPromptKey = latestState.key
          rememberFinalPrompt(latestState.key, delivery)
        }
        currentFinalPrompt.value = { delivery }
      }
    } catch (error) {
      if (inFlightFinalPrompt === request) inFlightFinalPrompt = undefined
      if (active()) currentFinalPrompt.value = {
        ...currentFinalPrompt.value,
        error: error instanceof Error ? error.message : '提示词准备失败',
      }
    }
  }, delay)
  onCleanup(() => {
    if (pendingFinalPromptTimer !== undefined) {
      clearTimeout(pendingFinalPromptTimer)
      pendingFinalPromptTimer = undefined
    }
  })
}, { immediate: true, flush: 'post' })
function refreshVisibleStyles() {
  if (document.visibilityState !== 'visible') return
  void loadStylePresets({ minIntervalMs: 60_000 })
  requestActivityRefresh?.()
}
function updatePageVisibility() {
  pageVisible.value = document.visibilityState === 'visible'
  if (pageVisible.value) void loadStylePresets({ minIntervalMs: 60_000 })
}
onMounted(() => {
  updatePageVisibility()
  document.addEventListener('visibilitychange', updatePageVisibility)
  window.addEventListener('focus', refreshVisibleStyles)
})
watch(assetManageKind, () => { selectedAssetImages.value.clear() })
watch([selectedProjectId, assetManageKind, assetManageSearch, () => dialog.value === 'assets'], () => {
  managedAssetLimit.value = assetPageSize
  if (managedAssetsPanel.value) managedAssetsPanel.value.scrollTop = 0
})
watch(selectedProjectId, () => {
  channelRequest++
  if (voiceBatch.value?.running) voiceBatch.value.stop = true
  batchVoiceDialog.value?.close()
  batchImageDialog.value?.close()
  selectedAssetImages.value.clear()
  editingAssetImagePromptId.value = ''
})
watch(dialog, open => {
  if (open !== 'assets') {
    batchVoiceDialog.value?.close()
    batchImageDialog.value?.close()
    editingAssetImagePromptId.value = ''
    return
  }
  void loadAssetImageModels()
})
type SettledImage = Pick<PreviewAsset, 'id' | 'image' | 'imageBatchId' | 'imageStatus' | 'imageTaskId' | 'imageError'>
async function pollBatchImages(projectId: string, signal: AbortSignal) {
  const snapshot = serverSnapshots.get(projectId)
  if (!snapshot) return false
  const progress = await scriptVideoRequest<ImageQueueStatus & { settled?: SettledImage[] }>(
    `/projects/${encodeURIComponent(projectId)}/assets/image-progress`, 'GET', undefined, signal)
  if (signal.aborted || snapshot !== serverSnapshots.get(projectId)) return true
  if (!progress.settled || !progress.active && !progress.queued) return false
  const { active, queued, savingIds, limit, cooling, pressure } = progress
  imageQueueStatus.value = { active, queued, savingIds, limit, cooling, pressure }
  // 只更新同一批次中尚在等待且用户未换图的资产。保留其他草稿，结束后再同步分集。
  const settled = new Map(progress.settled.map(item => [item.id, item]))
  const current = new Map(assets.value.map(asset => [asset.id, asset]))
  for (const original of snapshot.assets) {
    if (original.imageStatus !== 'generating') continue
    const result = settled.get(original.id)
    const asset = current.get(original.id)
    if (!result || !asset || original.imageBatchId !== result.imageBatchId || asset.imageBatchId !== result.imageBatchId ||
        asset.imageStatus !== 'generating' || asset.image !== original.image || replacingImages.value.has(asset.id)) continue
    const { image, imageStatus, imageTaskId, imageError } = result
    const patch = { image, imageStatus, imageTaskId, imageError }
    Object.assign(original, patch)
    Object.assign(asset, patch)
  }
  return true
}
watch(() => pageVisible.value && dialog.value === 'assets' ? selectedProjectId.value : '',
  (projectId, _, onCleanup) => {
    imageQueueStatus.value = undefined
    if (!projectId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
        if (!assetImageProgress.value?.running || !await pollBatchImages(projectId, signal)) {
          imageQueueStatus.value = undefined
          await refreshProject(projectId, undefined, signal)
        }
      } catch { /* Leave the current image status visible until the next poll. */ }
      if (!controller.signal.aborted) timer = setTimeout(() => { void poll() }, assetImageProgress.value?.running ? 3500 : 10000)
    }
    onCleanup(() => { controller.abort(); clearTimeout(timer) })
    void poll()
  },
)
let requestActivityRefresh: (() => void) | undefined
type EpisodeActivity = {
  voiceWork?: VoiceWorkItem[]
  revision: number
  episodeRevision: number
  jobs: ScriptVideoClientJob[]
  activeCardIds: string[]
  queuedCardIds?: string[]
}
function isEpisodeActivity(value: unknown): value is EpisodeActivity {
  if (!value || typeof value !== 'object') return false
  const activity = value as Partial<EpisodeActivity>
  return Number.isFinite(activity.revision) && Number.isFinite(activity.episodeRevision) &&
    Array.isArray(activity.jobs) && Array.isArray(activity.activeCardIds) &&
    (activity.queuedCardIds === undefined || Array.isArray(activity.queuedCardIds))
}
watch(() => pageVisible.value && episodeOpen.value ? episodeKey.value : '', (scope, _, onCleanup) => {
  if (!scope) return
  const projectId = currentProject.value.id, episodeId = currentEpisode.value.id
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  async function poll() {
    if (polling || ctrl.signal.aborted) return
    polling = true
    clearTimeout(timer)
    try {
      const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)])
      const status = await scriptVideoRequest<unknown>(`/projects/${projectId}/episodes/${episodeId}/activity?refresh=background`, 'GET', undefined, signal)
      if (ctrl.signal.aborted || episodeKey.value !== scope || !isEpisodeActivity(status)) return
      if (status.voiceWork) projectVoices.accept(projectId, status.voiceWork)
      sharedActivity.value = buildSharedEpisodeActivity(scope, status)
      const episode = currentEpisode.value
      const bodyChanged = status.episodeRevision > (episode._episodeRevision ?? -1)
      const sharedChanged = status.revision > (sharedLoaded.get(projectId) ?? -1)
      if (bodyChanged || sharedChanged) await refreshProject(projectId, bodyChanged ? episodeId : undefined, signal, sharedChanged, 'snapshot')
      if (ctrl.signal.aborted || episodeKey.value !== scope) return
      const active = status.jobs.find(job => job.action !== 'video' && ['queued','running'].includes(job.status))
      if (active && !textRuns.value[scope]) void restoreEpisodeAIJobs(projectId, episodeId)
    } catch { /* The editor and the local draft stay available while the status service is unreachable. */ }
    finally {
      polling = false
      if (!ctrl.signal.aborted) timer = setTimeout(() => { void poll() }, 2500)
    }
  }
  requestActivityRefresh = () => { void poll() }
  void poll()
  onCleanup(() => { ctrl.abort(); clearTimeout(timer); requestActivityRefresh = undefined })
})
watch(() => pageVisible.value && (dialog.value === 'project' || dialog.value === 'style'), (open, _, onCleanup) => {
  if (!open) return
  let active = true
  let timer: ReturnType<typeof setTimeout> | undefined
  async function refresh() {
    await loadStylePresets()
    if (active) timer = setTimeout(() => { void refresh() }, 5000)
  }
  void refresh()
  onCleanup(() => { active = false; clearTimeout(timer) })
})
onBeforeRouteLeave(async () => {
  if (episodeNavigationBusy.value) return false
  keepViewPosition(true)
  try {
    await persistBeforeNavigation()
  } catch (error: any) {
    toast.error(error.message)
    return false
  }
})
watch(() => pageVisible.value && !loadingProjects.value && selectedProjectId.value ? selectedProjectId.value : '', (projectId, _, onCleanup) => {
  if (!projectId || projectId === 'loading') return
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  async function poll() {
    if (polling || ctrl.signal.aborted) return
    polling = true
    clearTimeout(timer)
    try {
      const previousList = assetExtractionJobs.get(projectId) ?? []
      const previousById = new Map(previousList.map(job => [job.id, job]))
      const response = await scriptVideoRequest<{ jobs: EpisodeExtractionJob[]; concurrency: number }>(
        `/projects/${encodeURIComponent(projectId)}/assets/extract/jobs`,
        'GET',
        undefined,
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)]),
      )
      if (ctrl.signal.aborted || selectedProjectId.value !== projectId) return
      const jobs = Array.isArray(response?.jobs) ? response.jobs : []
      assetExtractionJobs.set(projectId, jobs)
      const newlyCompleted: EpisodeExtractionJob[] = []
      const newlyFailed: EpisodeExtractionJob[] = []
      for (const job of jobs) {
        const previous = previousById.get(job.id)
        if (previous?.status === 'running' && job.status === 'completed' && !notifiedExtractionJobs.has(job.id)) {
          notifiedExtractionJobs.add(job.id)
          newlyCompleted.push(job)
        } else if (previous?.status === 'running' && job.status === 'failed' && !notifiedExtractionJobs.has(job.id)) {
          notifiedExtractionJobs.add(job.id)
          newlyFailed.push(job)
        }
      }
      if (newlyCompleted.length) {
        await refreshProject(projectId, selectedEpisodeId.value || undefined, ctrl.signal, true, 'snapshot').catch(() => {})
        const totalAdded = newlyCompleted.reduce((sum, item) => sum + (item.added ?? 0), 0)
        const totalReused = newlyCompleted.reduce((sum, item) => sum + (item.reused ?? 0), 0)
        toast.success(
          newlyCompleted.length === 1
            ? `资产提取完成：新增 ${totalAdded} 项，复用 ${totalReused} 项`
            : `${newlyCompleted.length} 集资产提取完成：新增 ${totalAdded} 项，复用 ${totalReused} 项`,
        )
      }
      if (newlyFailed.length) {
        toast.error(newlyFailed[0].error || '部分分集资产提取失败，可从断点继续')
      }
      if (!ctrl.signal.aborted && jobs.some(job => job.status === 'running')) {
        timer = setTimeout(() => { void poll() }, 2000)
      }
    } catch {
      if (!ctrl.signal.aborted && assetExtractionJobs.get(projectId)?.some(job => job.status === 'running')) {
        timer = setTimeout(() => { void poll() }, 3000)
      }
    } finally {
      polling = false
    }
  }
  wakeAssetExtractionPoll = () => { void poll() }
  void poll()
  onCleanup(() => { ctrl.abort(); clearTimeout(timer); wakeAssetExtractionPoll = undefined })
})
watch(() => pageVisible.value && !loadingProjects.value && selectedProjectId.value ? selectedProjectId.value : '', (projectId, _, onCleanup) => {
  if (!projectId || projectId === 'loading') return
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  async function poll() {
    if (polling || ctrl.signal.aborted) return
    polling = true
    clearTimeout(timer)
    try {
      const previousList = storyboardBatchJobs.get(projectId) ?? []
      const previousById = new Map(previousList.map(job => [job.id, job]))
      const response = await scriptVideoRequest<{ jobs: ScriptVideoClientJob[]; concurrency: number }>(
        `/projects/${encodeURIComponent(projectId)}/storyboards/jobs`,
        'GET',
        undefined,
        AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)]),
      )
      if (ctrl.signal.aborted || selectedProjectId.value !== projectId) return
      const jobs = Array.isArray(response?.jobs) ? response.jobs : []
      storyboardBatchJobs.set(projectId, jobs)
      const newlyCompleted: ScriptVideoClientJob[] = []
      const newlyFailed: ScriptVideoClientJob[] = []
      for (const job of jobs) {
        const previous = previousById.get(job.id)
        const wasActive = previous?.status === 'queued' || previous?.status === 'running'
        if (wasActive && job.status === 'completed' && !notifiedStoryboardBatchJobs.has(job.id)) {
          notifiedStoryboardBatchJobs.add(job.id)
          newlyCompleted.push(job)
        } else if (wasActive && job.status === 'failed' && !notifiedStoryboardBatchJobs.has(job.id)) {
          notifiedStoryboardBatchJobs.add(job.id)
          newlyFailed.push(job)
        }
      }
      if (newlyCompleted.length) {
        await refreshProject(projectId, selectedEpisodeId.value || undefined, ctrl.signal, true, 'snapshot').catch(() => {})
        const nonSelected = newlyCompleted.filter(job => job.episodeId !== selectedEpisodeId.value)
        if (nonSelected.length === 1) {
          const ep = currentProject.value.episodes.find(item => item.id === nonSelected[0]!.episodeId)
          toast.success(ep ? `第 ${ep.number} 集分镜已生成` : '1 集分镜已生成')
        } else if (nonSelected.length > 1) {
          toast.success(`${nonSelected.length} 集分镜生成完成`)
        }
      }
      if (newlyFailed.length) {
        const nonSelected = newlyFailed.filter(job => job.episodeId !== selectedEpisodeId.value)
        if (nonSelected.length) {
          const ep = currentProject.value.episodes.find(item => item.id === nonSelected[0]!.episodeId)
          const prefix = ep ? `第 ${ep.number} 集分镜失败：` : '部分分集分镜生成失败：'
          toast.error(`${prefix}${summarizeAIError(scriptVideoJobError(nonSelected[0]!))}`)
        }
      }
      if (!ctrl.signal.aborted && jobs.some(job => job.status === 'queued' || job.status === 'running')) {
        timer = setTimeout(() => { void poll() }, 2500)
      }
    } catch {
      if (!ctrl.signal.aborted && storyboardBatchJobs.get(projectId)?.some(job => job.status === 'queued' || job.status === 'running')) {
        timer = setTimeout(() => { void poll() }, 3500)
      }
    } finally {
      polling = false
    }
  }
  wakeStoryboardBatchPoll = () => { void poll() }
  void poll()
  onCleanup(() => { ctrl.abort(); clearTimeout(timer); wakeStoryboardBatchPoll = undefined })
})
onBeforeUnmount(() => {
  alive = false
  for (const run of activeVideoRequests.values()) run.controller.abort()
  window.removeEventListener('pagehide', saveViewOnPageHide, true)
  window.removeEventListener('beforeunload', warnBeforeLosingText)
  window.removeEventListener('online', reconnect)
  window.removeEventListener('focus', refreshVisibleStyles)
  for (const timer of timersForRetry.values()) clearTimeout(timer)
  document.removeEventListener('visibilitychange', updatePageVisibility)
  projects.value.forEach((project) => project.assets.forEach(releaseAssetImage))
  for (const url of Object.values(replacingImagePreviews.value)) {
    if (typeof URL?.revokeObjectURL === 'function') URL.revokeObjectURL(url)
  }
  requestController.abort()
  for (const timer of saveTimers.values()) clearTimeout(timer)
  for (const timer of draftTimers.values()) clearTimeout(timer)
})
</script>

<style scoped>
.vp-import-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.vp-validation-status {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--error, #e86b68);
  padding: 15px;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
}
.vp-validation-status.passed {
  color: var(--success, #63b38b);
}
.vp-validation-status p {
  margin: 6px 0 0;
  font-size: 11px;
  color: var(--text-3);
}
.vp-validation-issues {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
}
.vp-validation-issues li {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
}
.vp-validation-issues li > span {
  color: var(--text-3);
  font-size: 10px;
}
.vp-validation-issues li.error > span {
  color: var(--error, #e86b68);
}
.vp-validation-issues p {
  margin: 7px 0 0;
  font-size: 12px;
  line-height: 1.7;
}
.vp-skill-path {
  font-family: monospace;
  overflow-wrap: anywhere;
}
.vp-video-voice-warning {
  margin: 6px 0;
  color: var(--warning, #b77429);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.vp-episode-checks {
  flex: none;
  padding: 5px 8px;
  border: 1px solid color-mix(in srgb, var(--warning, #b77429) 35%, transparent);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--warning, #b77429);
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.vp-episode-checks summary { cursor: pointer; }
.vp-episode-checks > summary > span { margin-inline-start: 4px; }
.vp-episode-material-checks { margin: 4px 0 0; padding: 0; list-style: none; }
.vp-episode-material-checks > li {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 0;
  border-top: 1px solid var(--border);
}
.vp-episode-material-checks > li > div { min-width: 0; }
.vp-episode-material-checks > li > div > * { display: block; }
.vp-episode-material-checks .btn { flex: none; }
.vp-storyboard-advice { margin-top: 4px; border-top: 1px solid var(--border); padding-top: 4px; }
.vp-storyboard-advice h3 { margin: 0; font: inherit; font-weight: 650; }
.vp-storyboard-advice ul { margin: 2px 0; padding-inline-start: 18px; }
.vp-script-lock {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--accent-text);
  font-size: 12px;
}
.vp-confirmed-script {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 50dvh;
  overflow-y: auto;
  padding: 18px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
  color: var(--text-1);
  font: 12px/2 var(--font-body);
  margin: 0;
}
.vp-project-form-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 17px 26px;
  border-top: 1px solid var(--border);
}
.video-preview-page,
.vp-modal-overlay,
.vp-managed-asset-editor,
.vp-delete-dialog,
:global(.vp-workspace-menu) {
  --vp-corner-radius: 7px;
  --button-radius: var(--vp-corner-radius);
  --radius: var(--vp-corner-radius);
  --radius-sm: var(--vp-corner-radius);
  --radius-lg: var(--vp-corner-radius);
}
.video-preview-page {
  --font-body: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif;
  --font-display: var(--font-body);
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  height: 100%;
  min-height: 0;
  padding: 8px 18px 12px;
  gap: 8px;
  color: var(--text-0);
  font-family: var(--font-body);
  -webkit-font-smoothing: auto;
  -moz-osx-font-smoothing: auto;
  overflow: hidden;
}
.video-preview-page :deep(:is(button, input, textarea, select)) {
  font-family: inherit;
}
.video-preview-page :deep(.base-select-inspector .base-select-trigger) {
  border-radius: var(--vp-corner-radius);
}
.video-preview-page:has(> .vp-production) {
  overflow-y: auto;
}
.vp-page-title {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.vp-section-header,
.vp-rail-head,
.vp-rail-head > div,
.vp-editor-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.vp-material-head-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.vp-asset-extract-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--accent-bg);
  font-size: 12px;
  color: var(--text-0);
}
.vp-workflow {
  display: flex;
  flex: none;
  gap: 4px;
}
.vp-workflow button {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 4px 9px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--text-2);
  background: transparent;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.vp-workflow button.active {
  color: var(--text-0);
  background: var(--accent-bg);
  border-color: var(--border-strong);
}
.vp-workspace-actions {
  display: flex;
  flex: 0 1 auto;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-inline-start: auto;
}
.vp-workspace-actions .btn {
  white-space: nowrap;
}
.vp-status-setting {
  margin: 5px 5px 3px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.vp-episode-status { flex: 0 0 120px; width: 120px; }
.vp-episode-status :deep(.base-select-trigger) {
  min-height: 33px;
  padding-inline: 8px;
  font-size: 11px;
}
.vp-status-trigger {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 6px;
  min-height: 31px;
  padding: 4px 7px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius);
  background: var(--surface-input);
  color: var(--text-2);
  font-size: 11px;
  list-style: none;
  cursor: pointer;
}
.vp-status-trigger::-webkit-details-marker { display: none; }
.vp-status-trigger strong { color: var(--text-0); font-weight: 600; }
.vp-status-trigger:hover,
.vp-status-setting[open] .vp-status-trigger { border-color: var(--border-strong); }
.vp-status-trigger:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.vp-status-setting[open] .vp-status-trigger svg { transform: rotate(180deg); }
.vp-status-options {
  margin-top: 4px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius);
}
.vp-menu-context {
  display: grid;
  gap: 4px;
  padding: 4px 8px;
  color: var(--text-3);
  font-size: 11px;
}
.vp-preview-notice {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 11px;
  color: var(--text-3);
  padding: 0 3px;
}
.vp-preview-notice svg {
  color: var(--accent-text);
  flex-shrink: 0;
}
.vp-preview-notice--running {
  color: var(--accent-text);
}
.vp-preview-notice--error,
.vp-preview-notice--error svg {
  color: var(--error);
}
.vp-notice-copy {
  position: relative;
  display: grid;
  min-width: 0;
  overflow: hidden;
}
.vp-notice-sweep {
  position: absolute;
  inset-inline-start: 0;
  inset-block-end: 0;
  width: 100%;
  height: 2px;
  background: linear-gradient(90deg, transparent 5%, var(--accent) 45%, transparent 82%);
  pointer-events: none;
  animation: vp-task-sweep 640ms ease-out both;
}
@keyframes vp-task-sweep {
  from { transform: translateX(-90%); opacity: 0; }
  25% { opacity: .9; }
  to { transform: translateX(90%); opacity: 0; }
}
.vp-preview-notice [role='status'] {
  min-width: 0;
  max-width: 15em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-preview-notice button {
  flex: none;
  padding: 4px 2px;
  background: none;
  border: none;
  color: var(--accent-text);
  font-size: 10px;
  cursor: pointer;
  white-space: nowrap;
}
.vp-panel {
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.vp-production {
  --font-body: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif;
  --font-display: var(--font-body);
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  gap: 8px;
  font-family: var(--font-body);
  -webkit-font-smoothing: auto;
  -moz-osx-font-smoothing: auto;
}
.vp-workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 8px var(--vp-inspector-width, clamp(272px, 24%, 352px));
  grid-template-rows: minmax(0, 1fr);
  flex: 1;
  min-height: 355px;
}
.vp-workbench-divider {
  position: relative;
  display: grid;
  place-items: center;
  cursor: col-resize;
  touch-action: none;
}
.vp-workbench-divider::before {
  content: '';
  width: 3px;
  height: 44px;
  border-radius: 2px;
  background: var(--border-strong);
}
.vp-workbench-divider:hover::before,
.vp-workbench-divider:focus-visible::before,
.vp-workbench--resizing .vp-workbench-divider::before {
  background: var(--accent);
}
.vp-workbench-divider:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: -2px;
}
.vp-workbench--resizing { cursor: col-resize; user-select: none; }
.vp-inspector {
  padding: 9px;
  display: flex;
  flex-direction: column;
  align-self: stretch;
  gap: 7px;
  min-width: 0;
  min-height: 0;
  max-height: 100%;
  overflow-y: auto;
  scrollbar-width: thin;
}
.vp-reference-scroll {
  display: grid;
  align-content: start;
  gap: 6px;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  scrollbar-width: thin;
}
.vp-reference-scroll:has(.vp-reference-target:not(:empty), .vp-segment-checks-target:not(:empty), .vp-episode-checks) {
  min-height: 72px;
}
.vp-reference-target,
.vp-segment-checks-target {
  min-width: 0;
}
.vp-reference-target:empty,
.vp-segment-checks-target:empty {
  display: none;
}
.vp-generation-settings {
  flex: none;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
}
.vp-generation-settings > summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 5px 8px;
  color: var(--text-1);
  font-size: 12px;
  list-style: none;
  cursor: pointer;
}
.vp-generation-settings > summary::-webkit-details-marker {
  display: none;
}
.vp-generation-settings > summary strong,
.vp-generation-settings > summary svg {
  flex: none;
}
.vp-generation-settings[open] > summary svg {
  transform: rotate(180deg);
}
.vp-settings-selection {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-2);
}
.vp-settings-fields {
  display: grid;
  gap: 9px;
  padding: 8px;
  border-top: 1px solid var(--border);
  max-height: min(38dvh, 290px);
  overflow-y: auto;
  overscroll-behavior-y: contain;
}
.vp-section-header {
  flex-shrink: 0;
}
.vp-section-header h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
}
.vp-section-header p {
  margin: 7px 0 0;
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.6;
}
.vp-search {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px;
  background: var(--surface-input);
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--text-3);
}
.vp-search input {
  width: 100%;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  color: var(--text-1);
  font-size: 11px;
}
.vp-wide {
  width: 100%;
  flex-shrink: 0;
}
.vp-editor-panel {
  min-width: 0;
  min-height: 0;
}
.vp-field {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
  font-size: 11px;
  color: var(--text-2);
}
.vp-field .input {
  min-width: 0;
  font-size: 11px;
  padding: 9px;
  width: 100%;
}
.vp-two-fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.vp-field-hint {
  margin: 0;
  color: var(--text-2);
  font-size: 10px;
  line-height: 1.5;
}
.vp-duration-warning {
  color: var(--warning);
}
.vp-inspector-actions {
  display: grid;
  gap: 6px;
  flex-shrink: 0;
}
.vp-link {
  display: flex;
  align-items: center;
  gap: 4px;
  background: none;
  color: var(--accent-text);
  border: 0;
  padding: 0;
  font-size: 10px;
  cursor: pointer;
}
.vp-muted {
  color: var(--warning, #b77429);
  font-size: 10px;
}
.vp-rail {
  --vp-segment-height: 72px;
  padding: 6px 10px 7px;
  flex-shrink: 0;
  min-width: 0;
  border-radius: var(--vp-corner-radius, 7px);
}
.vp-rail-head {
  min-width: 0;
  gap: 5px 12px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.vp-rail-head > div {
  justify-content: flex-start;
  gap: 6px;
}
.vp-rail-summary { white-space: nowrap; flex-wrap: wrap; }
.vp-rail-arrow {
  width: 32px;
  min-height: 28px;
  padding: 0;
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--accent-text);
}
.vp-rail-actions {
  min-width: 0;
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 2px;
}
.vp-rail-head strong {
  font-size: 12px;
  font-weight: 600;
}
.vp-rail-head span {
  font-size: 10px;
  color: var(--text-3);
}
.vp-rail-head .vp-rail-ready {
  color: var(--accent-text);
}
.vp-rail-head .vp-rail-generating {
  color: #64d9ed;
}
.vp-rail-head .vp-rail-queued {
  color: var(--warning, #f0b44c);
}
.vp-rail-actions :is(.btn, .vp-link) {
  flex-shrink: 0;
  min-height: 26px;
  padding: 3px 8px;
  border-radius: var(--vp-corner-radius, 7px);
  font-size: 11px;
  white-space: nowrap;
}
.vp-workspace-actions .btn.vp-project-assets,
.vp-rail-actions .btn.vp-segment-export:not(.vp-rail-view) {
  font-size: 11px;
}
.vp-project-assets.is-generating,
.vp-material-footer-actions .btn.is-generating {
  border-color: var(--accent-border, var(--accent));
  color: var(--accent-text, var(--accent));
}
.vp-project-assets-status {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text, var(--accent));
  font-style: normal;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}
.vp-material-assets-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.vp-asset-generating-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: fit-content;
  margin-top: 4px;
  padding: 2px 7px;
  border: 1px solid var(--accent-border, var(--accent));
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text, var(--accent));
  font-size: 10px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}
.vp-material-assets-heading .vp-asset-generating-pill,
.vp-managed-asset-trailing .vp-asset-generating-pill {
  margin-top: 0;
}
.vp-managed-asset-trailing {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.vp-episode-asset-package.is-generating,
.vp-managed-asset-package.is-generating {
  border-color: var(--accent-border, var(--accent));
}
.vp-rail-view[aria-pressed='true'] {
  color: var(--accent-text);
  border-color: var(--accent);
}
.vp-card-track {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 2px;
}
.vp-card-track::-webkit-scrollbar { height: 12px; }
.vp-card-track::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb-hover); }
.vp-card-track::-webkit-scrollbar-thumb:hover { background: var(--accent); }
.vp-segment-item {
  --vp-segment-action-size: 24px;
  --vp-segment-actions-width: calc(2 * var(--vp-segment-action-size) + 4px);
  position: relative;
  min-width: 0;
  flex: 0 0 clamp(140px, 11vw, 155px);
}
.vp-segment-item--playable {
  --vp-segment-actions-width: calc(3 * var(--vp-segment-action-size) + 8px);
}
.vp-segment-card {
  position: relative;
  display: block;
  width: 100%;
  height: var(--vp-segment-height);
  padding: 0;
  background: #162636;
  color: #f5fbff;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  font-family: inherit;
  text-align: left;
  overflow: hidden;
  cursor: pointer;
}
.vp-segment-card[data-status='generating'] {
  --vp-segment-running-edge: #64d9ed;
  border-color: var(--vp-segment-running-edge);
}
.vp-segment-card[data-status='queued'] {
  border-color: color-mix(in srgb, var(--warning, #f0b44c) 72%, transparent);
}
.vp-segment-card[data-status='queued'] .vp-segment-state {
  color: #fde3a7;
  font-weight: 600;
}
.vp-segment-edge-light {
  position: absolute;
  inset: 0;
  z-index: 1;
  padding: 2px;
  border-radius: calc(var(--vp-corner-radius, 7px) - 1px);
  pointer-events: none;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
}
.vp-segment-edge-light::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(111deg, transparent 27%, var(--vp-segment-running-edge) 45%,
    #e5fdff 50%, var(--vp-segment-running-edge) 55%, transparent 73%);
  animation: vp-segment-edge-sweep 3s ease-in-out infinite;
}
@keyframes vp-segment-edge-sweep {
  0% { transform: translateX(-90%); opacity: 0; }
  24% { opacity: 1; }
  72%, 100% { transform: translateX(90%); opacity: 0; }
}
@supports not (mask-composite: exclude) {
  .vp-segment-edge-light { display: none; }
}
.vp-segment-actions {
  position: absolute;
  z-index: 2;
  inset: 4px 4px auto auto;
  display: flex;
  gap: 4px;
}
.vp-segment-actions > button {
  display: grid;
  place-items: center;
  width: var(--vp-segment-action-size);
  height: var(--vp-segment-action-size);
  padding: 0;
  border: 1px solid #ffffff40;
  border-radius: var(--vp-corner-radius, 7px);
  background: #091827d9;
  color: #fff;
  cursor: pointer;
}
.vp-segment-play:hover,
.vp-segment-upload:hover:not(:disabled) { background: #274754; }
.vp-segment-upload:disabled,
.vp-segment-delete:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.vp-segment-delete:hover:not(:disabled) {
  background: var(--color-danger, #b94c52);
}
.vp-segment-card:focus-visible,
.vp-segment-actions > button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.vp-segment-delete:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.vp-segment-card.selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.vp-segment-art {
  --vp-segment-placeholder-color: #819bad8c;
  position: absolute;
  inset: 0;
  display: block;
  pointer-events: none;
}
.vp-segment-art :deep(.preview-kind-icon) {
  background: transparent;
  color: var(--vp-segment-placeholder-color);
}
.vp-segment-placeholder {
  position: absolute;
  inset: 0;
  margin: auto;
  color: var(--vp-segment-placeholder-color);
}
.vp-segment-art::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, #07152490 0%, #07152416 36%, #071524e8 66%, #071524f5 100%);
}
@media (prefers-reduced-motion: reduce) {
  .vp-preview-notice .animate-spin,
  .vp-notice-sweep,
  .vp-segment-edge-light::before { animation: none; }
  .vp-notice-sweep,
  .vp-segment-edge-light { opacity: 0; }
}
.vp-segment-meta,
.vp-segment-copy {
  position: absolute;
  z-index: 1;
  display: flex;
}
.vp-segment-meta {
  inset: 5px 5px auto;
  align-items: center;
  gap: 4px;
}
.vp-segment-number,
.vp-segment-duration,
.vp-segment-combat {
  display: inline-flex;
  align-items: center;
  min-height: 16px;
  padding: 0 4px;
  border-radius: var(--vp-corner-radius, 7px);
  color: #fff;
  background: #071524c4;
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
}
.vp-segment-number { font-variant-numeric: tabular-nums; }
.vp-segment-combat { min-height: 10px; padding: 0 2px; }
.vp-segment-copy {
  flex-direction: column;
  gap: 3px;
  inset: auto 7px 6px;
}
.vp-segment-copy strong {
  overflow: hidden;
  color: #f5fbff;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-segment-status {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 4px;
  color: #edf5fa;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}
.vp-segment-state {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 4px;
}
.vp-segment-state > :is(i, svg) { flex-shrink: 0; }
.vp-segment-state > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.vp-segment-card:is([data-status='ready'], [data-status='previous']) .vp-segment-state {
  color: #b9fbd7;
  font-weight: 700;
  text-shadow: 0 1px 2px #071524;
}
.vp-segment-shot-count { flex-shrink: 0; margin-inline-start: auto; }
.vp-segment-status i {
  width: 5px;
  height: 5px;
  background: #bdceda;
  border-radius: 50%;
}
.vp-segment-status i.generating {
  background: var(--vp-segment-running-edge);
}
.vp-segment-status :is(i.queued, i.awaitingResult) {
  background: var(--warning);
}
.vp-segment-status :is(i.failed, i.canceled) {
  background: var(--error, #e67579);
}
.vp-card-track--compact .vp-segment-item { flex-basis: calc(116px + var(--vp-segment-actions-width)); }
.vp-card-track--compact .vp-segment-card {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 calc(var(--vp-segment-actions-width) + 9px) 0 6px;
}
.vp-card-track--compact .vp-segment-actions { top: 6px; }
.vp-card-track--compact :is(.vp-segment-meta, .vp-segment-copy) {
  position: static;
  min-width: 0;
}
.vp-card-track--compact .vp-segment-meta { flex-shrink: 0; }
@media (max-height: 900px) and (min-width: 851px) {
  .vp-rail { --vp-segment-height: 65px; }
  .vp-segment-copy { gap: 2px; inset-block-end: 4px; }
}
@media (max-height: 800px) and (min-width: 851px) {
  .vp-rail { --vp-segment-height: 58px; }
  .vp-segment-copy strong { font-size: 11px; }
  .vp-segment-item { --vp-segment-action-size: 21px; }
}
@media (max-width: 650px) {
  .vp-rail { --vp-segment-height: 68px; padding: 4px 8px; }
  .vp-rail-head { row-gap: 3px; }
  .vp-rail-actions { flex-basis: 100%; }
  .vp-segment-item { --vp-segment-action-size: 30px; flex-basis: clamp(130px, 35vw, 145px); }
  .vp-card-track--compact .vp-segment-card { height: 40px; }
  .vp-card-track--compact .vp-segment-actions { top: 5px; }
}
.vp-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
}
.vp-empty h2 {
  font-size: 16px;
}
.vp-empty-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px;
}
.vp-materials {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.65fr) minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
}
.vp-script-editor,
.vp-material-assets {
  min-width: 0;
  min-height: 0;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.vp-script-editor {
  overflow: hidden;
  border-right: 1px solid var(--border);
}
.vp-material-assets { overflow-y: auto; }
.vp-project-title {
  font-size: 14px;
  font-weight: 600;
}
.vp-script-textarea {
  flex: 1;
  resize: none;
  min-height: 0;
  line-height: 2;
  font-size: 12px;
  padding: 18px;
}
.vp-editor-foot {
  font-size: 10px;
  color: var(--text-3);
}
.vp-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 1px dashed var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--accent-bg);
  padding: 23px;
  color: var(--accent-text);
}
.vp-dropzone strong {
  font-size: 12px;
  font-weight: 500;
  color: var(--text-1);
}
.vp-dropzone > span {
  font-size: 10px;
  color: var(--text-3);
}
.vp-material-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: start;
  gap: 15px;
}
.vp-episode-asset-package {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
}
.vp-episode-asset-package-head {
  display: grid;
  gap: 7px;
  padding: 8px;
  cursor: pointer;
}
.vp-asset-package-toggle {
  display: grid;
  align-items: center;
  column-gap: 8px;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: var(--vp-corner-radius, 7px);
  background: transparent;
  color: var(--text-1);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.vp-asset-package-toggle:hover,
.vp-asset-package-toggle[aria-expanded='true'] {
  color: var(--accent-text);
}
.vp-asset-package-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.vp-asset-package-toggle[aria-expanded='true'] .vp-asset-package-chevron {
  transform: rotate(90deg);
}
.vp-episode-asset-package-toggle {
  grid-template-columns: minmax(0, 1fr) auto;
}
.vp-asset-package-cover {
  display: block;
  width: 100%;
  height: 64px;
  padding: 0;
  border: 1px solid var(--border);
  overflow: hidden;
  border-radius: var(--vp-corner-radius, 7px);
  background: transparent;
}
.vp-asset-package-cover-fallback {
  cursor: pointer;
}
.vp-material-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.vp-material-footer-actions .vp-wide {
  flex: 1;
}
.vp-asset-package-heading {
  min-width: 0;
  overflow-wrap: anywhere;
}
.vp-asset-package-heading strong {
  display: block;
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  white-space: normal;
}
.vp-asset-package-heading small {
  display: block;
  margin: 3px 0 0;
  color: var(--text-3);
  font-size: 10px;
}
.vp-asset-package-items {
  display: grid;
  gap: 10px;
  padding: 8px;
  border-top: 1px solid var(--border);
}
.vp-material-card {
  min-width: 0;
}
.vp-material-card > button {
  display: block;
  width: 100%;
  border: 0;
  padding: 0;
  background: none;
  text-align: left;
  color: var(--text-1);
  cursor: pointer;
}
.vp-material-card .vp-material-thumb {
  display: block;
  height: 85px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  overflow: hidden;
}
.vp-material-card strong {
  display: block;
  font-size: 11px;
  font-weight: 500;
  margin-top: 7px;
  overflow-wrap: anywhere;
}
.vp-material-card small {
  display: block;
  font-size: 9px;
  color: var(--text-3);
  margin-top: 4px;
}
.vp-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 180;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--scrim);
  backdrop-filter: blur(7px);
  padding: 22px;
}
.vp-modal {
  display: flex;
  flex-direction: column;
  max-height: 88dvh;
  width: min(740px, 100%);
  background: var(--surface-raised);
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  box-shadow: var(--shadow-elevated);
  overflow: hidden;
  color: var(--text-0);
}
.vp-assets-modal {
  width: min(1080px, 100%);
  height: min(800px, 88dvh);
}
.vp-templates-modal {
  width: min(980px, 100%);
  height: min(760px, 86dvh);
}
.vp-assets-modal > header,
.vp-assets-modal > footer {
  flex-shrink: 0;
}
.vp-modal > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 26px;
  border-bottom: 1px solid var(--border);
}
.vp-modal h2 {
  margin: 6px 0 0;
  font-size: 20px;
  font-weight: 600;
}
.vp-modal-eyebrow {
  font-size: 9px;
  letter-spacing: 0.13em;
  color: var(--accent-text);
}
.vp-modal-body,
.vp-modal :deep(.vp-modal-body:not(.vp-assets-body)) {
  padding: 24px 26px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 17px;
}
.vp-export-clips {
  display: grid;
  gap: 6px;
}
.vp-export-clip {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) max-content max-content;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  cursor: pointer;
}
.vp-export-clip:has(input:disabled) {
  color: var(--text-3);
  cursor: default;
}
.vp-export-clip strong {
  font-size: 12px;
  font-weight: 500;
  overflow-wrap: anywhere;
}
.vp-export-number {
  color: var(--accent-text);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .vp-export-submit .animate-spin { animation: none; }
}
.vp-confirm-delete {
  border-color: var(--error, #c75d63);
  color: var(--error, #e67579);
}
.vp-assets-body {
  flex: 1;
  min-height: 0;
  padding: 0;
  gap: 0;
  overflow: hidden;
}
.vp-assets-toolbar {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 26px 0;
  flex-shrink: 0;
}
.vp-assets-import-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.vp-assets-import-bar .vp-modal-description {
  max-width: 440px;
  font-size: 12px;
}
.vp-assets-import-bar .vp-import-actions {
  justify-content: flex-end;
}
.vp-dropzone.is-importing {
  border-color: var(--accent-border, var(--accent));
  background: var(--accent-bg);
}
.vp-asset-import-progress {
  display: grid;
  gap: 6px;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--accent-border, var(--accent));
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--accent-bg);
  text-align: left;
}
.vp-asset-import-progress-compact {
  margin-top: 4px;
  padding: 8px 10px;
}
.vp-asset-import-progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 12px;
  color: var(--text-0);
}
.vp-asset-import-step,
.vp-asset-import-percent {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.vp-asset-import-percent {
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vp-asset-import-percent strong {
  color: var(--accent-text, var(--accent));
}
.vp-asset-import-progress progress {
  width: 100%;
  height: 6px;
  border: 0;
  border-radius: 999px;
  overflow: hidden;
  accent-color: var(--accent);
}
.vp-asset-import-progress-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  font-size: 11px;
  color: var(--text-2);
}
.vp-asset-import-current {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-1);
}
.vp-asset-generation-bar,
.vp-asset-image-state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.vp-asset-create-trigger {
  margin-left: auto;
}
.vp-asset-error {
  margin: 0;
  color: var(--error, #d58484);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.vp-asset-manage-tabs {
  display: flex;
  gap: 22px;
  overflow-x: auto;
  border-bottom: 1px solid var(--border);
}
.vp-asset-manage-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex-shrink: 0;
  padding: 0 0 13px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--text-3);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.vp-asset-manage-tabs button span {
  min-width: 22px;
  padding: 2px 6px;
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
  color: var(--text-2);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.vp-asset-manage-tabs button:hover,
.vp-asset-manage-tabs button.active {
  color: var(--accent-text);
}
.vp-asset-manage-tabs button.active {
  border-bottom-color: var(--accent);
}
.vp-asset-manage-tabs button.active span {
  color: var(--accent-text);
  background: var(--accent-bg);
}
.vp-asset-manage-tabs button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.vp-episode-asset-tabs {
  flex-shrink: 0;
  gap: 12px;
  overscroll-behavior-x: contain;
}
.vp-episode-asset-tabs button {
  min-height: 34px;
  padding-bottom: 6px;
}
.vp-managed-assets {
  min-height: 0;
  flex: 1;
  padding: 18px 26px 24px;
  overflow: auto;
  scrollbar-gutter: stable;
}
.vp-managed-assets:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -4px;
}
.vp-more-assets {
  display: flex;
  margin: 16px auto 0;
}
.vp-assets-import-report {
  margin-bottom: 16px;
}
.vp-managed-asset-package {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 84px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
}
.vp-managed-asset-main {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px;
  border: 1px solid transparent;
  border-radius: var(--vp-corner-radius, 7px);
  background: transparent;
  color: var(--text-1);
  cursor: pointer;
}
.vp-managed-asset-main:hover { border-color: var(--border-strong); }
.vp-managed-asset-edit {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  align-self: stretch;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px 0;
  border: 0;
  border-radius: var(--vp-corner-radius, 7px);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.vp-managed-asset-edit:has(> .vp-managed-asset-cover) {
  grid-template-columns: auto minmax(0, 1fr) auto;
}
.vp-managed-asset-edit:focus-visible,
.vp-managed-asset-children button:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.vp-managed-asset-cover,
.vp-managed-asset-child-cover {
  display: block;
  flex-shrink: 0;
  width: 72px;
  height: 54px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
}
.vp-managed-asset-children {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 0 0;
  margin: 4px 0 0;
  border-top: 1px solid var(--border);
  list-style: none;
}
.vp-managed-asset-child {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
  transition: border-color .15s ease;
}
.vp-managed-asset-child:hover { border-color: var(--border-strong); }
.vp-managed-asset-children button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: auto;
  padding: 0;
  border: 0;
  border-radius: calc(var(--vp-corner-radius, 7px) - 2px);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
}
.vp-managed-asset-child-edit {
  display: inline-flex;
}
.vp-managed-asset-child-preview {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 1;
  width: 20px;
  height: 20px;
  border: 1px solid rgb(255 255 255 / 26%) !important;
  border-radius: 5px !important;
  background: rgb(9 18 28 / 76%) !important;
  color: #f4f8fb !important;
  opacity: .84;
  transition: opacity .15s ease, border-color .15s ease, background-color .15s ease;
}
.vp-managed-asset-child:hover .vp-managed-asset-child-preview,
.vp-managed-asset-child-preview:focus-visible {
  opacity: 1;
}
.vp-managed-asset-child-preview:hover {
  border-color: var(--accent, #8ed7cf) !important;
  background: rgb(9 18 28 / 92%) !important;
  color: var(--accent, #8ed7cf) !important;
}
.vp-managed-asset-child-cover { width: 60px; height: 44px; border: 0; border-radius: calc(var(--vp-corner-radius, 7px) - 2px); }
.vp-managed-asset-children button:is(:hover, :focus-visible)::after {
  position: absolute;
  z-index: 2;
  inset-inline-start: 0;
  inset-block-end: calc(100% + 4px);
  box-sizing: border-box;
  max-inline-size: 100%;
  padding: 5px 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
  color: var(--text-1);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
  pointer-events: none;
  content: attr(data-asset-name);
}
.vp-managed-asset-children:has(button:hover) button:not(:hover)::after { content: none; }
.vp-managed-asset-editor {
  width: min(680px, calc(100vw - 26px));
  max-height: calc(100dvh - 26px);
  padding: 15px;
  margin: auto;
  overflow: auto;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
  color: var(--text-1);
}
.vp-managed-asset-editor::backdrop { background: rgb(0 0 0 / 48%); }
.vp-managed-asset-editor > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.vp-managed-asset-editor h2 { margin: 0; min-width: 0; font-size: 16px; overflow-wrap: anywhere; }
.vp-managed-asset-child.is-generating {
  border-color: var(--accent-border, var(--accent));
  background: var(--accent-bg);
}
.vp-managed-asset-child-status {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 6px 0 4px;
  color: var(--accent-text, var(--accent));
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}
.vp-managed-asset-editor .vp-modal-header-actions { flex-shrink: 0; }
.vp-managed-asset-child-form {
  display: grid;
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
}
.vp-managed-asset-child-form label { display: grid; gap: 5px; font-size: 12px; color: var(--text-2); }
.vp-managed-asset-child-form .input { width: 100%; }
.vp-managed-asset-child-form .vp-modal-header-actions { justify-content: flex-end; }
.vp-variant-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11px; color: var(--text-3); }
.vp-preset-chip { border: 1px solid var(--border); border-radius: 999px; background: var(--surface-input, var(--bg-input)); color: var(--text-2); padding: 2px 8px; font-size: 11px; cursor: pointer; }
.vp-preset-chip:hover { border-color: var(--accent, #4e8df5); color: var(--text-0); }
.vp-managed-asset-merge-form { display: grid; gap: 12px; padding: 14px 16px; }
.vp-managed-asset-merge-form > label,
.vp-merge-target-field { display: grid; gap: 5px; font-size: 12px; color: var(--text-2); }
.vp-managed-asset-merge-form .input { width: 100%; }
.vp-merge-modes { display: grid; gap: 8px; border: 1px solid var(--border); border-radius: var(--vp-corner-radius, 7px); padding: 10px 12px; margin: 0; }
.vp-merge-modes legend { font-size: 11px; color: var(--text-3); padding: 0 4px; }
.vp-merge-mode-option { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; color: var(--text-1); cursor: pointer; }
.vp-merge-mode-option input { margin-top: 3px; flex: none; }
.vp-merge-mode-option span { display: grid; gap: 2px; }
.vp-merge-mode-option small { font-size: 11px; color: var(--text-3); line-height: 1.45; }
.vp-asset-version-input { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.vp-asset-version-input > span { flex-shrink: 0; color: var(--text-3); }
.vp-asset-aliases { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; }
.vp-asset-aliases-label { flex-shrink: 0; color: var(--text-3); padding-top: 3px; }
.vp-asset-aliases-list { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; flex: 1; }
.vp-alias-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-input, var(--bg-input)); font-size: 11px; color: var(--text-1); }
.vp-alias-remove { display: inline-flex; align-items: center; border: 0; background: transparent; color: var(--text-3); padding: 0; cursor: pointer; }
.vp-alias-remove:hover { color: var(--danger, #e05252); }
.vp-alias-add-btn { display: inline-flex; align-items: center; gap: 3px; border: 1px dashed var(--border); border-radius: 999px; background: transparent; color: var(--text-2); padding: 2px 8px; font-size: 11px; cursor: pointer; }
.vp-alias-add-btn:hover { border-color: var(--accent, #4e8df5); color: var(--text-0); }
.vp-alias-form { display: inline-flex; align-items: center; gap: 4px; }
.vp-alias-input { width: 136px; padding: 2px 7px; font-size: 11px; height: 26px; }
.vp-asset-version-label {
  color: var(--accent-text);
}
.vp-asset-edit-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 12px;
}
.vp-assets-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 220px;
  color: var(--text-3);
  font-size: 12px;
  text-align: center;
}
.vp-assets-empty strong {
  color: var(--text-1);
  font-size: 14px;
  font-weight: 500;
}
.vp-modal > footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 17px 26px;
  border-top: 1px solid var(--border);
}
.vp-modal-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.vp-asset-image-progress {
  display: grid;
  gap: 4px;
  min-inline-size: 106px;
  max-inline-size: 190px;
  margin-inline-end: 8px;
  color: var(--text-2);
  font-size: 11px;
}
.vp-asset-image-progress-heading,
.vp-asset-image-progress-results {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.vp-asset-image-progress-heading { justify-content: space-between; }
.vp-asset-image-progress-heading strong {
  color: var(--accent-text);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.vp-asset-image-progress progress {
  display: block;
  inline-size: 100%;
  block-size: 4px;
  accent-color: var(--accent-text);
}
.vp-asset-image-progress-results { flex-wrap: wrap; gap: 2px 8px; }
.vp-asset-image-progress-results .vp-asset-error { font-size: inherit; }
@media (max-width: 600px) {
  .vp-assets-modal > header:has(.vp-asset-image-progress) { flex-wrap: wrap; gap: 8px; }
  .vp-assets-modal > header .vp-modal-header-actions { flex-wrap: wrap; }
}
.vp-modal-script {
  height: 320px;
  resize: vertical;
  font-size: 12px;
  line-height: 1.9;
  padding: 15px;
}
.vp-modal-description {
  font-size: 11px;
  line-height: 1.9;
  color: var(--text-3);
  margin: 0;
}
.vp-ai-error-detail {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  line-height: 1.7;
  color: var(--text-1);
}
.vp-asset-edit-row {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr);
  gap: 10px 12px;
  align-items: center;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input);
  transition: border-color 0.18s;
}
.vp-asset-edit-row:hover {
  border-color: var(--border-strong);
}
.vp-asset-edit-image {
  position: relative;
  display: block;
  width: 68px;
  height: 76px;
  overflow: hidden;
  border-radius: var(--vp-corner-radius, 7px);
  border: 1px solid var(--border);
}
.vp-asset-edit-image.is-replacing .preview-uploaded {
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: .72;
}
.vp-asset-replacing-overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 35%);
  color: #fff;
}
button.vp-asset-preview-trigger {
  padding: 0;
  background: transparent;
  cursor: zoom-in;
}
.vp-asset-preview-trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.vp-asset-edit-fields {
  display: flex;
  flex-direction: column;
  gap: 9px;
  min-width: 0;
}
.vp-asset-edit-row .input {
  width: 100%;
  min-width: 0;
  height: 36px;
  font-size: 12px;
  padding: 8px 10px;
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
}
.vp-asset-edit-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.vp-asset-kind-select {
  width: 88px;
  flex-shrink: 0;
}
.vp-asset-kind-select :deep(.base-select-trigger) {
  min-height: 28px;
  padding: 0 9px;
  border-radius: var(--vp-corner-radius, 7px);
  border-color: var(--border);
  background: var(--surface-raised);
  box-shadow: none;
  font-size: 11px;
  font-weight: 500;
}
.vp-asset-kind-select :deep(.base-select-trigger:hover),
.vp-asset-kind-select :deep(.base-select-trigger.open),
.vp-asset-kind-select :deep(.base-select-trigger:focus-visible) {
  border-color: var(--accent);
  background: var(--accent-bg);
}
.vp-asset-source {
  overflow: hidden;
  color: var(--text-3);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-asset-edit-actions {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}
.vp-asset-edit-actions > .btn {
  min-height: 30px;
  white-space: nowrap;
}
.vp-asset-image-prompt {
  grid-column: 1 / -1;
  display: grid;
  gap: 6px;
  color: var(--text-2);
  font-size: 11px;
}
.vp-asset-image-prompt > label {
  display: grid;
  gap: 5px;
}
.vp-asset-image-prompt .textarea {
  width: 100%;
  min-height: 70px;
  padding: 7px 9px;
  resize: vertical;
  font: inherit;
  line-height: 1.55;
}
.vp-asset-image-state {
  justify-content: space-between;
}
.vp-asset-image-state > span:last-child {
  margin-inline-start: auto;
}
.vp-asset-image-selection {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.vp-asset-image-selection input {
  accent-color: var(--accent);
}
.vp-asset-replace {
  position: relative;
  cursor: pointer;
}
.vp-asset-replace:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.vp-asset-replace:has(input:disabled) {
  opacity: .45;
  cursor: not-allowed;
}
.vp-asset-replace.is-replacing {
  opacity: .9;
  cursor: wait;
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--accent-text);
}
.vp-asset-replace-error {
  grid-column: 1 / -1;
  margin: 0;
}
.vp-replace-file {
  position: absolute;
  inset: 0;
  width: 100%;
  opacity: 0;
  cursor: inherit;
}
.vp-asset-delete {
  width: 30px;
  min-width: 30px;
  height: 30px;
  margin-inline-start: auto;
  padding: 0;
  border-color: transparent;
  background: transparent;
  box-shadow: none;
  color: var(--text-3);
}
.vp-asset-delete:hover:not(:disabled) {
  color: var(--error);
  border-color: var(--error);
  background: var(--error-bg);
}
.vp-delete-dialog {
  width: min(420px, calc(100% - 32px));
  margin: auto;
  padding: 24px;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
  color: var(--text-0);
  box-shadow: var(--shadow-elevated);
}
.vp-delete-dialog::backdrop {
  background: var(--scrim);
}
.vp-delete-dialog h2 {
  margin: 0;
  font-size: 17px;
}
.vp-delete-dialog p {
  margin: 8px 0 16px;
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.vp-delete-dialog .vp-delete-error {
  color: var(--action-danger);
}
.vp-delete-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.vp-voice-batch-status { font-size: 12px; color: var(--text-2); }
.vp-voice-batch-model { max-width: 100%; min-width: 0; flex: 1; border: 1px solid var(--border); border-radius: 6px; padding: 7px; background: var(--bg-2); color: var(--text-1); }
.vp-batch-images label {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 13px;
  cursor: pointer;
}
.vp-batch-images input { accent-color: var(--accent); }
.vp-batch-primary { margin-bottom: 14px; color: var(--text-2); }
.vp-batch-option {
  margin: 8px 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
}
.vp-batch-option.chosen { border-color: var(--accent); background: var(--button-bg); }
.vp-batch-option strong { margin-left: auto; font-variant-numeric: tabular-nums; }
.vp-batch-option.chosen strong { color: var(--accent); }
.vp-merge-confirm-dialog {
  width: min(520px, calc(100% - 32px));
}
.vp-merge-confirm-summary {
  display: grid;
  gap: 10px;
  margin: 0 0 18px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
}
.vp-merge-confirm-summary > div {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  font-size: 12.5px;
  line-height: 1.5;
}
.vp-merge-confirm-summary dt {
  color: var(--text-3);
  font-weight: 500;
}
.vp-merge-confirm-summary dd {
  margin: 0;
  color: var(--text-1);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  overflow-wrap: anywhere;
}
.vp-merge-confirm-asset {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.vp-merge-confirm-thumb {
  display: block;
  flex: none;
  width: 60px;
  height: 44px;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
  cursor: zoom-in;
}
.vp-merge-confirm-thumb:hover,
.vp-merge-confirm-thumb:focus-visible {
  border-color: var(--accent, #8ed7cf);
  outline: 2px solid color-mix(in srgb, var(--accent, #8ed7cf) 35%, transparent);
  outline-offset: 1px;
}
.vp-merge-confirm-thumb.is-empty {
  border-color: var(--border);
  cursor: default;
}
.vp-merge-confirm-asset-info {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.vp-merge-confirm-asset-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.vp-merge-confirm-summary strong {
  color: var(--text-0);
}
.vp-merge-confirm-meta {
  color: var(--text-3);
  font-size: 11.5px;
}
.vp-merge-confirm-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--border);
  font-size: 11px;
  color: var(--accent-text, var(--accent));
}
.vp-merge-confirm-note {
  color: var(--text-2);
  font-size: 12px;
}
.vp-merge-hover-preview {
  position: fixed;
  z-index: 20;
  width: min(340px, calc(100vw - 24px));
  padding: 8px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface-raised);
  box-shadow: 0 18px 48px rgb(0 0 0 / 55%);
  pointer-events: none;
}
.vp-merge-hover-preview img {
  display: block;
  width: 100%;
  max-height: 220px;
  border-radius: 6px;
  object-fit: contain;
  background: var(--surface-input, var(--bg-2));
}
.vp-merge-hover-preview-caption {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-top: 6px;
  font-size: 11.5px;
}
.vp-merge-hover-preview-caption strong {
  color: var(--text-0);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vp-merge-hover-preview-caption span {
  flex: none;
  color: var(--text-3);
  font-size: 11px;
}
.vp-asset-edit-row .vp-asset-voice {
  grid-column: 1 / -1;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
@media (min-width: 1600px) {
  .video-preview-page {
    padding-inline: 22px;
  }
}
@media (max-width: 1100px) {
  .video-preview-page {
    padding-inline: 10px;
  }
  .vp-inspector {
    padding: 8px;
  }
  .vp-preview-notice [role='status'] { max-width: 9em; }
}
@media (max-width: 850px) {
  .video-preview-page {
    height: 100%;
    min-height: 0;
    overflow: auto;
    padding-bottom: max(18px, env(safe-area-inset-bottom));
  }
  .vp-production,
  .vp-workbench,
  .vp-materials {
    flex: none;
    min-height: 0;
  }
  .vp-workbench {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto;
    gap: 8px;
  }
  .vp-workbench-divider { display: none; }
  .vp-inspector {
    grid-column: 1/-1;
    max-height: none;
    overflow: visible;
  }
  .vp-reference-scroll,
  .vp-settings-fields {
    flex: none;
    max-height: none;
    overflow: visible;
  }
  .vp-production {
    overflow: visible;
  }
  .vp-script-editor,
  .vp-material-assets {
    min-width: 0;
    overflow: visible;
  }
  .vp-material-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .vp-script-textarea { min-height: clamp(250px, 48dvh, 520px); }
}
@media (max-width: 760px), (max-width: 960px) and (max-height: 500px) and (pointer: coarse) {
  .vp-asset-edit-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .vp-assets-import-bar {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
  .vp-assets-body {
    overflow: auto;
    overscroll-behavior-y: contain;
  }
  .vp-managed-assets,
  .vp-confirmed-script {
    flex: none;
    max-height: none;
    overflow: visible;
  }
  .vp-modal-overlay {
    padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right)) max(8px, env(safe-area-inset-bottom)) max(8px, env(safe-area-inset-left));
  }
  .vp-modal {
    max-height: 100%;
  }
  .vp-assets-modal {
    height: 100%;
  }
  .vp-modal > header,
  .vp-modal-body,
  .vp-modal :deep(.vp-modal-body:not(.vp-assets-body)),
  .vp-modal > footer,
  .vp-project-form-footer {
    padding: 12px;
  }
  .vp-modal > header {
    gap: 8px;
    flex-shrink: 0;
  }
  .vp-modal h2 {
    font-size: 17px;
    overflow-wrap: anywhere;
  }
  .vp-modal-body {
    min-height: 0;
    overscroll-behavior-y: contain;
  }
  .vp-modal > footer,
  .vp-project-form-footer {
    flex-wrap: wrap;
    flex-shrink: 0;
    gap: 6px;
  }
  .vp-assets-body {
    padding: 0;
  }
}
@media (max-width: 600px) {
  .video-preview-page {
    padding: 10px 12px;
    gap: 10px;
    padding-bottom: max(16px, env(safe-area-inset-bottom));
  }
  .vp-workbench {
    display: flex;
    flex-direction: column;
  }
  .vp-inspector {
    padding: 10px;
    gap: 9px;
  }
  .vp-inspector .vp-field { gap: 4px; }
  .vp-inspector :deep(.sv-model-select) { gap: 4px; }
  .vp-inspector :deep(.sv-model-select .base-select-trigger) { padding-block: 3px; }
  .vp-workflow button {
    justify-content: center;
    min-height: 34px;
    padding: 4px 6px;
    font-size: 11px;
    gap: 4px;
  }
  .vp-workflow button svg { display: none; }
  .vp-project-assets { padding-inline: 8px; }
  .vp-project-assets > span { display: none; }
  .vp-workspace-actions { gap: 4px; }
  .vp-workspace-actions .btn { min-height: 34px; }
  .vp-workspace-actions:has(.vp-preview-notice button) { flex-wrap: wrap; }
  .vp-preview-notice:has(button) {
    order: 1;
    flex-basis: 100%;
  }
  .vp-materials {
    display: flex;
    flex-direction: column;
  }
  .vp-script-editor {
    border: 0;
  }
  .vp-script-editor,
  .vp-material-assets {
    padding: 10px;
    gap: 8px;
  }
  .vp-script-textarea {
    flex: none;
    min-height: clamp(220px, 42dvh, 420px);
    font-size: 14px;
    padding: 10px;
  }
  .vp-dropzone {
    padding: 12px;
  }
  .vp-material-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .vp-modal :is(.input, .textarea, input[type='search']),
  .vp-script-editor .vp-project-title {
    font-size: 14px;
  }
  .vp-assets-toolbar {
    padding: 8px 10px 0;
    gap: 6px;
  }
  .vp-managed-assets {
    padding: 8px 10px;
    scrollbar-gutter: auto;
  }
  .vp-assets-modal > header, .vp-assets-modal > footer { padding: 8px 10px; }
  .vp-assets-modal h2 { font-size: 15px; }
  .vp-assets-modal :is(.btn, .vp-asset-manage-tabs button) { min-height: 34px; }
  .vp-assets-modal .btn { font-size: 11px; padding-inline: 7px; }
  .vp-assets-modal .btn svg { width: 12px; flex: none; }
  .vp-asset-edit-grid { gap: 7px; }
  .vp-asset-manage-tabs {
    gap: 12px;
  }
  .vp-asset-edit-row {
    grid-template-columns: 52px minmax(0, 1fr);
    gap: 6px 8px;
    padding: 8px;
  }
  .vp-asset-edit-image {
    width: 52px;
    height: 54px;
  }
  .vp-asset-edit-actions {
    flex-wrap: wrap;
    justify-content: flex-start;
    gap: 6px;
  }
  .vp-asset-edit-actions > .btn:not(.vp-asset-delete) {
    flex: 1 0 auto;
    justify-content: center;
  }
  .vp-asset-manage-tabs {
    overscroll-behavior-x: contain;
  }
  .vp-modal > header .btn,
  .vp-modal > footer .btn {
    min-height: 34px;
    font-size: 11px;
  }
  .vp-inspector :deep(.base-select-trigger),
  html:root body .vp-inspector-actions .btn {
    min-height: 32px;
    font-size: 11px;
  }
  .vp-assets-modal > header .btn, .vp-assets-modal > footer .btn { min-height: 34px; }
  .vp-export-clip {
    gap: 5px;
    padding-inline: 7px;
  }
}
@media (max-width: 350px) {
  .vp-workflow button { padding-inline: 4px; }
  .vp-preview-notice { font-size: 10px; }
}
</style>
