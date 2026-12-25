<template>
  <section class="sv-editor" @keydown="onPromptHistoryKeydown">
    <header class="sv-head">
      <div class="sv-eyebrow">
        <template v-if="segmentNumber">视频编号 {{ String(segmentNumber).padStart(2, '0') }}<span v-if="segmentCount"> / 共 {{ segmentCount }} 段</span></template>
        <template v-else>分镜片段</template>
      </div>
      <h2 :title="card.title">{{ card.title }}</h2>
      <div class="sv-meta">
        <span v-if="segmentStart !== undefined">{{ timecode(segmentStart) }}–{{ timecode(segmentStart + card.duration) }}</span><span v-if="segmentStart !== undefined">·</span>
        <span>{{ totalDuration }} 秒</span><span>·</span>
        <span>{{ card.shots.length }} 个镜头</span>
        <span v-if="overLimit" class="sv-error">超过 30 秒上限</span>
      </div>
      <button type="button" class="sv-button sv-quiet sv-reference-jump" :aria-controls="referencePanelId" @click="openSegmentChecks">本段参考</button>
    </header>

    <div class="sv-command-bar">
      <nav class="sv-tabs" aria-label="片段编辑">
        <button
          v-for="item in tabs"
          :key="item.id"
          type="button"
          :class="{ active: tab === item.id }"
          :aria-pressed="tab === item.id"
          @click="tab = item.id"
        >
          {{ item.label }}
        </button>
      </nav>
      <div v-if="tab === 'prompt'" class="sv-prompt-tools">
        <p v-if="waitingForFinalPrompt" class="sv-prompt-guide" role="status">正在核对提示词与参考素材…</p>
        <p v-else class="sv-prompt-guide" :title="promptGuide">{{ promptGuide }}</p>
        <div class="sv-prompt-actions">
          <span class="sv-caption">{{ promptDisplayText.length }} 字</span>
          <button
            v-if="findReplace"
            class="sv-button sv-quiet sv-find-trigger"
            :class="{ active: findReplace.open.value }"
            type="button"
            aria-keyshortcuts="Control+H Meta+Shift+H"
            :aria-pressed="findReplace.open.value"
            title="查找与替换提示词或错配资产 (Ctrl+H / ⌘⇧H)"
            @click="openFindReplaceFromToolbar"
          >
            <Search :size="12" aria-hidden="true" />
            <span>查找替换</span>
            <span
              v-if="!findReplace.open.value && findReplace.episodeSuspiciousCount.value > 0"
              class="sv-find-badge"
              :title="`本集发现 ${findReplace.episodeSuspiciousCount.value} 类疑似错配 @资产`"
            />
          </button>
          <button class="sv-button sv-quiet" type="button" aria-keyshortcuts="Control+Z Meta+Z"
            :disabled="!canUndoPrompt" @click="undoPromptFromToolbar">撤销</button>
          <button
            v-if="finalPrompt && hasPromptBody"
            class="sv-button sv-quiet"
            type="button"
            :disabled="waitingForFinalPrompt || card.promptNeedsSync || blankFinalPrompt || finalPromptDelivery?.source === 'draft' || (!resolveFinalPrompt && !verifiedFinalPrompt)"
            @click="copyFinalPrompt"
          >
            复制提示词
          </button>
          <span v-if="promptCopyStatus" class="sv-caption" role="status">{{ promptCopyStatus }}</span>
        </div>
      </div>
    </div>

    <ScriptVideoFindReplaceBar
      v-if="tab === 'prompt' && findReplace?.open.value"
      :controller="findReplace"
      :assets="assets"
      :episode-asset-ids="episodeAssetIds"
      :active-episode-id="episodeId || ''"
      :active-card-id="card.id"
      @close="focusPromptAfterFindClose"
    />

    <div class="sv-body" :class="{
      'sv-body-prompt': tab === 'prompt',
      'sv-body-preview': tab === 'preview' && previewVideoUrl,
    }">
      <template v-if="tab === 'prompt'">
        <MentionTextarea
          ref="promptInput"
          :model-value="promptDisplayText"
          :options="promptDisplayOptions"
          :search-highlights="findReplace?.activeCardHighlights.value"
          :pick-mention-on-click="Boolean(findReplace?.open.value)"
          :readonly="waitingForFinalPrompt"
          searchable
          manage-history
          :preview-on-hover="true"
          :resolve-preview-ranges="previewRanges"
          :rows="12"
          input-class="sv-prompt-input"
          placeholder="描述画面、动作和声音，输入 @ 引用素材…"
          @focus="beginPromptEdit"
          @compositionstart="startPromptComposition"
          @compositionend="compositionProjection = undefined"
          @update:model-value="editPrompt"
          @history="movePromptHistory"
          @commit="finishPromptEdit"
          @mention-click="onPromptMentionClick"
        />
      </template>

      <ScriptVideoPreviewRevision
        v-else-if="tab === 'revise'"
        :card="card"
        :assets="assets"
        :asset-context="assetContext"
        :request-revision="requestRevision"
        :revision-state="revisionState"
        :revision-blocked="revisionBlocked"
        :restored-revision="restoredRevision"
        @apply="applyRevision"
        @close="tab = 'prompt'"
        @cancel="emit('cancel-revision')"
        @consume-restored-revision="emit('consume-restored-revision')"
      />

      <template v-else-if="tab === 'shots'">
        <details v-if="production" class="sv-specs">
          <summary>本集制作规格、人物与声音锁定</summary>
          <dl class="sv-facts">
            <div v-for="item in productionFacts" :key="item.label"><dt>{{ item.label }}</dt><dd>{{ item.text }}</dd></div>
          </dl>
          <template v-if="production.characters?.length">
            <h4>人物与声音锁定</h4>
            <div class="sv-table-wrap">
              <table class="sv-voices">
                <thead><tr><th scope="col">角色</th><th scope="col">外观与身份锚点</th><th scope="col">声音、语速与情绪</th></tr></thead>
                <tbody><tr v-for="(character, index) in production.characters" :key="index">
                  <th scope="row">{{ character.name }}</th><td>{{ character.appearance }}</td><td>{{ character.voice }}</td>
                </tr></tbody>
              </table>
            </div>
          </template>
          <template v-if="production.interfacePrompt">
            <h4>界面提示词</h4><p>{{ production.interfacePrompt }}</p>
          </template>
        </details>
        <p v-if="!card.manuallyAdded && !card.preservePromptFormat && (!production || missingMetadata.length)" class="sv-legacy-note" role="status">
          {{ !production ? '本集缺少完整制作规格。' : '' }}{{ missingMetadata.length ? '本段缺少' + missingMetadata.join('、') + '。' : '' }}请在「剧本与资产」重新生成正式分镜。
        </p>
        <div v-if="card.openingRecap" class="sv-continuity-line"><strong>前镜回顾</strong><p>{{ card.openingRecap }}</p></div>
        <div v-if="card.opening" class="sv-continuity-line"><strong>{{ card.openingRecap ? '本段开场' : '←承上' }}</strong><p>{{ card.opening }}</p></div>
        <dl class="sv-facts sv-card-facts">
          <div v-if="card.scene"><dt>场景</dt><dd>{{ card.scene }}</dd></div>
          <div v-if="card.characters"><dt>人物</dt><dd>{{ card.characters }}</dd></div>
          <div><dt>总时长</dt><dd>{{ card.duration }} 秒</dd></div>
          <div v-if="card.independentGeneration"><dt>独立生成</dt><dd>{{ card.independentGeneration }}</dd></div>
        </dl>
        <div class="sv-section-head sv-shot-tools">
          <h3>正式分镜</h3>
          <div>
            <button type="button" class="sv-button sv-quiet" :aria-pressed="editingShots" @click="editingShots = !editingShots">
              {{ editingShots ? '结束编辑' : '编辑镜头' }}
            </button>
            <button type="button" class="sv-button sv-quiet" @click="addShot">＋ 添加镜头</button>
          </div>
        </div>
        <div v-if="card.shots.length" class="sv-table-wrap sv-shot-table-wrap">
          <table class="sv-shot-table" role="table" aria-label="正式分镜">
            <colgroup><col class="sv-col-number" /><col class="sv-col-time" /><col class="sv-col-camera" /><col class="sv-col-action" /><col /></colgroup>
            <thead role="rowgroup"><tr role="row">
              <th scope="col" role="columnheader">镜号</th><th scope="col" role="columnheader">时长</th><th scope="col" role="columnheader">景别／机位／运动</th><th scope="col" role="columnheader">画面与动作</th><th scope="col" role="columnheader">对白／音效</th>
            </tr></thead>
            <tbody role="rowgroup"><tr v-for="(shot, index) in card.shots" :key="shot.id" role="row">
              <th scope="row" role="rowheader"><span class="sv-shot-mobile-label" aria-hidden="true">镜号</span><span class="sv-shot-number">{{ String(index + 1).padStart(2, '0') }}</span>
                <button v-if="editingShots" class="sv-remove" type="button" :aria-label="`删除镜头 ${index + 1}`" @click="removeShot(index)">删除</button>
              </th>
              <td role="cell">
                <span class="sv-shot-mobile-label" aria-hidden="true">时长</span>
                <label v-if="editingShots" class="sv-duration"><input type="number" min="0.1" max="30" step="0.1" :value="shot.duration"
                  :aria-label="`镜头 ${index + 1} 时长（秒）`" @change="updateShot(index, 'duration', ($event.target as HTMLInputElement).value)" /> 秒</label>
                <span v-else>{{ shot.duration }} 秒</span>
              </td>
              <td v-for="column in shotColumns" :key="column.key" role="cell">
                <span class="sv-shot-mobile-label" aria-hidden="true">{{ column.label }}</span>
                <textarea v-if="editingShots" :value="shot[column.key]" rows="5" :aria-label="`镜头 ${index + 1} ${column.label}`"
                  @input="updateShot(index, column.key, ($event.target as HTMLTextAreaElement).value)" />
                <template v-else>{{ shot[column.key] || '—' }}</template>
              </td>
            </tr></tbody>
          </table>
        </div>
        <p v-else class="sv-empty">还没有镜头，添加一个镜头开始编辑。</p>
        <p :class="['sv-duration-note', { error: overLimit || totalDuration !== card.duration }]">
          镜头合计 {{ totalDuration }} 秒<span v-if="totalDuration !== card.duration">，与片段总时长 {{ card.duration }} 秒不一致</span><span v-if="overLimit">，请调整到 30 秒以内</span>
        </p>
        <div v-if="card.ending" class="sv-continuity-line sv-ending"><strong>→衔接</strong><p>{{ card.ending }}</p></div>
      </template>

      <template v-else-if="tab === 'continuity'">
        <div v-if="card.openingRecap" class="sv-continuity-line"><strong>前镜回顾</strong><p>{{ card.openingRecap }}</p></div>
        <div class="sv-continuity-line"><strong>{{ card.openingRecap ? '本段开场' : '←承上' }}</strong><p>{{ card.opening || '未记录承上内容，请按完整 Skill 重新生成正式分镜。' }}</p></div>
        <div class="sv-continuity-line sv-ending"><strong>→衔接</strong><p>{{ card.ending || '未记录衔接内容，请按完整 Skill 重新生成正式分镜。' }}</p></div>
      </template>

      <div
        v-else-if="tab === 'preview' && previewVideoUrl"
        class="sv-player"
      >
        <video
          ref="inlineVideo"
          :src="previewVideoUrl"
          controls
          preload="metadata"
        />
      </div>
      <ScriptVideoVideoVersions
        v-else-if="tab === 'versions'"
        :versions="videoVersions"
        :filename="videoFilename"
        :official-url="officialVideoUrl"
        :promoting="promotingVideoVersion"
        :generation-pending="isGenerating"
        @preview="(url, version) => openMediaPreview('video', `${card.title} · 版本 ${version}`, url)"
        @promote="$emit('promote-video-version', $event)"
      />
    </div>

    <Teleport :to="referencePanelTarget || 'body'" :disabled="!referencePanelTarget">
      <section :id="referencePanelId" ref="referencePanel" class="sv-reference-panel"
        :class="{ 'sv-reference-panel-inline': !referencePanelTarget }" aria-label="本段参考" tabindex="-1"
        @keydown="onPromptHistoryKeydown">
        <div class="sv-reference-head">
          <h3>本段参考素材</h3>
          <span class="sv-caption">{{ selectedAssets.length }} 项</span>
          <button
            v-if="addableReferenceAssets.length"
            type="button"
            class="sv-button sv-quiet sv-reference-add-toggle"
            :aria-expanded="referencePickerOpen"
            :disabled="isGenerating"
            @click="toggleReferencePicker"
          >
            {{ referencePickerOpen ? '收起' : '+ 添加素材' }}
          </button>
        </div>
        <div v-if="referencePickerOpen && addableReferenceAssets.length" class="sv-reference-picker">
          <input
            ref="referencePickerInput"
            v-model="referencePickerQuery"
            type="search"
            class="sv-reference-picker-search"
            placeholder="搜索项目素材添加到本段…"
            aria-label="搜索项目素材添加到本段"
            autocomplete="off"
            @keydown.escape.stop="referencePickerOpen = false"
          />
          <div v-if="filteredAddableReferenceAssets.length" class="sv-reference-picker-list" role="listbox" aria-label="可添加的项目素材">
            <button
              v-for="asset in filteredAddableReferenceAssets"
              :key="asset.id"
              type="button"
              class="sv-reference-picker-option"
              :data-reference-asset-kind="referenceOptionTokenKind(asset)"
              @click="addReference(asset.id)"
            >
              <span class="sv-thumb" aria-hidden="true"><ScriptVideoPreviewAssetImage :asset="asset" kind-icon-fallback /></span>
              <span class="sv-reference-picker-copy">
                <strong>{{ asset.name }}</strong>
                <small>{{ assetKindLabel(asset) }}<template v-if="asset.kind !== 'audio' && !asset.image"> · 缺少参考图</template><template v-else-if="asset.kind === 'audio' && !asset.voiceAudio?.url"> · 缺少音频</template></small>
              </span>
            </button>
          </div>
          <p v-else class="sv-empty">没有匹配的项目素材</p>
        </div>
        <div v-if="hasManualConflictPrompt" class="sv-reference-conflict-tip" role="status">
          <span>本段存在多造型或素材冲突，可在「本段检查」确认对应版本。</span>
          <button type="button" class="sv-button sv-quiet" @click="locateUnresolvedReference">去确认</button>
        </div>
        <Teleport :to="segmentChecksTarget || 'body'" :disabled="!segmentChecksTarget">
          <details v-if="hasSegmentChecks" :id="segmentChecksId" ref="segmentChecksPanel" class="sv-segment-checks"
            :data-has-issues="hasSegmentCheckIssues || undefined" @keydown="onPromptHistoryKeydown">
            <summary>本段检查<span v-if="segmentCheckIssueCount" class="sv-check-badge">{{ segmentCheckIssueCount }}</span></summary>
            <ul v-if="segmentCheckMessages.length" class="sv-check-messages">
              <li v-for="item in segmentCheckMessages" :key="item.key" :class="{ 'sv-check-blocking': item.blocking }">
                {{ item.message }}<template v-if="item.shotNumbers.length">（本段第 {{ item.shotNumbers.join('、') }} 镜）</template>
              </li>
            </ul>
            <div v-if="showLocateSegmentReference || finalPrompt?.error" class="sv-check-actions">
              <button v-if="showLocateSegmentReference" class="sv-button sv-quiet" type="button" @click="locateUnresolvedReference">定位待确认素材</button>
              <button v-if="finalPrompt?.error" class="sv-button sv-quiet" type="button" @click="emit('retry-final-prompt')">重新加载</button>
            </div>
            <details
              v-if="assetBindingRows.length"
              ref="assetBindingPanel"
              class="sv-asset-bindings"
              :aria-labelledby="assetBindingTitleId"
            >
              <summary><h3 :id="assetBindingTitleId">{{ hasBindingConflicts ? '确认本片段素材' : '补齐本片段素材' }}</h3></summary>
              <ul>
                <li v-for="row in assetBindingRows" :key="row.requirement.key">
                  <strong>{{ row.requirement.label }} <small>{{ kindLabel(row.requirement.kind) }}</small></strong>
                  <span v-if="row.source" class="sv-asset-binding-source">{{ row.source }}</span>
                  <p>{{ row.message }}</p>
                  <div v-if="row.conflict" class="sv-asset-binding-options" :aria-label="`${row.requirement.label}的候选素材`" role="group">
                    <button
                      v-for="asset in row.candidates"
                      :key="asset.id"
                      class="sv-button sv-quiet"
                      type="button"
                      :data-reference-asset-kind="referenceOptionTokenKind(asset)"
                      :disabled="isGenerating || !asset.image"
                      @pointerenter="showBindingCandidatePreview(asset, $event)"
                      @pointerleave="closeBindingCandidatePreview"
                      @focus="showBindingCandidatePreview(asset, $event)"
                      @blur="closeBindingCandidatePreview"
                      @click="confirmAssetBinding(row.requirement.key, asset.id)"
                    >{{ asset.name }}<small v-if="!asset.image">缺少图片</small></button>
                  </div>
                  <details v-if="row.otherOptions.length" class="sv-asset-binding-other" :open="row.conflict && !row.hasUsableCandidates">
                    <summary>{{ row.conflict ? '选择其他' : '手动选择' }}{{ kindLabel(row.requirement.kind) }}素材</summary>
                    <BaseSelect
                      :aria-label="`为 ${row.requirement.label} 选择其他素材`"
                      :options="row.otherOptions"
                      :disabled="isGenerating"
                      placeholder="搜索已上传的素材"
                      variant="inspector"
                      @update:model-value="confirmAssetBinding(row.requirement.key, String($event))"
                    >
                      <template #label="{ option }">
                        <span class="sv-binding-select-label" :data-reference-asset-kind="row.requirement.kind === 'character' ? 'role' : row.requirement.kind">{{ option.label }}</span>
                      </template>
                    </BaseSelect>
                  </details>
                  <p v-else-if="!row.hasUsableCandidates" class="sv-asset-binding-source">请在项目资产补充同类图片。</p>
                </li>
              </ul>
            </details>
            <details v-if="shotMaterialRows.length || cardMaterialIssues.length" ref="shotMaterialPanel" class="sv-shot-materials">
              <summary>按镜头查看</summary>
              <ol>
                <li v-for="row in shotMaterialRows" :key="row.id">
                  <strong>第 {{ row.number }} 镜<span v-if="row.sceneId"> · 场次 {{ row.sceneId }}</span></strong>
                  <span v-if="row.visual">配图 {{ row.visual }}</span>
                  <span v-if="row.speakers">发声 {{ row.speakers }}</span>
                  <span v-if="row.audio">音频 {{ row.audio }}</span>
                  <div v-for="item in row.issues" :key="item.key">
                    <span class="sv-shot-material-issue">{{ item.issue.message }}</span>
                    <label v-if="item.allowContinuity" class="sv-shot-material-scope">
                      <span>应用范围</span>
                      <BaseSelect
                        :model-value="shotMaterialScopes[item.key] ?? 'shot'"
                        :options="shotMaterialScopeOptions"
                        :searchable="false"
                        :disabled="isGenerating"
                        :aria-label="`第 ${row.number} 镜${item.issue.name}的选用范围`"
                        variant="inspector"
                        @update:model-value="shotMaterialScopes[item.key] = $event === 'until-change' ? 'until-change' : 'shot'"
                      />
                    </label>
                    <div v-if="item.candidates.length" class="sv-asset-binding-options" :aria-label="`第 ${row.number} 镜${item.issue.name}的候选素材`" role="group">
                      <button
                        v-for="asset in item.candidates"
                        :key="asset.id"
                        class="sv-button sv-quiet"
                        type="button"
                        :data-reference-asset-kind="referenceOptionTokenKind(asset)"
                        :disabled="isGenerating || !canUseShotMaterial(item.issue, asset)"
                        :aria-pressed="card.assetOverrides?.some(entry => entry.shotId === row.id && entry.assetId === asset.id && entry.usage === shotMaterialUsage(item.issue, asset)) || false"
                        @pointerenter="showBindingCandidatePreview(asset, $event)"
                        @pointerleave="closeBindingCandidatePreview"
                        @focus="showBindingCandidatePreview(asset, $event)"
                        @blur="closeBindingCandidatePreview"
                        @click="confirmShotMaterial(item.issue, asset.id, shotMaterialScopes[item.key])"
                      >{{ asset.name }}<small v-if="!canUseShotMaterial(item.issue, asset)">{{ asset.kind === 'audio' ? '缺少音频' : '缺少图片' }}</small></button>
                    </div>
                  </div>
                </li>
              </ol>
              <p v-for="message in cardMaterialIssues" :key="message" class="sv-shot-material-issue">{{ message }}</p>
            </details>
          </details>
        </Teleport>
        <div v-if="visibleReferenceAssets.length" :id="referenceAssetsId" class="sv-assets">
          <div
            v-for="asset in visibleReferenceAssets"
            :key="asset.id"
            class="sv-asset selected"
            :class="{ 'is-missing-media': asset.imageStatus !== 'generating' && !hasAssetMedia(asset) }"
          >
            <div
              class="sv-reference-main"
              @pointerenter="showReferenceAssetPreview(asset, $event)"
              @pointerleave="closeBindingCandidatePreview"
            >
              <button
                type="button"
                class="sv-reference-thumb"
                :aria-label="hasAssetMedia(asset) ? (isAudioOnlyReference(asset) ? `试听音频 ${asset.name}` : `查看参考图 ${asset.name}`) : `进入资产详情 ${asset.name}`"
                :title="hasAssetMedia(asset) ? (isAudioOnlyReference(asset) ? '仅引用声音，点击试听音频' : '点击查看大图') : '暂无素材预览，点击进入详情补充'"
                aria-haspopup="dialog"
                @focus="showReferenceAssetPreview(asset, $event)"
                @blur="closeBindingCandidatePreview"
                @click="hasAssetMedia(asset) ? openAssetPreview(asset) : openAssetDetail(asset, $event)"
              >
                <span class="sv-thumb" aria-hidden="true"><ScriptVideoPreviewAssetImage :asset="asset" :audio-only="isAudioOnlyReference(asset)" kind-icon-fallback /></span>
                <span v-if="hasAssetMedia(asset)" class="sv-thumb-preview-badge" aria-hidden="true">
                  <Headphones v-if="isAudioOnlyReference(asset)" :size="12" />
                  <ZoomIn v-else :size="12" />
                </span>
              </button>
              <button
                type="button"
                class="sv-reference-view"
                :aria-label="`进入资产详情 ${asset.name}`"
                :title="`${asset.name}（点击进入资产详情）`"
                aria-haspopup="dialog"
                @focus="showReferenceAssetPreview(asset, $event)"
                @blur="closeBindingCandidatePreview"
                @click="openAssetDetail(asset, $event)"
              >
                <span class="sv-asset-copy">
                  <strong>{{ asset.name }}</strong>
                  <small :class="{
                    'is-generating': !isAudioOnlyReference(asset) && asset.imageStatus === 'generating',
                    'is-missing-media': (isAudioOnlyReference(asset) || asset.imageStatus !== 'generating') && !hasAssetMedia(asset),
                  }">
                    <LoaderCircle v-if="!isAudioOnlyReference(asset) && asset.imageStatus === 'generating'" :size="10" class="animate-spin" aria-hidden="true" />
                    {{ referenceAssetKindLabel(asset) }} · {{ materialStatus(asset) }}
                  </small>
                </span>
              </button>
            </div>
            <button
              v-if="canRemoveReference(asset.id)"
              type="button"
              class="sv-reference-remove"
              :aria-label="`移除参考素材 ${asset.name}`"
              :title="`移除参考素材 ${asset.name}`"
              @click="removeReference(asset.id)"
            >
              <X :size="10" aria-hidden="true" />
            </button>
          </div>
        </div>
        <p v-else-if="!card.referenceVideos?.length" class="sv-empty">本片段尚无可用参考素材</p>
        <button v-if="selectedAssets.length > collapsedReferenceAssets" type="button" class="sv-button sv-quiet sv-reference-more"
          :aria-expanded="referenceAssetsExpanded" :aria-controls="referenceAssetsId" @click="referenceAssetsExpanded = !referenceAssetsExpanded">
          {{ referenceAssetsExpanded ? '收起素材' : `展开全部 ${selectedAssets.length} 项素材` }}
        </button>
        <div class="sv-reference-uploads">
          <input ref="promptImageInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="pickPromptMedia($event, 'image')" />
          <input ref="promptAudioInput" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav,audio/x-wav" hidden @change="pickPromptMedia($event, 'audio')" />
          <button class="sv-button sv-quiet" type="button" :disabled="uploadingVideos || !!uploadingPromptMedia || !canUploadPromptMedia" @click="promptImageInput?.click()">
            <Upload :size="13" aria-hidden="true" />{{ uploadingPromptMedia === 'image' ? '上传中…' : '上传图片' }}
          </button>
          <button class="sv-button sv-quiet" type="button" :disabled="uploadingVideos || !!uploadingPromptMedia || !canUploadPromptMedia" @click="promptAudioInput?.click()">
            <Headphones :size="13" aria-hidden="true" />{{ uploadingPromptMedia === 'audio' ? '上传中…' : '上传音频' }}
          </button>
        </div>
        <ScriptVideoReferenceVideos
          :model="videoModel" :provider="videoProvider" :references="card.referenceVideos" :delivery="directFinalDelivery?.videos"
          :disabled="isGenerating || !!uploadingPromptMedia || !canUploadPromptMedia"
          @update="emit('update', { ...card, referenceVideos: $event })" @uploading="uploadingVideos = $event"
          @preview="(name, url) => openMediaPreview('video', name, url)"
        />
        <div v-if="!card.referenceVideos?.length && directFinalDelivery?.videos?.length" class="sv-assets sv-system-references" aria-label="自动附带的参考视频">
          <div
            v-for="video in directFinalDelivery.videos.filter(item => item.key === SCRIPT_VIDEO_BLACK_REFERENCE_KEY)"
            :key="video.key || video.tag || video.index"
            class="sv-asset selected sv-asset-system"
            :title="`${video.tag || `@视频${video.index}`} ${video.name}`"
          >
            <button
              type="button"
              class="sv-reference-view"
              :aria-label="`查看${video.name}`"
              :disabled="!video.url"
              @click="video.url && openMediaPreview('video', `${video.tag || `@视频${video.index}`} ${video.name}`, video.url)"
            >
              <span class="sv-thumb sv-thumb-black-video" aria-hidden="true"><Film :size="15" /></span>
              <span class="sv-asset-copy">
                <strong>{{ video.name }}</strong>
                <small>{{ video.tag || `@视频${video.index}` }} · &gt;10s 自动附加，不参与制作</small>
              </span>
            </button>
            <button
              type="button"
              class="sv-reference-remove"
              :disabled="isGenerating"
              :aria-label="`本段移除 ${video.name}`"
              title="本段移除黑屏占位视频"
              @click.stop="removeBlackVideoReference"
            >
              <X :size="12" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div v-else-if="!card.referenceVideos?.length && card.excludeBlackVideoReference" class="sv-system-reference-excluded">
          <span>本段已移除黑屏占位视频</span>
          <button type="button" class="sv-system-reference-restore" :disabled="isGenerating" @click="restoreBlackVideoReference">恢复</button>
        </div>
        <ScriptVideoReferenceFrames
          v-if="frameEditor" :key="card.id" compact :frames="frameEditor.frames.value" :loading="frameEditor.loading.value" :changing="frameEditor.changing.value"
          :error="frameEditor.error.value" :load-sources="frameEditor.loadSources" :choose="frameEditor.choose"
          :choose-custom-image="frameEditor.chooseCustomImage"
          :set-instruction="frameEditor.setInstruction" @retry="frameEditor.refresh"
          @preview="(name, url) => openMediaPreview('image', name, url)"
        />
        <ScriptVideoPromptStyle
          v-if="promptProjection.style"
          :key="promptProjection.style.name"
          :preset="promptProjection.style"
        />
      </section>
    </Teleport>

    <footer v-if="tab !== 'revise'" class="sv-footer">
      <div v-if="jimengDraftWaiting && isGenerating" class="sv-video-draft-banner" role="status">
        <div class="sv-video-draft-copy">
          <strong>草稿已推送至即梦画布，等待网页端生成</strong>
          <span>在即梦网页端点击生成后，本页会自动同步成片并回填（约每 10 秒检查一次）。</span>
        </div>
        <a
          v-if="jimengDraftWaiting.canvasUrl"
          :href="jimengDraftWaiting.canvasUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="sv-button sv-quiet sv-draft-open-link"
        >
          打开即梦画布 ↗
        </a>
      </div>
      <div v-if="videoFailure && !isGenerating" class="sv-video-failure" role="status">
        <strong>{{ videoFailure.canRecover ? '原任务待查询' : '视频生成失败' }}</strong>
        <span>{{ videoFailure.message }}</span>
        <span v-if="videoFailure.canRecover">可点击「查询原任务」继续获取结果；若确认原任务已异常，可点击「重新生成」。</span>
      </div>
      <p v-if="actionWarnings.length" :id="actionWarningId" class="sr-only" role="status">{{ actionWarnings.join(' ') }}</p>
      <div class="sv-footer-actions">
        <div class="sv-footer-secondary">
          <button v-if="actionWarnings.length" class="sv-button sv-quiet" type="button" :aria-controls="segmentChecksId" @click="openSegmentChecks">查看本段问题</button>
          <button
            type="button"
            class="sv-button sv-quiet"
            :disabled="card.promptNeedsSync"
            @click="$emit('export')"
          >
            导出
          </button>
          <a v-if="tab === 'preview' && previewVideoUrl" :href="previewVideoUrl" :download="videoFilename" class="sv-button sv-quiet">
            下载视频
          </a>
        </div>
        <div class="sv-footer-secondary">
          <button
            v-if="finalPrompt && hasPromptBody"
            type="button"
            class="sv-button sv-quiet"
            :disabled="card.promptNeedsSync"
            aria-haspopup="dialog"
            @click="openFinalPromptDialog"
          >
            最终提示词
          </button>
          <button
            type="button"
            class="sv-button sv-quiet"
            :disabled="!canUploadPromptMedia || isGenerating || uploadingCardVideo"
            :title="previewVideoUrl ? '上传本地视频并替换当前成片（原版本保留在版本历史中）' : '上传本地视频作为本段成片'"
            @click="$emit('upload-card-video')"
          >
            <LoaderCircle v-if="uploadingCardVideo" :size="13" class="animate-spin" aria-hidden="true" />
            <Upload v-else :size="13" aria-hidden="true" />
            <span>{{ uploadingCardVideo ? '正在上传…' : previewVideoUrl ? '替换视频' : '上传视频' }}</span>
          </button>
          <button
            type="button"
            class="sv-button sv-quiet"
            :disabled="!previewVideoUrl"
            aria-haspopup="dialog"
            @click="openMediaPreview('video', card.title, previewVideoUrl)"
          >
            查看视频
          </button>
          <button
            v-if="canCancelVideo"
            type="button"
            class="sv-button sv-quiet"
            :disabled="cancelingVideo"
            @click="$emit('cancel-video')"
          >{{ cancelingVideo ? '正在取消…' : queued ? '取消排队' : jimengDraftWaiting ? '取消等待' : '取消生成' }}</button>
          <template v-else>
            <button
              v-if="videoFailure?.canRecover"
              type="button"
              class="sv-button sv-quiet"
              :disabled="isGenerating || uploadingVideos || !!frameEditor?.changing.value || !!actionWarnings.length"
              :aria-describedby="actionWarnings.length ? actionWarningId : undefined"
              @click="$emit('regenerate')"
            >
              重新生成
            </button>
            <button
              type="button"
              class="sv-button sv-primary"
              :disabled="isGenerating || uploadingVideos || !!frameEditor?.changing.value || !!actionWarnings.length"
              :aria-describedby="actionWarnings.length ? actionWarningId : undefined"
              @click="$emit('generate')"
            >
              {{ queued ? '排队中…' : isGenerating ? (jimengDraftWaiting ? '等待网页生成…' : jimengDraftOnly ? '正在推送草稿…' : '正在生成视频…') : videoFailure?.canRecover ? '查询原任务' : jimengDraftOnly ? '推送草稿' : '生成视频' }}
              <span>↗</span>
            </button>
          </template>
        </div>
      </div>
    </footer>

    <Teleport to="body">
      <figure
        v-if="bindingCandidatePreview"
        class="sv-binding-candidate-preview"
        :style="bindingCandidatePreview.position"
        aria-hidden="true"
      >
        <img
          v-if="!bindingCandidateImageFailed"
          :key="bindingCandidatePreview.asset.image"
          :src="bindingCandidatePreview.asset.image"
          alt=""
          decoding="async"
          @error="bindingCandidateImageFailed = true"
        />
        <span v-else>图片暂不可用</span>
        <figcaption>{{ bindingCandidatePreview.asset.name }}</figcaption>
      </figure>
    </Teleport>
    <dialog
      ref="mediaDialog"
      class="sv-reference-dialog"
      :aria-labelledby="mediaTitleId"
      @close="clearMediaPreview"
    >
      <div v-if="previewedMedia" class="sv-reference-dialog-content">
        <header>
          <h3 :id="mediaTitleId">{{ previewedMedia.name }}</h3>
          <div class="sv-reference-dialog-actions">
            <button
              v-if="previewedMedia.assetId"
              type="button"
              class="sv-button sv-quiet"
              @click="openPreviewedAssetDetail($event)"
            >
              查看详情
            </button>
            <button
              type="button"
              class="sv-button sv-quiet"
              :aria-label="`关闭${mediaLabel[previewedMedia.kind]}`"
              autofocus
              @click="mediaDialog?.close()"
            >
              <X :size="16" aria-hidden="true" />
            </button>
          </div>
        </header>
        <p v-if="mediaPreviewFailed" class="sv-empty" role="status">
          {{ mediaLabel[previewedMedia.kind] }}加载失败
        </p>
        <video
          v-else-if="previewedMedia.kind === 'video'"
          ref="modalVideo"
          :src="previewedMedia.url"
          controls
          playsinline
          preload="metadata"
          @error="mediaPreviewFailed = true"
        />
        <audio
          v-else-if="previewedMedia.kind === 'audio'"
          ref="modalAudio"
          :src="previewedMedia.url"
          controls
          preload="metadata"
          @error="mediaPreviewFailed = true"
        />
        <img
          v-else
          :src="previewedMedia.url"
          :alt="previewedMedia.name"
          @error="mediaPreviewFailed = true"
        />
      </div>
    </dialog>
    <dialog
      ref="finalPromptDialog"
      class="sv-final-prompt-dialog"
      :aria-labelledby="finalPromptTitleId"
      @close="handleFinalPromptDialogClose"
    >
      <div class="sv-final-prompt-dialog-content">
        <header>
          <div class="sv-final-prompt-dialog-heading">
            <h3 :id="finalPromptTitleId">最终提示词</h3>
            <span class="sv-final-prompt-mode-tag">{{ promptMode === 'inline' ? '逐处引用' : '素材说明置前' }}</span>
          </div>
          <div class="sv-final-prompt-dialog-actions">
            <button
              type="button"
              class="sv-button sv-quiet"
              :disabled="finalPromptDialogLoading || !finalPromptModalDelivery?.prompt"
              @click="copyFinalPromptFromDialog"
            >
              {{ finalPromptDialogCopyStatus || '复制最终提示词' }}
            </button>
            <button
              type="button"
              class="sv-button sv-quiet"
              aria-label="关闭最终提示词"
              autofocus
              @click="finalPromptDialog?.close()"
            >
              <X :size="16" aria-hidden="true" />
            </button>
          </div>
        </header>
        <div class="sv-final-prompt-dialog-body">
          <div v-if="finalPromptDialogLoading" class="sv-prompt-loading" role="status">
            <LoaderCircle :size="18" class="animate-spin" aria-hidden="true" />
            <span>正在生成最终提示词…</span>
          </div>
          <div v-else-if="finalPromptDialogError" class="sv-final-prompt-dialog-error" role="alert">
            <p>{{ finalPromptDialogError }}</p>
            <button type="button" class="sv-button sv-quiet" @click="refreshFinalPromptDialog">重试</button>
          </div>
          <template v-else-if="finalPromptModalDelivery">
            <p class="sv-final-prompt-dialog-hint">{{ finalPromptModalHint }}</p>
            <pre class="sv-final-prompt-dialog-text"><template v-for="(part, idx) in finalPromptModalParts" :key="idx"><span
              v-if="part.kind"
              class="sv-final-prompt-token"
              :class="{ 'sv-final-prompt-token--interactive': !!part.media?.url }"
              :data-reference-asset-kind="part.kind"
              :tabindex="part.media?.url ? 0 : undefined"
              @mouseenter="part.media?.url && showFinalPromptTokenPreview(part.media, $event)"
              @mouseleave="scheduleCloseFinalPromptTokenPreview"
              @focus="part.media?.url && showFinalPromptTokenPreview(part.media, $event)"
              @blur="scheduleCloseFinalPromptTokenPreview"
              @click="part.media?.url && part.media.mediaKind !== 'audio' && openMediaPreview(part.media.mediaKind, part.media.label, part.media.url)"
            >{{ part.text }}</span><template v-else>{{ part.text }}</template></template></pre>
            <div v-if="finalPromptModalDelivery.warnings?.length || finalPromptModalDelivery.pending" class="sv-final-prompt-dialog-notes">
              <p v-if="finalPromptModalDelivery.pending">{{ finalPromptModalDelivery.pending }}</p>
              <p v-for="warning in finalPromptModalDelivery.warnings ?? []" :key="warning">{{ warning }}</p>
            </div>
          </template>
          <p v-else class="sv-final-prompt-dialog-hint">暂无最终提示词。</p>
        </div>
      </div>
      <div
        v-if="finalPromptTokenPreview"
        class="sv-final-prompt-hover-preview"
        :class="{ 'sv-final-prompt-hover-preview--audio': finalPromptTokenPreview.media.mediaKind === 'audio' }"
        :style="finalPromptTokenPreview.position"
        :role="finalPromptTokenPreview.media.mediaKind === 'audio' ? 'group' : 'tooltip'"
        @mouseenter="keepFinalPromptTokenPreviewOpen"
        @mouseleave="scheduleCloseFinalPromptTokenPreview"
      >
        <video
          v-if="finalPromptTokenPreview.media.mediaKind === 'video'"
          :src="finalPromptTokenPreview.media.url"
          muted
          loop
          playsinline
          autoplay
          preload="metadata"
          class="sv-final-prompt-hover-video"
        />
        <img
          v-else-if="finalPromptTokenPreview.media.mediaKind === 'image'"
          :src="finalPromptTokenPreview.media.url"
          :alt="finalPromptTokenPreview.media.label"
          loading="lazy"
          decoding="async"
          class="sv-final-prompt-hover-image"
        />
        <span class="sv-final-prompt-hover-label">{{ finalPromptTokenPreview.media.label }}</span>
        <audio
          v-if="finalPromptTokenPreview.media.mediaKind === 'audio'"
          :key="finalPromptTokenPreview.media.url"
          :src="finalPromptTokenPreview.media.url"
          :aria-label="`试听 ${finalPromptTokenPreview.media.label}`"
          controls
          preload="metadata"
        />
      </div>
    </dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, shallowRef, useId, watch, type CSSProperties } from 'vue'
import { Film, Headphones, LoaderCircle, Search, Upload, X, ZoomIn } from 'lucide-vue-next'
import MentionTextarea from './MentionTextarea.vue'
import ScriptVideoFindReplaceBar from './ScriptVideoFindReplaceBar.vue'
import type { ScriptVideoFindReplaceController } from '~/composables/useScriptVideoFindReplace'
import { mergeScriptVideoCheckMessages } from '~/utils/scriptVideoCheckMessages'
import type { useScriptVideoReferenceFrames } from '~/composables/useScriptVideoReferenceFrames'
import { getPreviewMaterialUse, inspectPreviewCardAssets, inspectPreviewPromptEdit, previewAssetsInEpisode, validatePreviewCards } from '~/utils/scriptVideoPreviewValidation'
import { editScriptVideoPromptVoiceView, scriptVideoPromptVoiceView } from '~/utils/scriptVideoPromptVoiceView'
import { getScriptVideoPromptVoices, recoverableManualAssetMentions, repeatedScriptVideoImageMentions, sortScriptVideoReferenceAssets, type ScriptVideoPromptMode } from '../../../backend/src/services/script-video-delivery'
import { SCRIPT_VIDEO_BLACK_REFERENCE_KEY } from '../../../backend/src/services/script-video-black-reference'
import { videoReferenceOptions, videoReferenceUrl } from '~/utils/scriptVideoReferenceVideos'
import { resolveScriptVideoFinalPromptEdit, scriptVideoFinalPromptAssetIds, splitScriptVideoDeliveryPrefix, stripUnboundScriptVideoVoiceGuideRows, syncScriptVideoFinalPromptEditDisplay, type ScriptVideoFinalPromptBinding } from '../../../backend/src/services/script-video-final-prompt-edit'
import { resolveScriptVideoAssetBinding, scriptVideoAssetBindingIssues, scriptVideoSceneReferenceProblems } from '../../../backend/src/services/script-video-asset-bindings'
import { isScriptVideoPromptUpload, scriptVideoAudioReferences, type ScriptVideoReferenceProblem } from '../../../backend/src/services/script-video-mentions'
import { splitScriptVideoPromptStyle } from '../../../backend/src/services/script-video-style'
import { officialScriptVideoUrl } from '../../../backend/src/services/script-video-versions'
import { finalPromptImageKind, type FinalPromptDelivery, type FinalPromptReference, type ScriptVideoRevisionCandidate } from '~/utils/scriptVideoClient'
import type { ScriptVideoEditorTab as Tab } from '~/utils/scriptVideoViewPosition'
import {
  scriptVideoClipFilename,
  getPreviewCardBoundAssetIds,
  rebindCardAssets,
  replacePreviewPrompt,
  type PreviewProduction,
  type PreviewCard,
  type ScriptVideoVersion,
  scriptVideoCardPlayback,
  type PreviewAsset,
} from '~/utils/scriptVideoPreview'

const props = withDefaults(
  defineProps<{
    card: PreviewCard
    frameEditor?: ReturnType<typeof useScriptVideoReferenceFrames>
    referencePanelTarget?: HTMLElement | null
    segmentChecksTarget?: HTMLElement | null
    assets: PreviewAsset[]
    episodeAssetIds?: readonly string[]
    production?: PreviewProduction
    stylePreset?: PreviewProduction['stylePreset']
    videoProvider?: string
    videoModel?: string
    promptMode?: ScriptVideoPromptMode
    finalPrompt?: { delivery?: FinalPromptDelivery; error?: string }
    editingPrompt?: boolean
    resolveFinalPrompt?: () => Promise<FinalPromptDelivery | undefined>
    episodeNumber?: number
    episodeId?: string
    findReplace?: ScriptVideoFindReplaceController
    segmentNumber?: number
    segmentCount?: number
    segmentStart?: number
    canUploadPromptMedia?: boolean
    uploadingPromptMedia?: 'image' | 'audio'
    uploadingCardVideo?: boolean
    running?: boolean
    queued?: boolean
    canCancelVideo?: boolean
    cancelingVideo?: boolean
    jimengDraftOnly?: boolean
    jimengDraftWaiting?: { canvasUrl?: string; nodeId?: string }
    recoveringVideoDelivery?: boolean
    videoFailure?: { message: string; canRecover: boolean }
    videoVoiceWarning?: string
    completedTaskVideoUrl?: string
    videoVersions?: readonly ScriptVideoVersion[]
    promotingVideoVersion?: string
    tab?: Tab
    revisionState?: 'running' | 'canceling'
    revisionBlocked?: boolean
    restoredRevision?: ScriptVideoRevisionCandidate
    requestRevision: (
      card: PreviewCard,
      instruction: string,
    ) => Promise<ScriptVideoRevisionCandidate>
  }>(),
  { running: false, queued: false, videoVersions: () => [] },
)
const emit = defineEmits<{
  update: [card: PreviewCard]
  'update:tab': [tab: Tab]
  'update:editingPrompt': [editing: boolean]
  'retry-final-prompt': []
  generate: []
  regenerate: []
  'cancel-video': []
  'cancel-revision': []
  'consume-restored-revision': []
  export: []
  'promote-video-version': [url: string]
  'upload-card-video': []
  'upload-prompt-media': [file: File, kind: 'image' | 'audio']
  'open-asset-detail': [assetId: string, event?: MouseEvent]
}>()
function timecode(seconds: number) {
  const rest = Number((seconds % 60).toFixed(2))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}
const videoPlayback = computed(() => scriptVideoCardPlayback(props.card, props.completedTaskVideoUrl))
const currentVideoReady = computed(() => videoPlayback.value?.kind === 'current')
const previewVideoUrl = computed(() => videoPlayback.value?.url)
const officialVideoUrl = computed(() => officialScriptVideoUrl(props.card))
const videoFilename = computed(() => scriptVideoClipFilename(props.episodeNumber, props.segmentNumber))
const tabs = computed<{ id: Tab; label: string }[]>(() => [
  { id: 'prompt', label: '视频提示词' },
  { id: 'shots', label: '正式分镜' },
  { id: 'revise', label: 'AI 调整' },
  { id: 'continuity', label: '连续性' },
  ...(previewVideoUrl.value
    ? [{ id: 'preview' as const, label: currentVideoReady.value ? '成片预览' : '上一版成片' }]
    : []),
  ...(props.videoVersions?.length ? [{ id: 'versions' as const, label: '成片版本' }] : []),
])
const localTab = ref<Tab>('prompt')
const tab = computed<Tab>({
  get: () => {
    const selected = props.tab ?? localTab.value
    return tabs.value.some(item => item.id === selected) ? selected : 'prompt'
  },
  set: value => {
    if (props.tab === undefined) localTab.value = value
    emit('update:tab', value)
  },
})
const finalPromptDelivery = computed(() => props.finalPrompt?.delivery)
const blankFinalPrompt = computed(() => props.card.finalPromptEdit && !props.card.finalPromptEdit.text.trim())
const verifiedFinalPrompt = computed(() => {
  const delivery = finalPromptDelivery.value
  if (delivery?.source === 'preview' && (delivery.prompt || blankFinalPrompt.value) && !props.card.promptNeedsSync) return delivery
})
const finalPromptNotices = computed(() => {
  const delivery = finalPromptDelivery.value
  const notices = [props.finalPrompt?.error, delivery?.pending, ...(delivery?.warnings ?? [])]
  if (delivery?.missingVoices.length) notices.push(`缺少角色参考音频：${delivery.missingVoices.join('、')}。`)
  if (delivery?.source === 'draft') notices.push('本机草稿尚未同步。同步后可复制最终提示词。')
  return [...new Set(notices.filter((notice): notice is string => !!notice))]
})
const promptCopyStatus = ref('')
const finalPromptDialog = ref<HTMLDialogElement>()
const finalPromptTitleId = useId()
const finalPromptDialogOpen = ref(false)
const finalPromptDialogLoading = ref(false)
const finalPromptDialogError = ref('')
const finalPromptDialogCopyStatus = ref('')
const finalPromptDialogDelivery = shallowRef<FinalPromptDelivery>()
const finalPromptModalDelivery = computed(() => finalPromptDialogDelivery.value ?? verifiedFinalPrompt.value ?? finalPromptDelivery.value)
const finalPromptModalHint = computed(() => {
  return props.promptMode === 'inline'
    ? '以下为实际发送给视频模型的完整提示词（逐处素材引用，已将 @ 替换为素材编号）：'
    : '以下为实际发送给视频模型的完整提示词（素材说明置前，顶部列出素材编号，正文使用素材名称）：'
})
function finalPromptQuoteSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (const match of text.matchAll(/“[^”\r\n]*”|「[^」\r\n]*」|『[^』\r\n]*』|"[^"\r\n]*"/gu)) {
    spans.push([match.index!, match.index! + match[0].length])
  }
  return spans
}
function isOffsetInsideSpans(offset: number, spans: readonly [number, number][]) {
  for (const [start, end] of spans) {
    if (offset < start) return false
    if (offset < end) return true
  }
  return false
}
type FinalPromptModalMedia = {
  mediaKind: 'image' | 'audio' | 'video'
  url: string
  label: string
  assetKind: string
}
const finalPromptTokenPreview = ref<{ media: FinalPromptModalMedia; position: { left: string; top: string; width: string } } | null>(null)
let finalPromptPreviewTimer: ReturnType<typeof setTimeout> | undefined
function clearFinalPromptTokenPreviewTimer() {
  if (finalPromptPreviewTimer !== undefined) {
    clearTimeout(finalPromptPreviewTimer)
    finalPromptPreviewTimer = undefined
  }
}
function closeFinalPromptTokenPreview() {
  clearFinalPromptTokenPreviewTimer()
  finalPromptTokenPreview.value = null
}
function keepFinalPromptTokenPreviewOpen() {
  clearFinalPromptTokenPreviewTimer()
}
function scheduleCloseFinalPromptTokenPreview() {
  clearFinalPromptTokenPreviewTimer()
  finalPromptPreviewTimer = setTimeout(() => {
    finalPromptPreviewTimer = undefined
    finalPromptTokenPreview.value = null
  }, 180)
}
function showFinalPromptTokenPreview(media: FinalPromptModalMedia, event: Event) {
  if (!media.url) return
  clearFinalPromptTokenPreviewTimer()
  const target = event.currentTarget as HTMLElement | null
  const rect = target?.getBoundingClientRect?.() ?? { left: 16, top: 16, bottom: 36 }
  const margin = 10
  const width = Math.min(media.mediaKind === 'audio' ? 280 : 228, (typeof window !== 'undefined' ? window.innerWidth : 800) - margin * 2)
  const height = media.mediaKind === 'audio' ? 86 : 196
  const vw = typeof window !== 'undefined' ? window.innerWidth : 800
  const vh = typeof window !== 'undefined' ? window.innerHeight : 600
  const left = Math.min(Math.max(rect.left, margin), Math.max(margin, vw - width - margin))
  const top = rect.bottom + height + margin <= vh ? rect.bottom + 6 : Math.max(margin, rect.top - height - 6)
  finalPromptTokenPreview.value = {
    media,
    position: { left: `${left}px`, top: `${top}px`, width: `${width}px` },
  }
}
function handleFinalPromptDialogClose() {
  finalPromptDialogOpen.value = false
  closeFinalPromptTokenPreview()
}
function removeBlackVideoReference() {
  if (isGenerating.value || props.card.excludeBlackVideoReference) return
  emit('update', { ...props.card, excludeBlackVideoReference: true as const })
}
function restoreBlackVideoReference() {
  if (isGenerating.value || !props.card.excludeBlackVideoReference) return
  const { excludeBlackVideoReference: _ignored, ...rest } = props.card
  emit('update', rest)
}
const finalPromptModalParts = computed<Array<{ text: string; kind?: string; media?: FinalPromptModalMedia }>>(() => {
  const delivery = finalPromptModalDelivery.value
  const text = delivery?.prompt ?? ''
  if (!text) return []
  const byToken = new Map<string, FinalPromptModalMedia>()
  for (const image of delivery?.images ?? []) {
    if (!image.tag) continue
    const assetKind = finalPromptImageKind(image, props.assets) ?? 'prop'
    byToken.set(image.tag, {
      mediaKind: 'image',
      url: image.url,
      label: `${image.tag} · ${image.name}`,
      assetKind,
    })
  }
  for (const video of delivery?.videos ?? []) {
    if (!video.tag) continue
    byToken.set(video.tag, {
      mediaKind: 'video',
      url: videoReferenceUrl(video, props.card.referenceVideos),
      label: `${video.tag} · ${video.name}`,
      assetKind: 'video',
    })
  }
  for (const audio of delivery?.audios ?? []) {
    if (!audio.tag) continue
    byToken.set(audio.tag, {
      mediaKind: 'audio',
      url: audio.url,
      label: `${audio.tag} · ${audio.name}`,
      assetKind: 'audio',
    })
  }
  const aliasMediaByToken = new Map<string, { assetId: string; media: FinalPromptModalMedia }>()
  const ambiguousModalAliases = new Set<string>()
  for (const asset of props.assets) {
    if (!asset.name) continue
    const kind = asset.kind !== 'audio' && isScriptVideoPromptUpload(asset) ? 'reference' : (asset.kind || 'prop')
    const media: FinalPromptModalMedia = kind === 'audio'
      ? { mediaKind: 'audio', url: asset.voiceAudio?.url ?? '', label: `@${asset.name}`, assetKind: 'audio' }
      : { mediaKind: 'image', url: asset.image, label: `@${asset.name}`, assetKind: kind }
    if (!byToken.has('@' + asset.name)) byToken.set('@' + asset.name, media)
    if ((asset.kind === 'character' || asset.kind === 'creature') && asset.voiceAudio?.url && !byToken.has(`@音色[${asset.name}]`)) {
      byToken.set(`@音色[${asset.name}]`, {
        mediaKind: 'audio',
        url: asset.voiceAudio.url,
        label: `${asset.name} 音色`,
        assetKind: 'audio',
      })
    }
  }
  for (const asset of props.assets) {
    if (!asset.name || !asset.aliases?.length) continue
    const kind = asset.kind !== 'audio' && isScriptVideoPromptUpload(asset) ? 'reference' : (asset.kind || 'prop')
    const media: FinalPromptModalMedia = kind === 'audio'
      ? { mediaKind: 'audio', url: asset.voiceAudio?.url ?? '', label: `@${asset.name}`, assetKind: 'audio' }
      : { mediaKind: 'image', url: asset.image, label: `@${asset.name}`, assetKind: kind }
    for (const rawAlias of asset.aliases) {
      const trimmed = rawAlias?.trim()
      if (!trimmed) continue
      const variants = trimmed.normalize('NFKC') !== trimmed ? [trimmed, trimmed.normalize('NFKC')] : [trimmed]
      for (const variant of variants) {
        const token = '@' + variant
        if (byToken.has(token)) continue
        const prev = aliasMediaByToken.get(token)
        if (prev && prev.assetId !== asset.id) ambiguousModalAliases.add(token)
        else aliasMediaByToken.set(token, { assetId: asset.id, media })
      }
    }
  }
  for (const [token, entry] of aliasMediaByToken) {
    if (!ambiguousModalAliases.has(token) && !byToken.has(token)) byToken.set(token, entry.media)
  }
  if (!byToken.size) return [{ text }]
  const patterns = [...byToken.keys()].sort((a, b) => b.length - a.length).map(token => {
    const prefix = token.startsWith('@') ? '(?<![A-Za-z0-9_.-])' : '(?<!@)'
    const suffix = /\d$/u.test(token) ? '(?!\\d)'
      : /[A-Za-z0-9_-]$/u.test(token) ? '(?![A-Za-z0-9_-])' : ''
    return prefix + token.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') + suffix
  })
  const matcher = new RegExp(patterns.join('|'), 'gu')
  const quoted = finalPromptQuoteSpans(text)
  const parts: Array<{ text: string; kind?: string; media?: FinalPromptModalMedia }> = []
  let last = 0
  for (const match of text.matchAll(matcher)) {
    const start = match.index!
    const token = match[0]
    if (isOffsetInsideSpans(start, quoted)) continue
    const media = byToken.get(token)
    if (!media) continue
    if (start > last) parts.push({ text: text.slice(last, start) })
    parts.push({ text: token, kind: media.assetKind, media })
    last = start + token.length
  }
  if (last < text.length) parts.push({ text: text.slice(last) })
  return parts
})
watch(() => props.card.id, () => {
  promptCopyStatus.value = ''
  finalPromptDialogDelivery.value = undefined
  finalPromptDialogError.value = ''
  finalPromptDialogCopyStatus.value = ''
  closeFinalPromptTokenPreview()
  if (finalPromptDialog.value?.open) finalPromptDialog.value.close()
})
watch(() => props.promptMode, () => {
  finalPromptDialogDelivery.value = undefined
  if (finalPromptDialogOpen.value) void refreshFinalPromptDialog()
})

async function refreshFinalPromptDialog() {
  const cardId = props.card.id
  finalPromptDialogError.value = ''
  finalPromptDialogCopyStatus.value = ''
  if (!props.resolveFinalPrompt) {
    const localDraft = finalDraft.value?.cardId === cardId ? { ...finalDraft.value.delivery, prompt: finalDraft.value.text } : undefined
    finalPromptDialogDelivery.value = localDraft ?? verifiedFinalPrompt.value ?? finalPromptDelivery.value
    if (!finalPromptDialogDelivery.value) finalPromptDialogError.value = props.finalPrompt?.error || '最终提示词尚未就绪'
    return
  }
  finalPromptDialogLoading.value = true
  try {
    const delivery = await props.resolveFinalPrompt()
    if (props.card.id !== cardId) return
    if (delivery?.prompt) finalPromptDialogDelivery.value = delivery
    else finalPromptDialogError.value = props.finalPrompt?.error || '最终提示词尚未就绪'
  } catch (error) {
    if (props.card.id === cardId) finalPromptDialogError.value = error instanceof Error ? error.message : '读取最终提示词失败'
  } finally {
    if (props.card.id === cardId) finalPromptDialogLoading.value = false
  }
}

async function openFinalPromptDialog() {
  finalPromptDialogOpen.value = true
  finalPromptDialogCopyStatus.value = ''
  await nextTick()
  const viewer = finalPromptDialog.value
  if (viewer?.isConnected && !viewer.open) viewer.showModal()
  void refreshFinalPromptDialog()
}

async function copyFinalPromptFromDialog() {
  const text = finalPromptModalDelivery.value?.prompt
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    finalPromptDialogCopyStatus.value = '已复制'
  } catch {
    finalPromptDialogCopyStatus.value = '复制失败'
  }
}

async function copyFinalPrompt() {
  const cardId = props.card.id
  promptCopyStatus.value = '正在准备提示词…'
  let status: string
  try {
    const delivery = props.resolveFinalPrompt ? await props.resolveFinalPrompt() : verifiedFinalPrompt.value
    if (props.card.id !== cardId) return
    if (delivery?.prompt && delivery.source !== 'draft') {
      await navigator.clipboard.writeText(delivery.prompt)
      status = '已复制到剪贴板'
    } else status = '最终提示词尚未同步'
  } catch {
    status = '暂未复制，请重试'
  }
  if (props.card.id === cardId) promptCopyStatus.value = status
}
const editingShots = ref(false)
const shotColumns = [
  { key: 'camera', label: '景别／机位／运动' },
  { key: 'action', label: '画面与动作' },
  { key: 'dialogue', label: '对白／音效' },
] as const
const productionFacts = computed(() => {
  const spec = props.production
  if (!spec) return []
  return [
    {label: '核心节奏', text: spec.coreRhythm}, {label: '画面规格', text: spec.visualSpecs},
    {label: '镜头节奏', text: spec.shotRhythm}, {label: '台词规则', text: spec.dialogueRules},
    {label: '界面规则', text: spec.interfaceRules}, {label: '服装规则', text: spec.costumeRules},
    {label: '场景与摄像', text: spec.sceneAndCamera}, {label: '音效与剪辑', text: spec.soundAndEditing},
    {label: '连续性核对', text: spec.continuityReview},
  ].filter(item => item.text?.trim())
})
const missingMetadata = computed(() => [
  ['承上', props.card.opening], ['场景', props.card.scene], ['人物', props.card.characters],
  ['独立生成', props.card.independentGeneration], ['衔接', props.card.ending],
].filter(([, text]) => !text?.trim()).map(([label]) => label))
const totalDuration = computed(() =>
  Number(
    props.card.shots
      .reduce((sum, shot) => sum + (Number(shot.duration) || 0), 0)
      .toFixed(2),
  ),
)
const overLimit = computed(() => totalDuration.value > 30)
const uploadingVideos = ref(false)
const isGenerating = computed(
  () =>
    props.running ||
    props.card.status === 'queued' ||
    props.card.status === 'generating',
)
const kindLabel = (kind: string) =>
  ({ character: '角色', scene: '背景', prop: '道具', creature: '生物', audio: '音频' })[
    kind
  ] || '资产'
const assetBindingTitleId = useId()
const assetBindingPanel = ref<HTMLDetailsElement>()
const shotMaterialPanel = ref<HTMLDetailsElement>()
const segmentChecksId = useId()
const segmentChecksPanel = ref<HTMLDetailsElement>()
const referencePanelId = useId()
const referencePanel = ref<HTMLElement>()
const referenceAssetsId = useId()
const collapsedReferenceAssets = 8
const referenceAssetsExpanded = ref(false)
const referencePickerOpen = ref(false)
const referencePickerQuery = ref('')
const referencePickerInput = ref<HTMLInputElement>()
const projectAssetsById = computed(() => new Map(props.assets.map(asset => [asset.id, asset])))
type ShotMaterialIssue = NonNullable<PreviewCard['assetPlan']>['issues'][number]
type ShotMaterialScope = NonNullable<PreviewCard['assetOverrides']>[number]['scope']
const shotMaterialScopes = ref<Record<string, ShotMaterialScope>>({})
const shotMaterialScopeOptions = [
  { value: 'shot', label: '仅此镜' },
  { value: 'until-change', label: '沿用到下一次变化' },
]
watch(() => props.card.id, () => {
  closeBindingCandidatePreview()
  shotMaterialScopes.value = {}
  referenceAssetsExpanded.value = false
  referencePickerOpen.value = false
  referencePickerQuery.value = ''
  if (assetBindingPanel.value) assetBindingPanel.value.open = false
  if (shotMaterialPanel.value) shotMaterialPanel.value.open = false
  if (segmentChecksPanel.value) segmentChecksPanel.value.open = false
})
function shotMaterialUsage(issue: ShotMaterialIssue, asset: PreviewAsset) {
  return issue.usage ?? (asset.kind === 'audio' ? 'audio'
    : issue.evidence.some(evidence => evidence.field === 'dialogue') ? 'speaker' : 'visual')
}
function canUseShotMaterial(issue: ShotMaterialIssue, asset: PreviewAsset) {
  const usage = shotMaterialUsage(issue, asset)
  return usage === 'speaker' ? asset.kind === 'character' || asset.kind === 'creature'
    : usage === 'audio' ? asset.kind === 'audio' && !!asset.voiceAudio?.url
      : asset.kind !== 'audio' && !!asset.image
}
function confirmShotMaterial(issue: ShotMaterialIssue, assetId: string, selectedScope?: ShotMaterialScope) {
  const asset = projectAssetsById.value.get(assetId)
  const { shotId, candidateIds } = issue
  const hasIssue = Boolean(props.card.assetPlan?.issues.some(item =>
    item === issue || (item.shotId === shotId && item.code === issue.code && item.name === issue.name),
  ))
  if (!shotId || !asset || !candidateIds.includes(assetId) || !canUseShotMaterial(issue, asset) || isGenerating.value ||
    props.card.promptNeedsSync || !hasIssue || !props.card.shots.some(shot => shot.id === shotId)) return
  const usage = shotMaterialUsage(issue, asset)
  const scope = usage === 'visual' && issue.code === 'ASSET_PLAN_AMBIGUOUS' && selectedScope === 'until-change' ? selectedScope : 'shot'
  const entries = props.card.assetOverrides ?? []
  if (entries.some(entry => entry.scope === scope && entry.shotId === shotId && entry.assetId === assetId && entry.usage === usage)) return
  const others = entries.filter(entry => entry.shotId !== shotId || (entry.usage && entry.usage !== usage) || !candidateIds.includes(entry.assetId))
  closeBindingCandidatePreview()
  emit('update', { ...props.card, assetOverrides: [...others, { shotId, assetId, usage, scope }] })
}
function missingShotImageId(issue: ShotMaterialIssue) {
  if (issue.code !== 'ASSET_PLAN_MISSING' || issue.usage !== 'visual' || issue.candidateIds.length !== 1) return
  const asset = projectAssetsById.value.get(issue.candidateIds[0]!)
  if (asset && !asset.image) return asset.id
}
const shotMaterialRows = computed(() => {
  const plan = props.card.assetPlan
  if (!plan || props.card.promptNeedsSync) return []
  const shots = new Map(plan.shots.map(shot => [shot.shotId, shot]))
  const assets = projectAssetsById.value
  const names = (ids: readonly string[]) => ids.map(id => assets.get(id)?.name).filter(Boolean).join('、')
  return props.card.shots.flatMap((shot, index) => {
    const entry = shots.get(shot.id)
    const shotIssues = plan.issues.filter(issue => issue.shotId === shot.id)
    if (!entry && !shotIssues.length) return []
    const issues = new Map(shotIssues.filter(issue => !missingShotImageId(issue)).map(issue => {
      const key = JSON.stringify([shot.id, issue.code, issue.name, issue.candidateIds])
      const candidates = [...new Set(issue.candidateIds)].flatMap(id => assets.get(id) ?? [])
      const allowContinuity = issue.code === 'ASSET_PLAN_AMBIGUOUS' && candidates.length > 0 && candidates.every(asset => shotMaterialUsage(issue, asset) === 'visual')
      return [key, { key, issue, candidates, allowContinuity }] as const
    }))
    const visual = names(entry?.visualAssetIds ?? []), speakers = names(entry?.speakerAssetIds ?? []), audio = names(entry?.audioAssetIds ?? [])
    return visual || speakers || audio || shotIssues.length
      ? [{ id: shot.id, number: index + 1, sceneId: entry?.sceneId, visual, speakers, audio, issues: [...issues.values()] }] : []
  })
})
const cardMaterialIssues = computed(() => props.card.assetPlan && !props.card.promptNeedsSync
  ? [...new Set(props.card.assetPlan.issues.filter(issue => !issue.shotId && !missingShotImageId(issue)).map(issue => issue.message))] : [])
function focusReferenceIssues(panel?: HTMLDetailsElement) {
  if (!panel) return
  panel.open = true
  const summary = panel.querySelector('summary')
  summary?.focus({ preventScroll: true })
  summary?.scrollIntoView({ block: 'nearest' })
}
function showReferencePanel() {
  referencePanel.value?.focus({ preventScroll: true })
  referencePanel.value?.scrollIntoView({ block: 'start' })
}
async function openSegmentChecks() {
  await nextTick()
  if (segmentChecksPanel.value) focusReferenceIssues(segmentChecksPanel.value)
  else showReferencePanel()
}
defineExpose({ openSegmentChecks })
const assetBindingRows = computed(() => (props.card.assetPlan ? [] : scriptVideoAssetBindingIssues(props.card, props.assets)).map(issue => {
  const { requirement } = issue
  const { episodeNumber, sceneId, sceneTitle, candidateIds, kind } = requirement
  const source = [episodeNumber ? `第 ${episodeNumber} 集` : '', sceneTitle || (sceneId ? `场次 ${sceneId}` : '')].filter(Boolean).join(' · ')
  const candidates = [...new Set(candidateIds)].map(id => projectAssetsById.value.get(id))
    .filter((asset): asset is PreviewAsset => asset?.kind === kind)
  const conflict = issue.type === 'ambiguous' && candidates.length > 1
  const otherOptions = props.assets.filter(asset => asset.kind === kind && asset.image && (!conflict || !candidateIds.includes(asset.id)))
    .map(asset => ({ label: asset.name, value: asset.id }))
  return { ...issue, source, candidates, conflict, otherOptions, hasUsableCandidates: candidates.some(asset => !!asset.image) }
}))
const hasBindingConflicts = computed(() => assetBindingRows.value.some(row => row.conflict))
const bindingCandidatePreview = shallowRef<{ asset: PreviewAsset; position: CSSProperties }>()
const bindingCandidateImageFailed = ref(false)

function showBindingCandidatePreview(asset: PreviewAsset, event: FocusEvent | PointerEvent) {
  if (!asset.image || ('pointerType' in event && event.pointerType === 'touch')) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const gap = 8
  const width = Math.min(300, window.innerWidth - gap * 2)
  const below = window.innerHeight - rect.bottom - gap * 2
  const above = rect.top - gap * 2
  const opensUp = below < 220 && above > below
  const height = Math.min(220, opensUp ? above : below)
  if (width <= 0 || height < 64) return
  bindingCandidateImageFailed.value = false
  bindingCandidatePreview.value = { asset, position: {
    width: `${width}px`,
    height: `${height}px`,
    left: `${Math.max(gap, Math.min(rect.left, window.innerWidth - width - gap))}px`,
    top: `${opensUp ? rect.top - gap - height : rect.bottom + gap}px`,
  } }
}

function closeBindingCandidatePreview() {
  bindingCandidatePreview.value = undefined
}

function showReferenceAssetPreview(asset: PreviewAsset, event: FocusEvent | PointerEvent) {
  if (isAudioOnlyReference(asset) || previewedMedia.value) return
  if (event.type === 'focus' && !(event.currentTarget as HTMLElement).matches(':focus-visible')) return
  showBindingCandidatePreview(asset, event)
}

function closeBindingCandidateOnEscape(event: KeyboardEvent) {
  if (event.key === 'Escape') closeBindingCandidatePreview()
}

onMounted(() => {
  window.addEventListener('scroll', closeBindingCandidatePreview, true)
  window.addEventListener('resize', closeBindingCandidatePreview)
  window.addEventListener('keydown', closeBindingCandidateOnEscape)
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', closeBindingCandidatePreview, true)
  window.removeEventListener('resize', closeBindingCandidatePreview)
  window.removeEventListener('keydown', closeBindingCandidateOnEscape)
  clearFinalPromptTokenPreviewTimer()
})

function confirmAssetBinding(requirementKey: string, assetId: string) {
  if (isGenerating.value || !projectAssetsById.value.get(assetId)?.image) return
  if (!assetBindingRows.value.some(row => row.requirement.key === requirementKey)) return
  const next = resolveScriptVideoAssetBinding(props.card, requirementKey, assetId, props.assets)
  if (!next) return
  closeBindingCandidatePreview()
  emit('update', next)
}
const editorAssetNameCache = new WeakMap<PreviewAsset, string[]>()
const assetContext = computed(() => ({
  stylePreset: props.production?.stylePreset || props.stylePreset,
  cast: props.production?.characters,
  episodeAssetIds: props.episodeAssetIds,
  assetNameCache: editorAssetNameCache,
}))
// 旧稿或资产晚到时，只为展示和参考栏构建同一份正文。打开、切换片段不会触发保存。
const displayedCard = computed<PreviewCard>(() => {
  const card = props.card
  if (!card.manuallyAdded || props.videoVersions?.length || props.completedTaskVideoUrl) return card
  const hits = recoverableManualAssetMentions(card, props.assets)
  if (!hits.length) return card
  const edit = card.finalPromptEdit
  const { text } = applyMentionEdits(edit?.text ?? card.prompt, hits)
  return edit ? { ...card, finalPromptEdit: { ...edit, text } } : { ...card, prompt: text }
})
const editedAssetIds = computed(() => {
  const edit = displayedCard.value.finalPromptEdit
  return edit ? scriptVideoFinalPromptAssetIds(edit, props.assets) : []
})
const boundAssetIds = computed(() => {
  const card = props.card
  const ids = getPreviewCardBoundAssetIds(card)
  const excluded = new Set(card.excludedAssetIds)
  return new Set([...ids, ...editedAssetIds.value.filter(id => !excluded.has(id))])
})
const pendingPromptReferenceIds = shallowRef<string[]>([])
watch(() => props.card.manualReferenceAssetIds, ids => {
  if (ids?.length) pendingPromptReferenceIds.value = pendingPromptReferenceIds.value.filter(id => !ids.includes(id))
})
const missingPlanImageIds = computed(() =>
  props.card.promptNeedsSync
    ? []
    : [...new Set((props.card.assetPlan?.issues ?? []).flatMap(issue => {
        const id = missingShotImageId(issue)
        return id ? [id] : []
      }))],
)
const selectedAssets = computed(() => {
  const { imageIds, speakerIds, audioIds } = materialUse.value
  const selectedIds = [...(props.card.manualAssetIds ?? []), ...pendingPromptReferenceIds.value]
  const ids = new Set([
    ...selectedIds,
    ...imageIds,
    ...speakerIds,
    ...audioIds,
    ...editedAssetIds.value,
    ...missingPlanImageIds.value,
  ])
  const excluded = new Set(props.card.excludedAssetIds)
  return [...ids].filter(id => !excluded.has(id)).map(id => projectAssetsById.value.get(id)).filter((asset): asset is PreviewAsset => !!asset)
})
function canRemoveReference(id: PreviewAsset['id']) {
  return boundAssetIds.value.has(id) ||
    pendingPromptReferenceIds.value.includes(id) ||
    materialUse.value.imageIds.includes(id) ||
    materialUse.value.audioIds.includes(id) ||
    missingPlanImageIds.value.includes(id)
}
function isAudioOnlyReference(asset: PreviewAsset) {
  if (asset.kind === 'audio') return true
  const { imageIds, audioIds } = materialUse.value
  return audioIds.includes(asset.id) && !imageIds.includes(asset.id)
}
function assetKindLabel(asset: PreviewAsset) {
  return asset.kind !== 'audio' && isScriptVideoPromptUpload(asset) ? '参考图' : kindLabel(asset.kind)
}
function referenceOptionTokenKind(asset: PreviewAsset) {
  if (asset.kind !== 'audio' && isScriptVideoPromptUpload(asset)) return 'reference'
  return asset.kind === 'scene' || asset.kind === 'prop' || asset.kind === 'creature' || asset.kind === 'audio' ? asset.kind : 'role'
}
function referenceAssetKindLabel(asset: PreviewAsset) {
  if (isAudioOnlyReference(asset) && asset.kind !== 'audio') {
    return asset.kind === 'creature' ? '生物音色' : '角色音色'
  }
  return assetKindLabel(asset)
}
function materialStatus(asset: PreviewAsset) {
  const { imageIds, speakerIds, audioIds, contextIds, missingVoices } = materialUse.value
  if (isAudioOnlyReference(asset) && asset.kind !== 'audio') {
    return asset.voiceAudio?.url ? '仅用声音' : '缺少音频'
  }
  const labels = []
  if (asset.imageStatus === 'generating') labels.push('生成中')
  else if (asset.kind !== 'audio' && !asset.image) labels.push('缺少参考图')
  else if (imageIds.includes(asset.id)) labels.push('配图')
  if (asset.kind === 'audio' && !asset.voiceAudio?.url) labels.push('缺少音频')
  else if (audioIds.includes(asset.id)) labels.push('已引用')
  if (speakerIds.includes(asset.id)) {
    if (missingVoices.includes(asset.name)) labels.push('缺少参考音频')
    else if (asset.voiceAudio?.url) labels.push('参考音频')
    else labels.push(asset.voiceMode === 'model' ? '模型配音' : '发声角色')
  }
  if (!labels.length) labels.push(isScriptVideoPromptUpload(asset) ? '未引用' : contextIds.includes(asset.id) ? '仅文本提及' : '候选素材')
  return labels.join(' · ')
}
const visibleReferenceAssets = computed(() => {
  const selected = selectedAssets.value
  const sortedIds = sortScriptVideoReferenceAssets(selected.map(asset => asset.id), selected, materialUse.value.appearanceOrder)
  const visibleIds = referenceAssetsExpanded.value ? sortedIds : sortedIds.slice(0, collapsedReferenceAssets)
  return visibleIds.map(id => projectAssetsById.value.get(id)!)
})
const addableReferenceAssets = computed(() => {
  const selectedIds = new Set(selectedAssets.value.map(asset => asset.id))
  return props.assets.filter(asset => !selectedIds.has(asset.id))
})
const filteredAddableReferenceAssets = computed(() => {
  const query = referencePickerQuery.value.trim().toLowerCase()
  const list = query
    ? addableReferenceAssets.value.filter(asset =>
        asset.name.toLowerCase().includes(query) ||
        assetKindLabel(asset).includes(query) ||
        (asset.aliases ?? []).some(alias => alias.toLowerCase().includes(query)))
    : addableReferenceAssets.value
  return list.slice(0, 30)
})
async function toggleReferencePicker() {
  referencePickerOpen.value = !referencePickerOpen.value
  if (referencePickerOpen.value) {
    referencePickerQuery.value = ''
    await nextTick()
    referencePickerInput.value?.focus()
  }
}
function addReference(id: PreviewAsset['id']) {
  const asset = projectAssetsById.value.get(id)
  if (!asset || isGenerating.value) return
  const card = props.card
  const excluded = (card.excludedAssetIds ?? []).filter(item => item !== id)
  const assetIds = [...new Set([...card.assetIds, id])]
  const manualAssetIds = [...new Set([...(card.manualAssetIds ?? []), id])]
  const nextFinalPromptEdit = card.finalPromptEdit
    ? {
        ...card.finalPromptEdit,
        references: card.finalPromptEdit.references.filter(reference =>
          reference.named || reference.key !== `image:${id}` && reference.key !== `audio:${id}`),
      }
    : undefined
  const next: PreviewCard = {
    ...card,
    assetIds,
    manualAssetIds,
    ...(nextFinalPromptEdit ? { finalPromptEdit: nextFinalPromptEdit } : {}),
    ...(excluded.length ? { excludedAssetIds: excluded } : {}),
  }
  if (!excluded.length) delete next.excludedAssetIds
  recordPromptEdit({ kind: 'reference', snapshot: referenceSnapshot(card), expected: referenceSnapshot(next), assetId: id })
  referencePickerOpen.value = false
  referencePickerQuery.value = ''
  emit('update', next)
}
const inlineVideo = ref<HTMLVideoElement>()
const modalVideo = ref<HTMLVideoElement>()
const modalAudio = ref<HTMLAudioElement>()
const mediaDialog = ref<HTMLDialogElement>()
const mediaTitleId = useId()
const mediaLabel = { image: '参考图', video: '视频', audio: '音频' }
type MediaPreview = { kind: keyof typeof mediaLabel; name: string; url: string; assetId?: string }
const previewedMedia = shallowRef<MediaPreview | null>(null)
const mediaPreviewFailed = ref(false)
function hasAssetMedia(asset: PreviewAsset) {
  return isAudioOnlyReference(asset) ? !!asset.voiceAudio?.url : !!asset.image
}
async function openMediaPreview(kind: MediaPreview['kind'], name: string, url?: string, assetId?: string) {
  if (!url) return
  closeBindingCandidatePreview()
  inlineVideo.value?.pause()
  previewedMedia.value = { kind, name, url, assetId }
  mediaPreviewFailed.value = false
  await nextTick()
  if (mediaDialog.value?.isConnected && !mediaDialog.value.open) mediaDialog.value.showModal()
}
function openAssetPreview(asset: PreviewAsset) {
  if (isAudioOnlyReference(asset)) {
    const label = asset.kind === 'audio' ? asset.name : `${asset.name}（音色）`
    return openMediaPreview('audio', label, asset.voiceAudio?.url, asset.id)
  }
  return openMediaPreview('image', asset.name, asset.image, asset.id)
}
function openAssetDetail(asset: PreviewAsset, event?: MouseEvent) {
  closeBindingCandidatePreview()
  emit('open-asset-detail', asset.id, event)
}
function openPreviewedAssetDetail(event?: MouseEvent) {
  const assetId = previewedMedia.value?.assetId
  if (!assetId) return
  mediaDialog.value?.close()
  emit('open-asset-detail', assetId, event)
}
function clearMediaPreview() {
  modalVideo.value?.pause()
  modalAudio.value?.pause()
  previewedMedia.value = null
}
const segmentReferenceGroup = '本片段参考素材'
const outsideEpisodeGroup = '本集外素材'
const segmentAssetIds = computed(() => new Set(selectedAssets.value.map(asset => asset.id)))
const mentionOptions = computed(() => {
  const selectedIds = segmentAssetIds.value
  const episodeIds = props.episodeAssetIds && new Set(props.episodeAssetIds)
  const images = [...selectedAssets.value, ...props.assets.filter(asset => !selectedIds.has(asset.id))]
    .filter(asset => asset.kind !== 'audio').map(asset => ({
      id: asset.id,
      assetId: asset.id,
      label: asset.name,
      value: asset.name,
      ...(asset.aliases?.length ? { aliases: asset.aliases } : {}),
      replaceBase: asset.assetIdentity?.split(/[｜|]/u, 1)[0]?.trim() || undefined,
      kind: isScriptVideoPromptUpload(asset) ? 'reference' : asset.kind,
      group: assetKindLabel(asset),
      menuGroup: selectedIds.has(asset.id) && asset.image ? segmentReferenceGroup
        : episodeIds && !episodeIds.has(asset.id) ? outsideEpisodeGroup : undefined,
      image: asset.image.startsWith('/script-video-preview/') ? undefined : asset.image || undefined,
    }))
  const currentAudio = [], libraryAudio = []
  const audioNumbers = new Map(promptVoices.value.flatMap(({ roles }, i) => roles.map(role => [role.id, i + 1] as const)))
  for (const [name, asset] of scriptVideoAudioReferences(props.assets)) {
    const audioUrl = asset.voiceAudio?.url
    if (!audioUrl) continue
    const audioNumber = audioNumbers.get(asset.id)
    const selected = audioNumber !== undefined || selectedIds.has(asset.id)
    const roleVoice = asset.kind === 'character' || asset.kind === 'creature'
    const option = { id: roleVoice ? `audio-choice-${asset.id}` : asset.id, assetId: asset.id, label: asset.name, value: name, kind: 'audio',
      group: asset.kind === 'creature' ? '生物音色' : roleVoice ? '角色音色' : '音频', audioUrl, audioNumber,
      image: roleVoice && !asset.image.startsWith('/script-video-preview/') ? asset.image || undefined : undefined,
      menuGroup: selected ? segmentReferenceGroup : '全项目音频' }
    if (selected) currentAudio.push(option)
    else libraryAudio.push(option)
  }
  currentAudio.sort((a, b) => (a.audioNumber ?? Number.MAX_SAFE_INTEGER) - (b.audioNumber ?? Number.MAX_SAFE_INTEGER))
  const numberedPreviews = promptVoices.value.map(({ asset, roles }, i) => ({
    id: `voice-${i + 1}`, label: `音频${i + 1}`, value: `音频${i + 1}`,
    kind: 'audio', group: roles.map(role => role.name).join('、'), previewOnly: true, audioUrl: asset.voiceAudio?.url,
  }))
  return [...images.filter(option => option.menuGroup === segmentReferenceGroup), ...currentAudio,
    ...images.filter(option => !option.menuGroup), ...images.filter(option => option.menuGroup === outsideEpisodeGroup), ...libraryAudio, ...numberedPreviews]
})
const analyzePrompt = (prompt: string) =>
  inspectPreviewPromptEdit(props.card, prompt, props.assets, assetContext.value, pendingPromptReferenceIds.value)
const textareaText = (text: string) => text.replace(/\r\n?/gu, '\n')
const editablePrompt = (text: string) => splitScriptVideoPromptStyle(text, assetContext.value.stylePreset)
function joinPrompt(prefix: string, body: string) {
  return prefix && body && !prefix.endsWith('\n') ? prefix + '\n\n' + body : prefix + body
}
const promptImageInput = ref<HTMLInputElement>()
const promptAudioInput = ref<HTMLInputElement>()
function pickPromptMedia(event: Event, kind: 'image' | 'audio') {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) emit('upload-prompt-media', file, kind)
}
function projectPrompt(card: PreviewCard) {
  const authored = textareaText(card.prompt)
  const context = assetContext.value
  const preview = pendingPromptReferenceIds.value.length ? { ...card, assetPlan: undefined,
    assetIds: [...getPreviewCardBoundAssetIds(card), ...pendingPromptReferenceIds.value] } : card
  const available = previewAssetsInEpisode(preview, props.assets, context)
  const references = inspectPreviewCardAssets({ ...preview, prompt: authored }, available, context)
  // 严格保留用户编辑的原文，禁止把已删除的 @ 重新补回，避免退格删 @ 时光标跳到 @ 左侧误删前文
  const source = authored
  const { body, prefix, style } = editablePrompt(source)
  const editable = { ...preview, prompt: source }
  const analyzed = references
  const voices = getScriptVideoPromptVoices(editable, available, {
    ...context, provider: props.videoProvider, model: props.videoModel, promptMode: props.promptMode,
  })
  const sceneProblems = card.assetPlan ? [] : scriptVideoSceneReferenceProblems(editable, available)
  const indices = new Map(voices.flatMap(({ roles }, i) => roles.map(role => [role.id, i + 1] as const)))
  const mentions = offsetMentions(analyzed.mentions.filter(hit => hit.explicit && !hit.literal), prefix.length)
  const authoredPrefix = prefix.length
  function normalizedOffset(position: number) {
    return position
  }
  return {
    view: scriptVideoPromptVoiceView(body, mentions, indices), prefix, style, mentions, analyzed, voices, sceneProblems,
    authoredMentions: references.mentions,
    normalizedText: source === authored ? card.prompt : source,
    normalizedOffset,
  }
}
function offsetMentions<T extends { start: number; end: number }>(mentions: readonly T[], offset: number) {
  return mentions.filter(hit => hit.start >= offset).map(hit => ({ ...hit, start: hit.start - offset, end: hit.end - offset }))
}
const savedPrompt = computed(() => projectPrompt(displayedCard.value))
const promptDraft = shallowRef<PreviewCard>()
const activePrompt = computed(() => {
  const draft = promptDraft.value
  if (draft?.id !== props.card.id) return savedPrompt.value
  return displayedCard.value !== props.card && draft.prompt === props.card.prompt ? savedPrompt.value : projectPrompt(draft)
})
// The textarea still contains the previous display while an IME composes.
const compositionProjection = shallowRef<ReturnType<typeof projectPrompt>>()
const promptProjection = computed(() => compositionProjection.value ?? activePrompt.value)
const analyzedPrompt = computed(() => promptProjection.value.analyzed)
const referenceConflicts = computed(() => referenceRanges(
  analyzedPrompt.value.problems, promptProjection.value.sceneProblems, promptProjection.value.prefix.length,
))
const hasUnresolvedReferences = computed(() => referenceConflicts.value.length > 0)
const promptGuide = computed(() => !directFinalDelivery.value && hasUnresolvedReferences.value
  ? '悬停黄色标记选择素材，或输入 @ 引用素材。' : '输入 @ 引用素材。')
const materialUse = computed(() => analyzedPrompt.value.materialUse)
const promptVoices = computed(() => promptProjection.value.voices)
const promptVoiceView = computed(() => promptProjection.value.view)
const promptInput = ref<InstanceType<typeof MentionTextarea>>()
type DirectPromptDraft = { cardId: string; delivery: FinalPromptDelivery; text: string; prefix: string; mentions: ScriptVideoFinalPromptBinding[] }
type DirectPromptSnapshot = {
  draft: DirectPromptDraft
  selection?: PromptSelection
  edit?: PreviewCard['finalPromptEdit']
  excludedAssetIds?: string[]
}
const storedFinalDelivery = computed<FinalPromptDelivery | undefined>(() => {
  const edit = props.card.finalPromptEdit
  if (!edit) return
  const savedMode = edit.promptMode ?? (/^参考素材[：:][ \t]*\r?\n/u.test(edit.text) ? 'reference-guide' : undefined)
  if (savedMode && props.promptMode && savedMode !== props.promptMode) return
  const images: FinalPromptReference[] = [], videos: FinalPromptReference[] = [], audios: FinalPromptReference[] = []
  const frames = props.frameEditor?.frames.value
  for (const reference of edit.references) {
    if (reference.named) continue
    const index = Number(reference.tag.match(/\d+/u)?.[0]) || 0
    const [kind, id] = reference.key.split(':')
    const asset = id ? projectAssetsById.value.get(id) : undefined
    if (kind === 'audio') {
      if (asset?.voiceAudio?.url) audios.push({ ...reference, index, url: asset.voiceAudio.url })
    } else if (kind === 'video') {
      videos.push({ ...reference, index, url: videoReferenceUrl(reference, props.card.referenceVideos) })
    } else {
      const url = kind === 'continuation' ? frames?.tail?.imageUrl
        : kind === 'frame' ? frames?.frames?.find(row => row.frameId === id)?.imageUrl
        : kind === 'lighting' ? frames?.lighting.find(range => range.startShot === Number(id))?.imageUrl : asset?.image
      images.push({ ...reference, index, url: url ?? '' })
    }
  }
  const prompt = stripUnboundScriptVideoVoiceGuideRows(textareaText(edit.text), new Set(audios.flatMap(audio => audio.tag ?? [])))
  return { source: 'draft', prompt, images, ...(videos.length && { videos }), audios, missingVoices: [] }
})
function splitDirectPromptPrefix(text: string, delivery: FinalPromptDelivery, knownPrefix?: string) {
  if (!text.trim()) return { prefix: knownPrefix ?? '', body: text }
  if (knownPrefix && text.startsWith(knownPrefix)) {
    return { prefix: knownPrefix, body: text.slice(knownPrefix.length) }
  }
  const deliveryText = textareaText(delivery.prompt)
  const deliveryPrefix = typeof delivery.bodyStart === 'number' &&
    delivery.bodyStart > 0 && delivery.bodyStart < deliveryText.length
    ? deliveryText.slice(0, delivery.bodyStart) : ''
  if (deliveryPrefix && text.startsWith(deliveryPrefix)) {
    return { prefix: deliveryPrefix, body: text.slice(deliveryPrefix.length) }
  }
  const stylePreset = assetContext.value.stylePreset
  const split = splitScriptVideoDeliveryPrefix(text, { stylePreset })
  if (deliveryPrefix) {
    const gradedStyle = splitScriptVideoDeliveryPrefix(deliveryPrefix, { stylePreset }).body
    if (gradedStyle && split.body.startsWith(gradedStyle)) {
      const bodyStart = split.bodyStart + gradedStyle.length
      return { prefix: text.slice(0, bodyStart), body: text.slice(bodyStart) }
    }
  }
  return { prefix: split.prefix, body: split.body }
}
const finalDraft = shallowRef<DirectPromptDraft>()
const focusedFinalCardId = ref<string>()
const lastKnownDirectPrefix = new Map<string, string>()
const preparedFinalPrompt = computed<DirectPromptDraft | undefined>(() => {
  const cardId = props.card.id
  if (props.card.promptNeedsSync || promptDraft.value?.id === cardId) return
  const delivery = verifiedFinalPrompt.value
  const draft = finalDraft.value
  if (draft?.cardId === cardId && (focusedFinalCardId.value === cardId || !delivery || draft.delivery === delivery)) return draft
  const current = blankFinalPrompt.value ? storedFinalDelivery.value : delivery ?? storedFinalDelivery.value
  if (current) {
    const edit = props.card.finalPromptEdit
    const hasNumberedCapturedRef = Boolean(edit?.references.some(reference => !reference.named && edit.text.includes(reference.tag)))
    const useOwnBodyOnly = Boolean(edit && current.source !== 'draft' && edit.bodyOnly && !hasNumberedCapturedRef)
    const useEditableBody = Boolean(!useOwnBodyOnly && current.editableBody !== undefined)
    const text = useOwnBodyOnly
      ? textareaText(edit!.text)
      : useEditableBody
        ? textareaText(current.editableBody!)
        : edit && current.source !== 'draft'
          ? syncScriptVideoFinalPromptEditDisplay(edit, current, props.assets, props.promptMode)
          : textareaText(current.prompt)
    const prefixKey = `${cardId}\0${props.promptMode ?? ''}`
    let { prefix } = (useOwnBodyOnly || useEditableBody)
      ? { prefix: '' }
      : splitDirectPromptPrefix(text, current, lastKnownDirectPrefix.get(prefixKey))
    if (!useOwnBodyOnly && !useEditableBody && !prefix && !text.trim() && delivery) {
      prefix = splitDirectPromptPrefix(textareaText(delivery.prompt), delivery).prefix
    }
    if (prefix) lastKnownDirectPrefix.set(prefixKey, prefix)
    return { cardId, delivery: current, text, prefix,
      mentions: edit?.references.filter(reference => reference.named) ?? [] }
  }
})
const directFinalPrompt = computed(() => {
  const draft = preparedFinalPrompt.value
  const card = displayedCard.value
  if (!draft || card === props.card) return draft
  const before = textareaText(props.card.finalPromptEdit?.text ?? props.card.prompt)
  const after = textareaText(card.finalPromptEdit?.text ?? card.prompt)
  if (draft.text === before) return { ...draft, text: after }
  // 已核对过的最终正文可能不含原稿的风格前缀。只更新和底稿相符的内容。
  if (!card.finalPromptEdit && draft.text === editablePrompt(before).body.trim())
    return { ...draft, text: editablePrompt(after).body.trim() }
  return draft
})
const directPromptSplit = computed(() => {
  const direct = directFinalPrompt.value
  if (!direct) return
  return splitDirectPromptPrefix(direct.text, direct.delivery, direct.prefix)
})
const hasPromptBody = computed(() => {
  if (directPromptSplit.value) return Boolean(directPromptSplit.value.body.trim())
  if (props.card.finalPromptEdit) return Boolean(props.card.finalPromptEdit.text.trim())
  return Boolean(activePrompt.value.view.source.trim())
})
const promptDisplayText = computed(() => directPromptSplit.value?.body ?? promptVoiceView.value.text)
const directFinalDelivery = computed(() => directFinalPrompt.value?.delivery)
const waitingForFinalPrompt = computed(() => !!props.finalPrompt && !props.finalPrompt.error &&
  !finalPromptDelivery.value && !props.card.promptNeedsSync && hasPromptBody.value &&
  !directFinalPrompt.value && promptDraft.value?.id !== props.card.id)
const finalReferenceOptions = computed(() => {
  const delivery = directFinalDelivery.value
  if (!delivery) return []
  return [...delivery.images.flatMap((reference, i) => reference.tag ? [{
    id: `final-image-${i}`, value: reference.tag, label: reference.name,
    kind: finalPromptImageKind(reference, props.assets) ?? 'prop', image: reference.url, previewOnly: true,
  }] : []), ...(delivery.videos ?? []).flatMap((reference, i) => videoReferenceOptions(reference, i, props.card.referenceVideos)),
  ...delivery.audios.flatMap((reference, i) => reference.tag ? [{
    id: `final-audio-${i}`, value: reference.tag, label: reference.name, kind: 'audio', audioUrl: reference.url, previewOnly: true,
  }] : [])]
})
const promptDisplayOptions = computed(() => {
  const draft = directFinalPrompt.value
  if (!draft) return mentionOptions.value
  const { delivery, mentions } = draft
  const audioNumbers = new Map(delivery.audios.map(audio => [audio.url, audio.index]))
  const choices = mentionOptions.value.filter(option => 'assetId' in option)
  const numberedTags = finalReferenceOptions.value.map(option => option.value)
  const taken = new Set([...numberedTags, ...mentions.map(reference => reference.tag)])
  const reserved = new Set(choices.map(option => `@${option.value}`))
  const byKey = new Map(mentions.map(reference => [reference.key, reference]))
  return [...choices.map(option => {
    const key = `${option.kind === 'audio' ? 'audio' : 'image'}:${option.assetId}`
    const saved = byKey.get(key)
    const name = option.value
    const base = numberedTags.some(tag => tag.startsWith('@') && `@${name}`.startsWith(tag)) ? `素材·${name}` : name
    let tag = `@${base}`
    for (let suffix = 2; taken.has(tag) || tag !== `@${name}` && reserved.has(tag); suffix++) tag = `@${base}（${suffix}）`
    const binding: ScriptVideoFinalPromptBinding = saved ?? { key, tag, name, named: true }
    taken.add(binding.tag)
    return { ...option, binding, value: binding.tag.slice(1),
      ...('audioUrl' in option && { audioNumber: audioNumbers.get(option.audioUrl ?? '') }) }
  }), ...finalReferenceOptions.value.map(option => option.previewOnly ? option : { ...option, value: option.value.replace(/^@/u, '') })]
})
const finalReferenceMatcher = computed(() => {
  const byToken = new Map(finalReferenceOptions.value.map(option => [option.value, option.id]))
  for (const option of promptDisplayOptions.value) {
    if (option.previewOnly || byToken.has('@' + option.value)) continue
    byToken.set('@' + option.value, option.id)
  }
  const aliasByToken = new Map<string, string>()
  const ambiguousAliases = new Set<string>()
  for (const option of promptDisplayOptions.value) {
    if (option.previewOnly || !('aliases' in option) || !Array.isArray(option.aliases) || !option.aliases.length) continue
    for (const rawAlias of option.aliases) {
      const trimmed = typeof rawAlias === 'string' ? rawAlias.trim() : ''
      if (!trimmed) continue
      const variants = trimmed.normalize('NFKC') !== trimmed ? [trimmed, trimmed.normalize('NFKC')] : [trimmed]
      for (const variant of variants) {
        const token = '@' + variant
        if (byToken.has(token)) continue
        const prev = aliasByToken.get(token)
        if (prev && prev !== option.id) ambiguousAliases.add(token)
        else aliasByToken.set(token, option.id)
      }
    }
  }
  for (const [token, id] of aliasByToken) {
    if (!ambiguousAliases.has(token) && !byToken.has(token)) byToken.set(token, id)
  }
  const patterns = [...byToken.keys()].sort((a, b) => b.length - a.length).map(token => {
    const prefix = token.startsWith('@') ? '(?<![A-Za-z0-9_.-])' : '(?<!@)'
    const suffix = /\d$/u.test(token) ? '(?!\\d)'
      : token.startsWith('@') || /[A-Za-z0-9_-]$/u.test(token) ? '(?![A-Za-z0-9_-])' : ''
    return prefix + token.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') + suffix
  })
  return { byToken, matcher: patterns.length ? new RegExp(patterns.join('|'), 'gu') : undefined }
})
function saveDirectPrompt(draft: DirectPromptDraft, text: string, mentions: DirectPromptDraft['mentions']) {
  promptCopyStatus.value = ''
  const keys = new Set<string>(), tags = new Set<string>()
  const references = [...draft.delivery.images, ...(draft.delivery.videos ?? []), ...draft.delivery.audios].flatMap(({ key, tag, name }) => {
    if (!key || !tag || keys.has(key) || tags.has(tag)) return []
    if (!text.includes(tag)) return []
    keys.add(key)
    tags.add(tag)
    return [{ key, tag, name }]
  })
  const usedTags = new Set(resolveScriptVideoFinalPromptEdit({ text, references: [...references, ...mentions] }, []).parts
    .filter(part => part.named).map(part => part.text))
  const activeMentions = mentions.filter(reference => usedTags.has(reference.tag))
  finalDraft.value = { ...draft, text, mentions: activeMentions }
  const finalPromptEdit = {
    text,
    references: [...references, ...activeMentions],
    bodyOnly: true as const,
  }
  const next = { ...props.card, finalPromptEdit }
  if (next.excludedAssetIds?.length) {
    const previous = resolveScriptVideoFinalPromptEdit({ text: draft.text, references: [...references, ...draft.mentions] }, props.assets).keys
    const restored = new Set(resolveScriptVideoFinalPromptEdit(finalPromptEdit, props.assets).parts.flatMap(({ binding, named }) =>
      named && binding && !previous.has(binding.key) ? [binding.key.slice(6)] : []))
    next.excludedAssetIds = next.excludedAssetIds.filter(id => !restored.has(id))
    if (!next.excludedAssetIds.length) delete next.excludedAssetIds
  }
  rememberRemovedAsset(next, draft.text, text)
  emit('update', next)
  return directPromptStateKey(next)
}
function editDirectPrompt(draft: DirectPromptDraft, bodyText: string, previousSelection?: PromptSelection, selection?: ScriptVideoFinalPromptBinding) {
  const cleared = !bodyText.trim()
  lastKnownDirectPrefix.delete(`${draft.cardId}\0${props.promptMode ?? ''}`)
  const text = cleared ? '' : bodyText
  const mentions = selection && !draft.mentions.some(reference => reference.tag === selection.tag)
    ? [...draft.mentions, selection] : draft.mentions
  if (text === draft.text && mentions === draft.mentions) return
  recordPromptEdit({ kind: 'direct', snapshot: directPromptSnapshot(draft, previousSelection),
    expected: saveDirectPrompt({ ...draft, prefix: '' }, text, mentions) })
}
function startPromptComposition() {
  if (!directFinalPrompt.value) compositionProjection.value = promptProjection.value
}
async function locateUnresolvedReference() {
  tab.value = 'prompt'
  await nextTick()
  if (directFinalPrompt.value) {
    await openSegmentChecks()
    if (assetBindingPanel.value) focusReferenceIssues(assetBindingPanel.value)
    else if (shotMaterialRows.value.some(row => row.issues.length)) focusReferenceIssues(shotMaterialPanel.value)
    return
  }
  promptInput.value?.focusUnresolvedReference()
}
watch(promptVoiceView, (view, previous) => {
  if (directFinalDelivery.value || view.source !== previous.source || view.text === previous.text) return
  // Reference numbers can change when two characters no longer share a recording.
  const remap = (offset: number) => view.displayOffset(previous.sourceOffset(offset),
    previous.cues.some(cue => cue.start === offset))
  promptInput.value?.remapDisplay(previous.text, view.text, remap)
})
let lastPreviewRangesCache: { key: string; value: ReturnType<typeof computePreviewRanges> } | undefined
function computePreviewRanges(text: string) {
  const view = promptVoiceView.value
  const { prefix } = promptProjection.value
  const full = joinPrompt(prefix, text)
  const { mentions, problems, referenceAssets } = analyzePrompt(full)
  const offset = full.length - text.length
  const scenes = scriptVideoSceneReferenceProblems({ ...props.card, prompt: full }, referenceAssets)
  return [...offsetMentions(mentions, offset), ...referenceRanges(problems, scenes, offset)]
    .sort((a, b) => a.start - b.start)
}
const repeatedImages = computed(() => repeatedScriptVideoImageMentions(
  promptDisplayText.value, props.card, props.assets, assetContext.value,
))
function previewRanges(text: string) {
  const ranges = explicitPreviewRanges(text)
  if (text !== promptDisplayText.value || !repeatedImages.value.length) return ranges
  return [...ranges, ...repeatedImages.value].sort((a, b) => a.start - b.start)
}
function explicitPreviewRanges(text: string) {
  if (directFinalDelivery.value) {
    const { byToken, matcher } = finalReferenceMatcher.value
    if (!matcher) return []
    const quoted = finalPromptQuoteSpans(text)
    return [...text.matchAll(matcher)]
      .filter(match => !isOffsetInsideSpans(match.index!, quoted))
      .map(match => ({
        id: byToken.get(match[0]), start: match.index, end: match.index + match[0].length,
      }))
  }
  const view = promptVoiceView.value
  const { prefix, mentions } = promptProjection.value
  if (text !== view.text) {
    const key = `${props.card.id}\0${prefix.length}\0${props.assets.length}\0${pendingPromptReferenceIds.value.join(',')}\0${text}`
    if (lastPreviewRangesCache?.key === key) return lastPreviewRangesCache.value
    const value = computePreviewRanges(text)
    lastPreviewRangesCache = { key, value }
    return value
  }
  const numberedAudioStarts = new Set(view.cues.filter(cue => cue.sourceStart < cue.sourceEnd).map(cue => cue.sourceStart))
  return [
    ...mentions.filter(hit => hit.usage !== 'audio' || !numberedAudioStarts.has(hit.start)).map(hit => ({
      ...hit, start: view.displayOffset(hit.start), end: view.displayOffset(hit.end, true),
    })),
    ...referenceConflicts.value.map(hit => ({
      ...hit, start: view.displayOffset(hit.start), end: view.displayOffset(hit.end, true),
    })),
    ...view.cues.map(cue => ({ id: `voice-${cue.index}`, start: cue.tokenStart, end: cue.tokenEnd })),
  ].sort((a, b) => a.start - b.start)
}
function referenceRanges(problems: readonly ScriptVideoReferenceProblem[], scenes: ReturnType<typeof scriptVideoSceneReferenceProblems>, offset: number) {
  const existingCandidateIds = (ids: readonly string[]) => [...new Set(ids.filter(id => projectAssetsById.value.has(id)))]
  const conflicts = problems.flatMap(problem => {
    if (problem.type !== 'ambiguous') return []
    const candidateIds = existingCandidateIds(problem.candidateIds ?? [])
    if (candidateIds.length < 2) return []
    return (problem.occurrences ?? [problem]).map(({ start, end }) => ({
      start, end, name: problem.name, candidateIds, resolve: true,
    }))
  })
  return offsetMentions([
    ...conflicts,
    ...scenes.flatMap(scene => {
      const candidateIds = existingCandidateIds(scene.candidateIds)
      if (candidateIds.length < 2 || conflicts.some(hit => hit.start < scene.end && hit.end > scene.start)) return []
      return [{ ...scene, candidateIds, kind: 'scene', resolve: true }]
    }),
  ], offset)
}
let lastEdit: { display: string; source: string; changed: boolean } | undefined
type PromptSelection = Pick<HTMLTextAreaElement, 'selectionStart' | 'selectionEnd' | 'selectionDirection'>
type PromptView = ReturnType<typeof scriptVideoPromptVoiceView>
type PromptSnapshot = ReturnType<typeof promptSnapshot>
type ReferenceSnapshot = ReturnType<typeof referenceSnapshot>
type PromptHistoryEntry =
  | { kind: 'direct'; snapshot: DirectPromptSnapshot; expected: string }
  | { kind: 'source'; snapshot: PromptSnapshot; expected: string }
  | { kind: 'reference'; snapshot: ReferenceSnapshot; expected: ReferenceSnapshot; assetId: string }
// Replacing the textarea to refresh resolved references clears its native undo stack.
const undoEdits = shallowReactive<PromptHistoryEntry[]>([])
const redoEdits = shallowReactive<PromptHistoryEntry[]>([])
const canUndoPrompt = computed(() => canApplyPromptEdit(undoEdits.at(-1)))

function finalPromptEditKey(edit: PreviewCard['finalPromptEdit']) {
  return edit && JSON.stringify([textareaText(edit.text), edit.promptMode ?? '', !!edit.bodyOnly,
    edit.references.map(({ key, tag, name, named }) => [key, tag, name, !!named])])
}

function directPromptStateKey(card: PreviewCard) {
  return JSON.stringify([finalPromptEditKey(card.finalPromptEdit), card.excludedAssetIds ?? []])
}

function directPromptSnapshot(draft: DirectPromptDraft, selection?: PromptSelection): DirectPromptSnapshot {
  return { draft, selection, edit: props.card.finalPromptEdit, excludedAssetIds: props.card.excludedAssetIds }
}

function referenceSnapshot(card: PreviewCard) {
  return {
    prompt: card.prompt,
    finalPromptEdit: card.finalPromptEdit,
    assetIds: card.assetIds,
    manualAssetIds: card.manualAssetIds,
    excludedAssetIds: card.excludedAssetIds,
    openingAssetIds: card.openingAssetIds,
    shots: card.shots.map(({ id, visualAssetIds, speakerAssetIds }) => ({ id, visualAssetIds, speakerAssetIds })),
  }
}

function referenceSnapshotKey(snapshot: ReferenceSnapshot) {
  const { prompt, finalPromptEdit, manualAssetIds, excludedAssetIds, openingAssetIds, shots } = snapshot
  return JSON.stringify([textareaText(prompt), finalPromptEditKey(finalPromptEdit), manualAssetIds ?? [],
    excludedAssetIds ?? [], openingAssetIds ?? [], shots.map(({ id, visualAssetIds, speakerAssetIds }) =>
      [id, visualAssetIds ?? [], speakerAssetIds ?? []])])
}

function trackedReferenceAssetIds(entry: Extract<PromptHistoryEntry, { kind: 'reference' }>) {
  return new Set([entry.assetId, ...entry.expected.assetIds, ...entry.snapshot.assetIds])
}

function canApplyPromptEdit(entry?: PromptHistoryEntry) {
  if (!entry) return false
  if (entry.kind === 'direct') return !!directFinalPrompt.value && directPromptStateKey(props.card) === entry.expected
  if (entry.kind === 'source') return !directFinalPrompt.value && (activePrompt.value.view.source === entry.expected ||
    displayedCard.value !== props.card && editablePrompt(textareaText(props.card.prompt)).body === entry.expected)
  const tracked = trackedReferenceAssetIds(entry)
  const current = new Set(props.card.assetIds.filter(id => tracked.has(id)))
  return projectAssetsById.value.has(entry.assetId) &&
    current.size === entry.expected.assetIds.length && entry.expected.assetIds.every(id => current.has(id)) &&
    referenceSnapshotKey(referenceSnapshot(props.card)) === referenceSnapshotKey(entry.expected)
}

function recordPromptEdit(entry: PromptHistoryEntry) {
  undoEdits.push(entry)
  if (undoEdits.length > 100) undoEdits.shift()
  redoEdits.length = 0
}

function promptSnapshot(view: PromptView, selection?: PromptSelection) {
  function offset(position = view.text.length) {
    return {
      source: view.sourceOffset(position),
      beforeCue: view.cues.some(cue => cue.sourceStart === cue.sourceEnd && cue.start === position),
    }
  }
  return { source: view.source, start: offset(selection?.selectionStart), end: offset(selection?.selectionEnd),
    direction: selection?.selectionDirection }
}
function resetPromptHistory() {
  undoEdits.length = 0
  redoEdits.length = 0
}
function movePromptHistory(action: 'undo' | 'redo') {
  const from = action === 'undo' ? undoEdits : redoEdits
  const to = action === 'undo' ? redoEdits : undoEdits
  const entry = from.at(-1)
  if (!entry || !canApplyPromptEdit(entry)) return false
  from.pop()
  if (entry.kind === 'reference') {
    const { shots, ...rest } = entry.snapshot
    const card = props.card
    const tracked = trackedReferenceAssetIds(entry)
    // A save may infer other references from the shot text. Keep those additions.
    const assetIds = [...rest.assetIds, ...card.assetIds.filter(id => !tracked.has(id))]
    const next = { ...card, ...rest, assetIds, shots: card.shots.map((shot, index) => ({ ...shot,
      visualAssetIds: shots[index]?.visualAssetIds, speakerAssetIds: shots[index]?.speakerAssetIds })) }
    to.push({ kind: 'reference', snapshot: referenceSnapshot(card), expected: referenceSnapshot(next), assetId: entry.assetId })
    clearPromptEdit()
    finalDraft.value = undefined
    pendingPromptReferenceIds.value = []
    emit('update', next)
    if (focusedFinalCardId.value === card.id) {
      focusedFinalCardId.value = undefined
      emit('update:editingPrompt', false)
    }
    return true
  }
  const direct = directFinalPrompt.value
  if (entry.kind === 'direct' && direct) {
    const { draft, selection, edit, excludedAssetIds } = entry.snapshot
    const next = { ...props.card, finalPromptEdit: edit, excludedAssetIds }
    to.push({ kind: 'direct', snapshot: directPromptSnapshot(direct, promptInput.value?.editingPosition()), expected: directPromptStateKey(next) })
    finalDraft.value = draft
    promptCopyStatus.value = ''
    emit('update', next)
    const displayBody = splitDirectPromptPrefix(draft.text, draft.delivery, draft.prefix).body
    promptInput.value?.syncDisplay(displayBody, selection?.selectionStart, selection?.selectionEnd, selection?.selectionDirection)
    return true
  }
  if (entry.kind !== 'source') return false
  const { view, prefix } = activePrompt.value
  const current = promptSnapshot(view, promptInput.value?.editingPosition())
  const source = entry.snapshot
  promptDraft.value = updatePrompt(joinPrompt(prefix, source.source))
  const { view: updated, normalizedOffset: normalize } = activePrompt.value
  to.push({ kind: 'source', snapshot: current, expected: updated.source })
  lastEdit = { display: updated.text, source: updated.source, changed: true }
  promptInput.value?.syncDisplay(updated.text, updated.displayOffset(normalize(source.start.source), source.start.beforeCue),
    updated.displayOffset(normalize(source.end.source), source.end.beforeCue), source.direction)
  return true
}

function openFindReplaceFromToolbar() {
  if (!props.findReplace) return
  const selected = promptInput.value?.getSelectedText()
  props.findReplace.toggleBar(selected)
}

function onPromptMentionClick(payload: { token: string; start: number; end: number }) {
  props.findReplace?.pickQueryFromTextClick(payload.token, payload.start)
}

function focusPromptAfterFindClose() {
  void nextTick(() => promptInput.value?.focusEditor())
}

watch(
  [() => props.findReplace?.open.value, promptDisplayText],
  ([isOpen, displayText]) => {
    if (!props.findReplace) return
    props.findReplace.syncActiveCardDisplayText(isOpen && tab.value === 'prompt' ? displayText : undefined)
  },
  { immediate: true },
)

watch(
  () => props.findReplace?.scrollRequest.value,
  (req) => {
    if (!req || req.cardId !== props.card.id) return
    if (props.episodeId && req.episodeId !== props.episodeId) return
    if (tab.value !== 'prompt') tab.value = 'prompt'
    void nextTick(() => promptInput.value?.scrollToRange(req.start, req.end))
  },
  { immediate: true },
)

watch(
  () => [props.card.prompt, props.card.finalPromptEdit?.text] as const,
  () => {
    if (props.findReplace?.open.value && !props.editingPrompt) {
      clearPromptEdit()
      finalDraft.value = undefined
    }
  },
)

onBeforeUnmount(() => {
  props.findReplace?.syncActiveCardDisplayText(undefined)
})

function onPromptHistoryKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || !(event.ctrlKey || event.metaKey)) return
  const key = event.key.toLowerCase()
  if (props.findReplace && ((key === 'h' && (event.ctrlKey || event.shiftKey)) || (key === 'f' && event.shiftKey))) {
    event.preventDefault()
    if (tab.value !== 'prompt') tab.value = 'prompt'
    props.findReplace.openBar(promptInput.value?.getSelectedText())
    return
  }
  if ((event.target as Element | null)?.closest?.('input, textarea, select, [contenteditable], [role="textbox"]')) return
  if ((key === 'z' || key === 'y') && movePromptHistory(key === 'y' || event.shiftKey ? 'redo' : 'undo')) event.preventDefault()
}

async function undoPromptFromToolbar() {
  if (!movePromptHistory('undo')) return
  await nextTick()
  promptInput.value?.focusEditor()
}

function beginPromptEdit() {
  if (waitingForFinalPrompt.value) return
  if (props.finalPrompt) emit('update:editingPrompt', true)
  const direct = directFinalPrompt.value
  if (direct) {
    focusedFinalCardId.value = props.card.id
    // 保留原稿，分批载入的资产可以继续投影到同一份正文。
    finalDraft.value = preparedFinalPrompt.value
    return
  }
  if (promptDraft.value?.id === props.card.id) return
  promptDraft.value = { ...props.card }
}
function clearPromptEdit() {
  promptDraft.value = undefined
  compositionProjection.value = undefined
  lastEdit = undefined
}
watch([() => props.card.id, tab], ([cardId], [previousCardId]) => {
  closeBindingCandidatePreview()
  clearPromptEdit()
  focusedFinalCardId.value = undefined
  if (cardId !== previousCardId) {
    resetPromptHistory()
    finalDraft.value = undefined
  }
})
const sessionPromptAssetIds = new Set<string>()
watch([() => props.promptMode, () => props.videoModel, () => props.videoProvider], resetPromptHistory)
watch(() => props.card.id, () => {
  pendingPromptReferenceIds.value = []
  sessionPromptAssetIds.clear()
  omittedMarkers.clear()
  lastPreviewRangesCache = undefined
})

// 删除 @ 是有意编辑。按原文字位置保留该处，后续编辑其他位置时不把它重新补回。
let omittedMarkers = new Set<number>()
function completeImageMentions(before: string, text: string, selectionStart: number, selectionEnd: number) {
  const unchanged = { text, selectionStart, selectionEnd }
  // 相同正文也可能是一次重新粘贴。保留主动删除的位置，只补齐真正缺失的引用。
  if (omittedMarkers.size || before.length > text.length) {
    let left = 0, right = 0
    while (left < Math.min(before.length, text.length) && before[left] === text[left]) left++
    while (right < Math.min(before.length, text.length) - left &&
      before[before.length - right - 1] === text[text.length - right - 1]) right++
    const kept = new Set<number>()
    for (const pos of omittedMarkers) {
      if (pos < left) kept.add(pos)
      else if (pos >= before.length - right) {
        const moved = pos + text.length - before.length
        if (text[moved - 1] !== '@') kept.add(moved)
      }
    }
    omittedMarkers = kept
    // 整段重贴也可能只差一个 @，只有删除后光标停在标记处才是取消引用。
    if (selectionStart === left && selectionEnd === left && before.length === text.length + 1 &&
        before[left] === '@' && left + right === text.length) {
      omittedMarkers.add(left)
      return unchanged
    }
  }
  const hits = repeatedScriptVideoImageMentions(text, props.card, props.assets, assetContext.value, true)
    .filter(hit => !omittedMarkers.has(hit.start))
  if (!hits.length) return unchanged
  const { text: completed, moved } = applyMentionEdits(text, hits)
  omittedMarkers = new Set([...omittedMarkers].map(moved))
  return { text: completed, selectionStart: moved(selectionStart), selectionEnd: moved(selectionEnd) }
}

function applyMentionEdits(text: string, hits: readonly { start: number; end: number; name: string }[]) {
  let completed = '', cursor = 0
  for (const hit of hits) {
    completed += text.slice(cursor, hit.start) + '@' + hit.name
    cursor = hit.end
  }
  // 清单里的别名（如省略「（群众）」）可能比项目全名短，光标和主动删除的位置要一起平移。
  const moved = (pos: number) => {
    let delta = 0
    for (const hit of hits) {
      if (pos <= hit.start) break
      if (pos < hit.end) return delta + hit.start + 1 + Math.min(pos - hit.start, hit.name.length)
      delta += 1 + hit.name.length - (hit.end - hit.start)
    }
    return pos + delta
  }
  return { text: completed + text.slice(cursor), moved }
}

// 资产在输入之后才加载完成时，按当前屏幕上的原文移动光标，不覆盖正在输入的内容。
watch(promptDisplayText, (text, previous) => {
  if (displayedCard.value === props.card || !promptInput.value?.remapDisplay) return
  const edit = props.card.finalPromptEdit
  const previousCard = edit ? { ...props.card, finalPromptEdit: { ...edit, text: previous } } : { ...props.card, prompt: previous }
  const hits = recoverableManualAssetMentions(previousCard, props.assets)
  if (!hits.length) return
  const next = applyMentionEdits(previous, hits)
  if (text !== next.text) return
  omittedMarkers = new Set([...omittedMarkers].map(next.moved))
  promptInput.value.remapDisplay(previous, text, next.moved)
})

function editPrompt(display: string, input: HTMLTextAreaElement, previousSelection?: PromptSelection, option?: { binding?: ScriptVideoFinalPromptBinding }) {
  if (waitingForFinalPrompt.value) return
  const direct = directFinalPrompt.value
  if (direct) {
    if (props.finalPrompt && focusedFinalCardId.value !== props.card.id) {
      emit('update:editingPrompt', true)
      focusedFinalCardId.value = props.card.id
      finalDraft.value = preparedFinalPrompt.value
    }
    const edit = completeImageMentions(promptDisplayText.value, display, input.selectionStart, input.selectionEnd)
    if (displayedCard.value !== props.card && edit.text === direct.text && !option?.binding) {
      saveDirectPrompt(direct, edit.text, direct.mentions)
    } else editDirectPrompt(direct, edit.text, previousSelection, option?.binding)
    if (display !== edit.text) promptInput.value?.syncDisplay(edit.text, edit.selectionStart, edit.selectionEnd, input.selectionDirection)
    return
  }
  const cardId = props.card.id
  const { view, prefix } = promptProjection.value
  const authored = editScriptVideoPromptVoiceView(view, display, input.selectionStart, input.selectionEnd, previousSelection)
  const edit = completeImageMentions(view.source, authored.text, authored.selectionStart, authored.selectionEnd)
  const direction = input.selectionDirection
  const changed = edit.text !== view.source || displayedCard.value !== props.card
  lastEdit = { display, source: edit.text, changed: changed || lastEdit?.changed === true }
  // Save authored edits as usual. A save acknowledgement may normalize the
  // stored prompt, but should not replace the active textarea under its caret.
  if (changed) {
    promptDraft.value = updatePrompt(joinPrompt(prefix, edit.text), edit.text)
    if (edit.text !== view.source)
      recordPromptEdit({ kind: 'source', snapshot: promptSnapshot(view, previousSelection), expected: activePrompt.value.view.source })
  }
  else if (promptDraft.value?.id !== cardId) promptDraft.value = { ...props.card }
  const { view: updated, normalizedOffset: normalize } = activePrompt.value
  // Write the normalized display and selection together before Vue updates the native field.
  if (display !== updated.text) {
    promptInput.value?.syncDisplay(updated.text, updated.displayOffset(normalize(edit.selectionStart), authored.beforeCue),
      updated.displayOffset(normalize(edit.selectionEnd), authored.beforeCue), direction)
  }
}
const actionWarningId = useId()
const actionWarnings = computed(() => {
  const warnings: string[] = []
  if (!hasPromptBody.value) {
    warnings.push(props.card.finalPromptEdit ? '请输入最终视频提示词。' : '请输入视频提示词。')
  }
  if (props.card.manuallyAdded) return warnings
  if (!props.card.shots.length) warnings.push('请先添加镜头。')
  else if (overLimit.value) warnings.push(`镜头合计 ${totalDuration.value} 秒，超过单段 30 秒上限。`)
  else if (totalDuration.value <= 0) warnings.push('镜头总时长必须大于 0 秒。')
  if (props.card.promptNeedsSync)
    warnings.push('镜头已修改，视频提示词待同步。可让 AI 按当前分镜更新，也可到「视频提示词」手动修改。')
  return warnings
})
const advisoryWarnings = computed(() => [...new Set([
  ...analyzedPrompt.value.warnings.map(issue => issue.message),
  ...promptProjection.value.sceneProblems.map(scene => scene.candidateIds.length > 1
    ? `请选择「${scene.name}」的场景参考图。`
    : `缺少「${scene.name}」的场景参考图，可输入 @ 引用项目资产。`),
])])
const segmentCheckMessages = computed(() => {
  const planIssues = props.card.promptNeedsSync ? [] : props.card.assetPlan?.issues ?? []
  const shotNumber = new Map(props.card.shots.map((shot, index) => [shot.id, index + 1] as const))
  const imageChecks = planIssues.flatMap(issue => {
    const imageAssetId = missingShotImageId(issue)
    return imageAssetId ? [{ message: issue.message, imageAssetId,
      shotNumber: issue.shotId ? shotNumber.get(issue.shotId) : undefined }] : []
  })
  const detailedMessages = new Set([
    ...imageChecks.map(issue => issue.message), ...cardMaterialIssues.value,
    ...shotMaterialRows.value.flatMap(row => row.issues.map(({ issue }) => issue.message)),
    ...assetBindingRows.value.map(row => row.message),
  ])
  const otherPlanChecks = planIssues.filter(issue => !detailedMessages.has(issue.message))
    .map(issue => ({ message: issue.message, blocking: issue.code !== 'ASSET_PLAN_MISSING' && !props.recoveringVideoDelivery }))
  for (const issue of otherPlanChecks) detailedMessages.add(issue.message)
  if (planIssues.length) detailedMessages.add('请先处理本片段的素材问题。')
  if (assetBindingRows.value.length) {
    detailedMessages.add('请先确认本片段需要的参考素材。')
    detailedMessages.add('请先补齐本片段需要的参考素材。')
  }
  return mergeScriptVideoCheckMessages([
    ...imageChecks, ...otherPlanChecks,
    ...actionWarnings.value.filter(message => !detailedMessages.has(message)).map(message => ({ message, blocking: true })),
    ...[props.videoVoiceWarning, ...advisoryWarnings.value, ...finalPromptNotices.value]
      .flatMap(message => message && !detailedMessages.has(message) ? [{ message }] : []),
  ], props.assets)
})
const showLocateSegmentReference = computed(() => hasUnresolvedReferences.value && (!directFinalDelivery.value ||
  assetBindingRows.value.length > 0 || shotMaterialRows.value.some(row => row.issues.length)))
const hasSegmentCheckIssues = computed(() => !!(segmentCheckMessages.value.length || assetBindingRows.value.length ||
  shotMaterialRows.value.some(row => row.issues.length) || cardMaterialIssues.value.length || showLocateSegmentReference.value))
const segmentCheckIssueCount = computed(() => {
  const shotIssueCount = shotMaterialRows.value.reduce((sum, row) => sum + row.issues.length, 0)
  return segmentCheckMessages.value.length + assetBindingRows.value.length + shotIssueCount + cardMaterialIssues.value.length
})
const hasManualConflictPrompt = computed(() =>
  hasBindingConflicts.value ||
  shotMaterialRows.value.some(row => row.issues.some(item => item.issue.code === 'ASSET_PLAN_AMBIGUOUS')),
)
const hasSegmentChecks = computed(() => hasSegmentCheckIssues.value || shotMaterialRows.value.length > 0)
function promptMentionBoundIds(mentions: readonly { id: string; literal: boolean; explicit: boolean; usage: string }[], characters: ReadonlySet<string>) {
  return new Set(mentions
    .filter(hit => !hit.literal && characters.has(hit.id) || hit.explicit && hit.usage !== 'context')
    .map(hit => hit.id))
}

function preservedPromptAssetIds(nextCard: PreviewCard) {
  return new Set<string>([
    ...(nextCard.manualAssetIds ?? []),
    ...(nextCard.manualReferenceAssetIds ?? []),
    ...(nextCard.openingAssetIds ?? []),
    ...nextCard.shots.flatMap(shot => [...(shot.visualAssetIds ?? []), ...(shot.speakerAssetIds ?? [])]),
    ...(nextCard.assetBindingRequirements ?? []).flatMap(item => item.confirmed && item.assetId ? [item.assetId] : []),
  ])
}
// 删掉最后一个 @ 后，重开旧稿也要尊重这次取消。仍有其他引用或单独选定的素材不受影响。
function rememberRemovedAsset(next: PreviewCard, before: string, text: string) {
  if (!next.manuallyAdded || !omittedMarkers.size || before.length !== text.length + 1) return
  const pos = [...omittedMarkers].find(i => before[i] === '@' && before.slice(0, i) + before.slice(i + 1) === text)
  if (pos === undefined) return
  const hit = repeatedScriptVideoImageMentions(text, next, props.assets, assetContext.value, true).find(h => h.start === pos)
  if (!hit || preservedPromptAssetIds(next).has(hit.id)) return
  const edit = next.finalPromptEdit ?? { text, references: [] }
  const keys = resolveScriptVideoFinalPromptEdit(edit, props.assets).keys
  if (keys.has('image:' + hit.id) || keys.has('audio:' + hit.id)) return
  next.excludedAssetIds = [...new Set([...(next.excludedAssetIds ?? []), hit.id])]
}
function reconcilePromptAssetIds(
  previousCard: PreviewCard,
  nextCard: PreviewCard,
  nextBoundIds: ReadonlySet<string>,
) {
  const preservedIds = preservedPromptAssetIds(nextCard)
  const kept = previousCard.assetIds.filter(id => nextBoundIds.has(id) || preservedIds.has(id) || !sessionPromptAssetIds.has(id))
  const merged = [...new Set([...kept, ...nextBoundIds])]
  for (const id of nextBoundIds) {
    if (!previousCard.assetIds.includes(id)) sessionPromptAssetIds.add(id)
  }
  for (const id of [...sessionPromptAssetIds]) {
    if (!nextBoundIds.has(id)) sessionPromptAssetIds.delete(id)
  }
  return merged
}

function updatePrompt(prompt: string, editedBody?: string): PreviewCard {
  const { mentions, pendingReferenceIds } = analyzePrompt(prompt)
  pendingPromptReferenceIds.value = pendingReferenceIds
  const characters = new Set(props.assets.filter(asset => asset.kind === 'character' || asset.kind === 'creature').map(asset => asset.id))
  const assetIds = promptMentionBoundIds(mentions, characters)
  const replaced = replacePreviewPrompt(props.card, prompt, { before: savedPrompt.value.authoredMentions, after: mentions })
  const next: PreviewCard = {
    ...replaced,
    assetIds: reconcilePromptAssetIds(props.card, replaced, assetIds),
  }
  if (next.excludedAssetIds) {
    next.excludedAssetIds = next.excludedAssetIds.filter(id => !assetIds.has(id))
    if (!next.excludedAssetIds.length) delete next.excludedAssetIds
  }
  if (editedBody !== undefined) rememberRemovedAsset(next, promptProjection.value.view.source, editedBody)
  const checked = checkedPromptUpdate(next)
  emit('update', checked)
  return checked
}
function finishPromptEdit(text: string, blurred = false) {
  const direct = directFinalPrompt.value
  if (direct) {
    editDirectPrompt(direct, text)
    if (blurred) {
      focusedFinalCardId.value = undefined
      emit('update:editingPrompt', false)
    }
    return
  }
  const { view, prefix } = promptProjection.value
  const source = text === view.text ? view.source : lastEdit?.display === text ? lastEdit.source
    : editScriptVideoPromptVoiceView(view, text, text.length, text.length).text
  const edited = lastEdit?.changed === true
  if (blurred) {
    clearPromptEdit()
    if (props.finalPrompt) emit('update:editingPrompt', false)
  }
  const authoredPrompt = joinPrompt(prefix, source)
  if (blurred && displayedCard.value !== props.card && authoredPrompt === textareaText(displayedCard.value.prompt)) return
  const result = analyzePrompt(authoredPrompt)
  pendingPromptReferenceIds.value = result.pendingReferenceIds
  const saved = savedPrompt.value
  const savedText = textareaText(saved.normalizedText)
  const savedIncludesEdit = savedText === result.text || saved.view.source === view.source ||
    (!!result.text && savedText.endsWith('\n\n' + result.text))
  // Accept server normalization after editing only if the saved text contains this edit.
  const currentText = textareaText(props.card.prompt)
  const nextText = props.card.assetPlan || omittedMarkers.size ? authoredPrompt : result.text
  const prompt = blurred && nextText === joinPrompt(prefix, view.source) && (!edited || savedIncludesEdit) ? saved.normalizedText
    : nextText === currentText ? props.card.prompt : nextText
  const after = prompt === authoredPrompt ? result.mentions : analyzePrompt(textareaText(prompt)).mentions
  const characters = new Set(props.assets.filter(asset => asset.kind === 'character' || asset.kind === 'creature').map(asset => asset.id))
  const nextBoundIds = new Set([...promptMentionBoundIds(after, characters), ...result.assetIds])
  const replaced = replacePreviewPrompt(props.card, prompt, { before: savedPrompt.value.authoredMentions, after })
  const ids = reconcilePromptAssetIds(props.card, replaced, nextBoundIds)
  const sameIds = ids.length === props.card.assetIds.length && ids.every((id, index) => id === props.card.assetIds[index])
  if (prompt === props.card.prompt && sameIds) return
  emit('update', checkedPromptUpdate({
    ...replaced,
    assetIds: ids,
  }))
}
function checkedPromptUpdate(next: PreviewCard): PreviewCard {
  if (props.card.manuallyAdded) return { ...next, promptNeedsSync: false }
  if (!props.card.promptNeedsSync) return next
  if (!next.prompt.trim() || next.prompt.trim() === props.card.prompt.trim()) return { ...next, promptNeedsSync: true }
  const updated = { ...next, promptNeedsSync: false }
  return validatePreviewCards([updated], props.assets, assetContext.value).ok ? updated : { ...next, promptNeedsSync: true }
}
function applyRevision(card: PreviewCard) {
  emit('update', checkedPromptUpdate(card))
  tab.value = 'prompt'
}
function removeReference(id: PreviewAsset['id']) {
  if (bindingCandidatePreview.value?.asset.id === id) closeBindingCandidatePreview()
  const card = props.card
  const assetIdsBefore = new Set([...boundAssetIds.value, ...pendingPromptReferenceIds.value, id])
  let editedPrompt = card.finalPromptEdit
  if (editedPrompt) {
    const { parts, keys } = resolveScriptVideoFinalPromptEdit(editedPrompt, props.assets)
    const removed = new Set(['image:' + id, 'audio:' + id])
    if ([...removed].some(key => keys.has(key))) {
      assetIdsBefore.add(id)
      editedPrompt = {
        ...editedPrompt,
        text: parts.map(({ text, binding }, i) => binding && removed.has(binding.key)
          ? parts[i + 1]?.text.startsWith(binding.name) ? '' : binding.name
          : text).join(''),
        references: editedPrompt.references.filter(({ key }) => !removed.has(key)),
      }
    }
  }
  const current = { ...card, assetIds: [...assetIdsBefore], ...(editedPrompt && { finalPromptEdit: editedPrompt }) }
  pendingPromptReferenceIds.value = pendingPromptReferenceIds.value.filter(item => item !== id)
  const assetIds = current.assetIds.filter(item => item !== id)
  const next = rebindCardAssets(current, assetIds, props.assets, props.production)
  recordPromptEdit({ kind: 'reference', snapshot: referenceSnapshot(card), expected: referenceSnapshot(next), assetId: id })
  referencePanel.value?.focus({ preventScroll: true })
  emit('update', next)
}
function updateShots(shots: PreviewCard['shots']) {
  const duration = Number(
    shots
      .reduce((sum, shot) => sum + (Number(shot.duration) || 0), 0)
      .toFixed(2),
  )
  const next = {
    ...props.card,
    shots,
    duration: props.card.manuallyAdded && !shots.length ? props.card.duration : duration,
    promptNeedsSync: !props.card.manuallyAdded,
  }
  const { imageIds, speakerIds } = getPreviewMaterialUse(next, props.assets, assetContext.value)
  const excluded = new Set(next.excludedAssetIds)
  const used = [...imageIds, ...speakerIds].filter(id => !excluded.has(id))
  emit('update', { ...next, assetIds: [...new Set([...next.assetIds, ...used])] })
}
function updateShot(
  index: number,
  field: 'duration' | 'camera' | 'action' | 'dialogue',
  value: string,
) {
  const shots = props.card.shots.map((shot, i) => {
    if (i !== index) return shot
    if (field === 'duration') {
      const seconds = Number(value)
      return { ...shot, duration: Number.isFinite(seconds) ? Math.max(0.1, Math.min(30, seconds)) : 0.1 }
    }
    if (shot[field] === value) return shot
    const next = { ...shot, [field]: value }
    if (field === 'dialogue') delete next.speakerAssetIds
    else if (field === 'action') delete next.visualAssetIds
    return next
  })
  updateShots(shots)
}
function addShot() {
  editingShots.value = true
  updateShots([
    ...props.card.shots,
    {
      id: `shot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      duration: 1,
      camera: '',
      action: '',
      dialogue: '',
    },
  ])
}
function removeShot(index: number) {
  updateShots(props.card.shots.filter((_, i) => i !== index))
}
</script>

<style scoped>
.sv-prompt-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
  flex: none;
}
.sv-prompt-actions button {
  display: flex;
  align-items: center;
  min-height: 24px;
  padding: 2px 6px;
  gap: 4px;
  color: var(--accent-text);
}
.sv-find-trigger {
  position: relative;
}
.sv-find-trigger.active {
  background: var(--accent-bg);
}
.sv-find-badge {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning, #d97706);
  flex: none;
}
.sv-editor {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  color: var(--text-0);
  background: var(--surface-raised, var(--surface-1));
}
.sv-head {
  display: flex;
  align-items: center;
  flex: none;
  gap: 10px;
  padding: 6px 28px;
}
.sv-head .sv-reference-jump { display: none; }
.sv-eyebrow {
  color: var(--text-3);
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}
.sv-eyebrow span {
  margin: 0 3px;
}
h2,
h3,
p {
  margin: 0;
}
.sv-head h2 {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 17px;
  letter-spacing: 0.01em;
}
h3 {
  font-size: 14px;
}
p {
  line-height: 1.6;
}
.sv-meta {
  display: flex;
  gap: 5px;
  flex: none;
  align-items: center;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-2);
}
.sv-error,
.sv-duration-note.error {
  color: var(--danger, #d66b60);
}
.sv-command-bar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 10px;
  padding: 0 22px;
  border-bottom: 1px solid var(--border);
}
.sv-tabs {
  display: flex;
  min-width: 0;
  overflow-x: auto;
  gap: 9px;
}
.sv-tabs button {
  flex: none;
  padding: 3px 1px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--text-2);
  font: inherit;
  font-size: 12px;
  line-height: 1.45;
  cursor: pointer;
}
.sv-tabs button.active {
  color: var(--accent-text, var(--accent));
  border-color: var(--accent);
  font-weight: 650;
}
.sv-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 28px 16px;
}
.sv-body-prompt {
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  overflow: clip;
  padding-block: 5px;
}
.sv-body-prompt :deep(.mention-textarea) {
  grid-area: 1 / 1;
}
.sv-prompt-tools {
  display: flex;
  flex: 1 1 min(100%, 390px);
  min-width: 0;
  align-items: center;
  justify-content: flex-end;
  gap: 4px 8px;
  padding-block: 2px;
}
.sv-prompt-guide {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-2);
  font-size: 11px;
}
.sv-body-preview {
  display: flex;
  overflow: hidden;
  padding-block: 14px;
}
.sv-section-head {
  display: flex;
  justify-content: space-between;
  align-items: start;
  gap: 12px;
  margin-bottom: 13px;
}
.sv-section-head p {
  margin-top: 5px;
  color: var(--text-3);
  font-size: 12px;
}
.sv-caption {
  color: var(--text-3);
  font-size: 11px;
  white-space: nowrap;
}
.sv-editor :deep(.sv-prompt-input) {
  box-sizing: border-box;
  width: 100%;
  min-height: 0;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-1, var(--bg-2));
  color: var(--text-0);
  font: inherit;
  font-size: 13px;
  line-height: 1.8;
  /* Share glyph spacing between the textarea and its highlighted mirror. */
  letter-spacing: normal;
}
.sv-editor :deep(.mention-input.sv-prompt-input) {
  background: transparent;
  color: transparent;
}
.sv-editor :deep(.mention-backdrop.sv-prompt-input) {
  border-color: transparent;
  background: transparent;
}
.sv-segment-checks {
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.sv-segment-checks > summary { padding: 5px 0; color: var(--text-0); font-weight: 650; cursor: pointer; }
.sv-check-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--action-danger, var(--error, #f88787)) 16%, transparent);
  color: var(--action-danger, var(--error, #f88787));
  font-size: 10px;
  font-weight: 650;
  vertical-align: middle;
}
.sv-reference-add-toggle {
  min-height: 22px;
  padding: 1px 7px;
  font-size: 11px;
}
.sv-reference-picker {
  display: grid;
  gap: 6px;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-2));
}
.sv-reference-picker-search {
  width: 100%;
  box-sizing: border-box;
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-1, var(--surface-raised));
  color: var(--text-0);
  font-size: 12px;
}
.sv-reference-picker-list {
  display: grid;
  gap: 3px;
  max-height: 196px;
  overflow-y: auto;
}
.sv-reference-picker-option {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text-0);
  text-align: left;
  cursor: pointer;
}
.sv-reference-picker-option:hover,
.sv-reference-picker-option:focus-visible {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
.sv-reference-picker-copy {
  display: grid;
  min-width: 0;
  gap: 1px;
}
.sv-reference-picker-copy strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--mention-color, var(--text-0));
  font-size: 12px;
  font-weight: 550;
}
.sv-reference-picker-copy small {
  color: var(--text-2);
  font-size: 11px;
}
.sv-reference-conflict-tip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid color-mix(in srgb, var(--warning, #d97706) 45%, transparent);
  border-radius: var(--vp-corner-radius, 7px);
  background: color-mix(in srgb, var(--warning, #d97706) 10%, transparent);
  color: var(--text-0);
  font-size: 11px;
  line-height: 1.5;
}
.sv-segment-checks[data-has-issues] {
  border-color: color-mix(in srgb, var(--action-danger, var(--error, #f88787)) 55%, transparent);
}
.sv-segment-checks[data-has-issues] > summary { color: var(--action-danger, var(--error, #f88787)); }
.sv-segment-checks > :not(summary) { margin-bottom: 6px; }
.sv-check-messages {
  margin-top: 0;
  padding-inline-start: 16px;
  color: var(--warning, #b77429);
  line-height: 1.55;
}
.sv-check-messages li + li { margin-top: 4px; }
.sv-check-actions,
.sv-asset-binding-options {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.sv-asset-bindings {
  padding: 0 6px;
  border: 1px solid var(--border-strong, var(--border));
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-1, var(--bg-2));
  overflow-wrap: anywhere;
}
.sv-asset-bindings > summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.sv-asset-bindings h3 {
  display: inline;
  color: var(--warning, #b77429);
  font-size: inherit;
}
.sv-asset-bindings ul {
  margin: 0 0 6px;
  padding: 0;
  list-style: none;
}
.sv-asset-bindings li {
  display: grid;
  gap: 4px;
  font-size: 12px;
}
.sv-asset-bindings li + li {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.sv-asset-bindings p {
  margin: 0;
}
.sv-asset-binding-source,
.sv-asset-bindings small {
  color: var(--text-2);
  font-weight: 400;
}
.sv-asset-binding-options button {
  max-width: 100%;
  text-align: left;
  white-space: normal;
  color: var(--mention-color, var(--text-0));
}
.sv-asset-binding-options button[aria-pressed='true'] {
  border-color: var(--mention-color, var(--accent));
  background: var(--mention-background, var(--accent-bg));
  color: var(--mention-color, var(--text-0));
}
.sv-binding-select-label {
  color: var(--mention-color, var(--text-0));
}
.sv-asset-binding-options small {
  margin-inline-start: 4px;
}
.sv-binding-candidate-preview {
  position: fixed;
  z-index: var(--z-tooltip, 1200);
  box-sizing: border-box;
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  gap: 6px;
  margin: 0;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised);
  color: var(--text-1);
  box-shadow: var(--shadow-lg);
  pointer-events: none;
}
.sv-binding-candidate-preview img {
  width: 100%;
  height: 100%;
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--bg-2);
  object-fit: contain;
}
.sv-binding-candidate-preview span { place-self: center; }
.sv-binding-candidate-preview figcaption {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 18px;
}
.sv-asset-binding-other {
  max-width: 360px;
  color: var(--text-2);
}
.sv-asset-binding-other summary {
  cursor: pointer;
}
.sv-asset-binding-other[open] summary {
  margin-bottom: 5px;
}
.sv-reference-panel {
  display: grid;
  align-content: start;
  min-width: 0;
  gap: 5px;
  color: var(--text-0);
}
.sv-reference-panel:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.sv-reference-panel-inline {
  min-height: 0;
  max-height: min(35dvh, 300px);
  padding: 0 28px 8px;
  overflow-y: auto;
}
.sv-reference-head {
  display: flex;
  align-items: center;
  gap: 5px;
}
.sv-reference-head h3 { flex: 1; min-width: 0; font-size: 13px; }
.sv-reference-panel .sv-empty { margin: 0; padding: 4px 0; }
.sv-reference-panel .sv-style { margin: 0; }
.sv-reference-more,
.sv-reference-uploads .sv-button {
  min-height: 24px;
  padding: 2px 5px;
  font-size: 11px;
}
.sv-reference-more { justify-self: start; }
.sv-reference-uploads { display: flex; flex-wrap: wrap; gap: 5px; }
.sv-assets {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 8px;
}
.sv-asset {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 6px 7px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-1, var(--bg-2));
  color: var(--text-1);
}
.sv-asset.selected {
  border-color: color-mix(in srgb, var(--accent) 34%, var(--border));
}
.sv-asset.selected.is-missing-media {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--warning) 55%, var(--border));
}
.sv-reference-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
.sv-reference-thumb,
.sv-reference-view,
.sv-reference-remove {
  display: flex;
  align-items: center;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.sv-reference-thumb {
  position: relative;
  flex: none;
  border-radius: var(--vp-corner-radius, 7px);
}
.sv-reference-thumb:focus-visible,
.sv-reference-view:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--vp-corner-radius, 7px);
}
.sv-thumb-preview-badge {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  border-radius: var(--vp-corner-radius, 7px);
  background: rgba(8, 12, 18, 0.58);
  color: #fff;
  opacity: 0;
  transition: opacity 0.14s ease;
  pointer-events: none;
}
.sv-reference-thumb:is(:hover, :focus-visible) .sv-thumb-preview-badge {
  opacity: 1;
}
.sv-reference-view {
  flex: 1;
  gap: 6px;
  min-width: 0;
  font-family: inherit;
}
.sv-reference-view:disabled {
  cursor: default;
}
.sv-reference-view:not(:disabled):hover strong {
  color: var(--accent-text, var(--text-0));
  text-decoration: underline;
}
.sv-reference-remove {
  flex: none;
  width: 22px;
  height: 26px;
  justify-content: center;
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--accent-text, var(--accent));
}
.sv-reference-remove:is(:hover, :focus-visible) {
  color: var(--action-danger, var(--error));
  background: var(--action-danger-bg, var(--error-bg));
}
.sv-thumb {
  display: grid;
  place-items: center;
  overflow: hidden;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--bg-2);
  color: var(--text-2);
}
.sv-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.sv-thumb-black-video {
  background: #0d0e11;
  color: rgba(255, 255, 255, 0.8);
}
.sv-asset-copy {
  flex: 1;
  min-width: 0;
}
.sv-asset-copy strong,
.sv-asset-copy small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-asset-copy strong {
  color: var(--text-0);
  font-size: 11px;
  line-height: 1.25;
}
.sv-asset-copy small {
  color: var(--text-2);
  font-size: 10px;
  font-weight: 500;
  line-height: 1.25;
  margin-top: 2px;
}
.sv-asset-copy small.is-generating {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent-text, var(--accent));
}
.sv-asset-copy small.is-missing-media {
  color: var(--warning);
}
.sv-reference-dialog {
  width: min(900px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 0;
  border: 1px solid var(--border-strong, var(--border));
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised, var(--bg-1));
  color: var(--text-0);
  box-shadow: var(--shadow-lg);
}
.sv-reference-dialog::backdrop {
  background: var(--scrim, #000a);
}
.sv-reference-dialog-content {
  display: grid;
  gap: 12px;
  padding: 16px;
}
.sv-reference-dialog-content header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.sv-reference-dialog-content header h3 {
  min-width: 0;
  overflow-wrap: anywhere;
}
.sv-reference-dialog-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.sv-reference-dialog-content :is(img, video) {
  display: block;
  width: 100%;
  max-height: min(75dvh, calc(100dvh - 128px));
  object-fit: contain;
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--bg-0);
}
.sv-specs {
  margin-bottom: 16px;
  padding: 11px 14px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
}
.sv-specs summary {
  color: var(--text-1);
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}
.sv-specs[open] summary { margin-bottom: 12px; }
.sv-specs h4 { margin: 13px 0 6px; font-size: 12px; }
.sv-specs p, .sv-facts dd, .sv-continuity-line p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.65;
}
.sv-shot-materials {
  margin: 0;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--text-2);
  font-size: 12px;
}
.sv-shot-materials > summary,
.sv-asset-bindings > summary {
  padding: 5px 0;
  color: var(--text-1);
  font-size: 11px;
  cursor: pointer;
}
.sv-shot-materials ol {
  display: grid;
  gap: 9px;
  list-style: none;
  margin: 0 0 6px;
  padding: 0;
}
.sv-shot-materials li {
  display: grid;
  gap: 3px;
  overflow-wrap: anywhere;
}
.sv-shot-materials strong {
  color: var(--text-1);
}
.sv-shot-material-scope {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 5px;
}
.sv-shot-material-issue {
  color: var(--warning);
}
.sv-legacy-note {
  margin: 0 0 16px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--warning, #b77429);
  font-size: 12px;
}
.sv-shot-tools, .sv-shot-tools > div { display: flex; align-items: center; gap: 8px; }
.sv-shot-tools button { flex: none; }
.sv-facts { margin: 0; }
.sv-facts > div {
  display: grid;
  grid-template-columns: 6em minmax(0, 1fr);
  gap: 8px;
  padding: 4px 0;
}
.sv-facts dt, .sv-continuity-line strong {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
  line-height: 1.75;
}
.sv-facts dd { margin: 0; }
.sv-card-facts { margin: 12px 0 20px; }
.sv-continuity-line { border-left: 2px solid var(--accent); padding: 1px 12px; }
.sv-continuity-line p { margin: 3px 0 0; }
.sv-ending { margin-top: 16px; }
.sv-table-wrap { min-width: 0; overflow-x: auto; border: 1px solid var(--border); border-radius: var(--vp-corner-radius, 7px); }
.sv-shot-table, .sv-voices { width: 100%; border-spacing: 0; table-layout: fixed; text-align: left; }
.sv-shot-table { min-width: 580px; }
.sv-shot-mobile-label { display: none; }
.sv-voices { min-width: 360px; }
.sv-shot-table th, .sv-shot-table td, .sv-voices th, .sv-voices td {
  padding: 9px 7px;
  font-size: 12px;
  line-height: 1.65;
  font-weight: 400;
  vertical-align: top;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  border-bottom: 1px solid var(--border);
  border-right: 1px solid var(--border);
}
.sv-table-wrap thead th { background: var(--surface-1, var(--bg-2)); color: var(--text-2); font-weight: 600; }
.sv-table-wrap tr > :last-child { border-right: 0; }
.sv-table-wrap tbody tr:last-child > * { border-bottom: 0; }
.sv-col-number { width: 44px; }
.sv-col-time { width: 66px; }
.sv-col-camera { width: 22%; }
.sv-col-action { width: 37%; }
.sv-voices th:first-child { width: 17%; }
.sv-shot-number { color: var(--accent-text, var(--accent)); font-variant-numeric: tabular-nums; font-weight: 600; }
.sv-shot-table textarea, .sv-duration input {
  box-sizing: border-box;
  width: 100%;
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised, var(--bg-2));
  color: var(--text-0);
  font: inherit;
  line-height: 1.5;
}
.sv-shot-table textarea { resize: vertical; min-height: 58px; }
.sv-duration { color: var(--text-2); }
.sv-duration input { width: 100%; }
.sv-remove {
  display: block;
  margin-top: 5px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--text-3);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.sv-remove:hover { color: var(--danger); }
.sv-duration-note {
  margin-top: 12px;
  color: var(--text-3);
  font-size: 12px;
}
.sv-empty {
  padding: 18px 0;
  color: var(--text-3);
  font-size: 12px;
}
.sv-player {
  flex: 1;
  min-width: 0;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  overflow: hidden;
}
.sv-player video {
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  object-fit: contain;
  background: var(--bg-2);
}
.sv-frame {
  position: relative;
  display: flex;
  min-height: 260px;
  overflow: hidden;
  flex-direction: column;
  justify-content: center;
  padding: 20px 24px;
  border-radius: var(--vp-corner-radius, 7px);
  background: linear-gradient(135deg, #20383d, #111c27);
  color: #ecf5f3;
}
.sv-frame-image,
.sv-frame-overlay {
  position: absolute;
  inset: 0;
}
.sv-frame-image {
  opacity: 0.82;
}
.sv-frame-image :deep(.preview-uploaded) {
  object-fit: cover;
}
.sv-frame-overlay {
  background:
    linear-gradient(90deg, rgba(6, 16, 25, 0.86), rgba(6, 16, 25, 0.52)),
    linear-gradient(0deg, rgba(6, 16, 25, 0.62), transparent);
}
.sv-frame > :not(.sv-frame-image):not(.sv-frame-overlay):not(.sv-frame-index) {
  position: relative;
  z-index: 1;
}
.sv-frame .sv-frame-index {
  position: absolute;
}
.sv-frame-index {
  position: absolute;
  top: 13px;
  right: 14px;
  opacity: 0.65;
  font:
    11px ui-monospace,
    monospace;
}
.sv-frame-label {
  color: #a9d7cc;
  font-size: 11px;
}
.sv-frame p {
  max-width: 580px;
  margin-top: 8px;
  font-size: 14px;
}
.sv-frame small {
  margin-top: 8px;
  color: #c1d4d1;
}
.sv-dots {
  display: flex;
  justify-content: center;
  gap: 6px;
  margin-top: 11px;
}
.sv-dots button {
  width: 6px;
  height: 6px;
  padding: 0;
  border: 0;
  border-radius: 99px;
  background: var(--border);
  cursor: pointer;
}
.sv-dots button.active {
  width: 16px;
  background: var(--accent);
}
.sv-footer {
  padding: 4px 28px;
  border-top: 1px solid var(--border);
}
.sv-video-draft-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin: 4px 0 8px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--accent, #60a5fa) 42%, var(--border));
  border-radius: var(--vp-corner-radius, 7px);
  background: color-mix(in srgb, var(--accent, #60a5fa) 10%, transparent);
  color: var(--text);
  font-size: 12px;
  line-height: 1.5;
}
.sv-video-draft-copy {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  min-width: 0;
}
.sv-video-draft-copy strong { color: var(--accent, #60a5fa); }
.sv-draft-open-link {
  flex-shrink: 0;
  text-decoration: none;
}
.sv-video-failure {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  max-height: 96px;
  overflow: auto;
  margin: 4px 0 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--text);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.sv-video-failure strong { color: var(--danger, #f88787); }
.sv-footer-actions .sv-button { min-height: 30px; padding-block: 4px; }
.sv-footer-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.sv-footer-secondary {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.sv-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 7px 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.sv-quiet {
  background: transparent;
  color: var(--text-1);
}
.sv-button:hover:not(:disabled) {
  border-color: var(--accent);
}
.sv-primary {
  display: flex;
  gap: 16px;
  align-items: center;
  border-color: var(--accent);
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 650;
}
.sv-button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.sv-editor button:focus-visible,
.sv-editor input:focus-visible,
.sv-editor textarea:focus-visible,
.sv-editor :deep(textarea:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (max-width: 850px) {
  .sv-editor {
    height: auto;
  }
  .sv-body {
    flex: none;
    max-height: none;
    overflow: visible;
  }
  .sv-body-prompt :deep(.mention-textarea) {
    min-height: clamp(220px, 50dvh, 420px);
  }
  .sv-player video {
    height: auto;
    max-height: 68dvh;
  }
  .sv-tabs,
  .sv-table-wrap {
    overscroll-behavior-x: contain;
  }
}
@media (max-width: 850px), (max-width: 960px) and (max-height: 500px) and (pointer: coarse) {
  .sv-head { flex-wrap: wrap; gap: 4px 8px; }
  .sv-head .sv-reference-jump { display: inline-flex; }
}
@media (max-width: 650px) {
  .sv-head,
  .sv-command-bar,
  .sv-body {
    padding-inline: 12px;
  }
  .sv-head h2 { flex-basis: 55%; font-size: 16px; }
  .sv-body h3 { font-size: 12px; }
  .sv-head > div {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .sv-meta {
    flex-wrap: wrap;
    gap: 5px 8px;
    font-size: 11px;
  }
  .sv-tabs {
    gap: 12px;
  }
  .sv-tabs button,
  .sv-button {
    min-height: 32px;
    font-size: 11px;
  }
  .sv-button { padding: 4px 6px; gap: 4px; }
  .sv-button > svg { flex: none; width: 12px; }
  .sv-section-head {
    align-items: flex-start;
    flex-wrap: wrap;
    gap: 5px 8px;
    margin-bottom: 8px;
  }
  .sv-section-head p { margin-top: 3px; font-size: 11px; }
  .sv-prompt-tools { flex-basis: 100%; flex-wrap: wrap; justify-content: space-between; }
  .sv-prompt-guide { overflow: visible; white-space: normal; }
  .sv-prompt-actions { max-width: 100%; flex-wrap: wrap; }
  .sv-prompt-actions button,
  .sv-reference-uploads .sv-button { min-height: 32px; }
  .sv-editor :deep(.sv-prompt-input) {
    font-size: 14px;
    line-height: 1.65;
    padding: 10px;
  }
  .sv-shot-table textarea,
  .sv-duration input {
    font-size: 14px;
  }
  .sv-shot-table-wrap {
    border: 0;
    overflow: visible;
  }
  .sv-shot-table {
    position: relative;
    display: block;
    min-width: 0;
  }
  .sv-shot-table colgroup { display: none; }
  .sv-shot-table thead {
    position: absolute;
    inset: 0 auto auto 0;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .sv-shot-table tbody {
    display: grid;
    gap: 8px;
  }
  .sv-shot-table tbody tr {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    padding: 10px;
    border: 1px solid var(--border);
    border-radius: var(--vp-corner-radius, 7px);
  }
  .sv-shot-table tbody :is(th, td) {
    padding: 0;
    border: 0;
    font-size: 13px;
  }
  .sv-shot-table td:nth-child(n + 3) {
    display: block;
    grid-column: 1 / -1;
    min-width: 0;
  }
  .sv-shot-mobile-label {
    display: block;
    margin-bottom: 3px;
    color: var(--text-2);
    font-weight: 650;
  }
  .sv-duration input {
    width: 5em;
  }
  .sv-remove {
    min-height: 36px;
  }
  .sv-voices {
    min-width: 0;
  }
  .sv-facts > div {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }
  .sv-footer {
    padding: 5px 12px;
  }
  .sv-footer-actions {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    align-items: stretch;
    gap: 5px;
  }
  .sv-footer-secondary { display: contents; }
  .sv-footer-actions .sv-button { justify-content: center; min-height: 34px; text-align: center; }
  .sv-footer-actions .sv-button > svg { display: none; }
  .sv-reference-dialog {
    width: calc(100% - 16px);
    max-height: calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  }
}
@media (max-width: 360px) {
  .sv-footer-actions { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.sv-prompt-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 220px;
  height: 100%;
  color: var(--text-2);
  font-size: 13px;
}
.sv-final-prompt-dialog {
  box-sizing: border-box;
  width: 80vw;
  max-width: 80vw;
  height: 80dvh;
  max-height: 80dvh;
  padding: 0;
  margin: auto;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  border-radius: var(--vp-corner-radius, 10px);
  background: var(--surface-raised);
  color: var(--text-0);
}
@media (max-width: 720px) {
  .sv-final-prompt-dialog {
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    height: auto;
    max-height: calc(100dvh - 28px);
    margin: auto;
  }
}
.sv-final-prompt-dialog::backdrop {
  background: rgb(0 0 0 / 56%);
}
.sv-final-prompt-dialog-content {
  display: flex;
  flex-direction: column;
  height: 100%;
  max-height: 100%;
}
.sv-final-prompt-dialog-content > header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--border);
}
.sv-final-prompt-dialog-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.sv-final-prompt-dialog-heading h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}
.sv-final-prompt-mode-tag {
  padding: 2px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 11px;
}
.sv-final-prompt-dialog-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.sv-final-prompt-dialog-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px 20px;
  overflow: auto;
  min-height: 0;
}
.sv-final-prompt-dialog-hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-3);
}
.sv-final-prompt-dialog-text {
  margin: 0;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
  color: var(--text-0);
  font: 12.5px/1.85 var(--font-body, inherit);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
.sv-final-prompt-token {
  border-radius: 4px;
  font-weight: 600;
  color: var(--mention-color, var(--accent-text));
  background: var(--mention-background, var(--accent-bg));
}
.sv-final-prompt-token--interactive {
  cursor: pointer;
}
.sv-final-prompt-token--interactive:is(:hover, :focus-visible) {
  outline: 1px solid var(--mention-color, var(--accent));
  outline-offset: 1px;
}
.sv-final-prompt-hover-preview {
  position: fixed;
  z-index: 30;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 8px);
  background: var(--surface-panel, var(--bg-1));
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42);
  color: var(--text-0);
}
.sv-final-prompt-hover-image,
.sv-final-prompt-hover-video {
  display: block;
  width: 100%;
  height: 148px;
  border-radius: 5px;
  background: #0d0e11;
  object-fit: contain;
}
.sv-final-prompt-hover-label {
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-final-prompt-hover-preview--audio audio {
  width: 100%;
  height: 32px;
}
.sv-system-reference-excluded {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: 1px dashed var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  font-size: 11.5px;
  color: var(--text-3);
}
.sv-system-reference-restore {
  border: 0;
  padding: 2px 6px;
  border-radius: 4px;
  background: transparent;
  color: var(--accent-text, var(--accent));
  font: inherit;
  cursor: pointer;
}
.sv-system-reference-restore:hover:not(:disabled) {
  background: var(--accent-bg);
}
.sv-system-reference-restore:disabled {
  opacity: 0.5;
  cursor: default;
}
.sv-final-prompt-dialog-notes {
  display: grid;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning, #d99b26) 40%, var(--border));
  border-radius: var(--vp-corner-radius, 7px);
  background: color-mix(in srgb, var(--warning, #d99b26) 10%, transparent);
  color: var(--text-1);
  font-size: 12px;
}
.sv-final-prompt-dialog-notes p { margin: 0; }
.sv-final-prompt-dialog-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--danger, #e05252) 40%, var(--border));
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--danger, #e05252);
  font-size: 12px;
}
.sv-final-prompt-dialog-error p { margin: 0; }
</style>
