<template>
  <div class="settings-page">
    <div class="settings-layout">
      <aside class="settings-nav">
        <div class="nav-group">
          <div class="nav-group-label">{{ t('settings.groupBase') }}</div>
          <button v-for="nt in baseTabs" :key="nt.id" :class="['nav-item', { active: tab === nt.id }]" @click="tab = nt.id">
            <component :is="nt.icon" :size="14" />
            <span>{{ nt.label }}</span>
            <span v-if="nt.id === 'tasks-board' && activeTasksBadge > 0" class="nav-live-badge">{{ activeTasksBadge }}</span>
          </button>
        </div>
      </aside>

      <div class="settings-content">

        <!-- ===== 通用 ===== -->
        <div v-if="tab === 'tasks-board'" class="settings-scroll"><ActiveTasksBoardPanel @active-count="activeTasksBadge = $event" /></div>
        <div v-else-if="tab === 'calls'" class="settings-scroll"><ApiCallLogPanel /></div>
        <div v-else-if="tab === 'groups' && canPublishUpdates" class="settings-scroll"><UserGroupSettings /></div>
        <div v-else-if="tab === 'release-notes' && canPublishUpdates" class="settings-scroll"><ReleaseNotesSettings /></div>
        <div v-else-if="tab === 'general'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.general.title') }}</h2>
            <p class="settings-desc">{{ t('settings.general.desc') }}</p>
          </div>
          <LocalRuntimeSettings />
          <!-- 外观主题 -->
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.general.appearance') }}</span>
                <div class="svc-group-sub">{{ t('settings.general.appearanceSub') }}</div>
              </div>
            </div>
            <div class="config-row">
              <div class="provider-badge" style="background:var(--accent-bg);color:var(--accent)"><SunMoon :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.general.appearanceLabel') }}</span></div>
                <div class="config-sub">{{ t('settings.general.appearanceNote') }}</div>
              </div>
              <div class="lang-picker">
                <button
                  v-for="o in themeOptions"
                  :key="o.value"
                  type="button"
                  :class="['lang-option', { on: themeMode === o.value }]"
                  @click="setThemeMode(o.value)"
                >{{ o.label }}</button>
              </div>
            </div>
          </section>
          <!-- 视频生成省费 -->
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.general.blackVideoTitle') }}</span>
                <div class="svc-group-sub">{{ t('settings.general.blackVideoSub') }}</div>
              </div>
            </div>
            <div class="config-row">
              <div class="provider-badge" style="background:var(--accent-bg);color:var(--accent)"><Film :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.general.blackVideoLabel') }}</span></div>
                <div class="config-sub">{{ t('settings.general.blackVideoNote') }}</div>
              </div>
              <label class="config-switch">
                <input
                  type="checkbox"
                  class="sr-only"
                  :aria-label="t('settings.general.blackVideoLabel')"
                  :checked="blackVideoOver10s"
                  :disabled="blackVideoLoading || blackVideoSaving || !blackVideoLoaded"
                  @change="toggleBlackVideoOver10s($event.target.checked)"
                >
                <span class="switch" :class="{ on: blackVideoOver10s }"></span>
              </label>
            </div>
            <div v-if="blackVideoError" class="config-row" role="alert">
              <span class="field-hint">{{ blackVideoError }}</span>
              <button v-if="!blackVideoLoaded" type="button" class="btn btn-ghost btn-sm ml-auto" :disabled="blackVideoLoading" @click="loadBlackVideoOver10s">{{ t('settings.promptMode.retry') }}</button>
            </div>
          </section>
        </div>

        <!-- ===== AI 服务配置 ===== -->
        <div v-if="tab === 'ai'" class="settings-scroll">
          <section class="card setup-panel">
            <div class="setup-panel-head compact">
              <div>
                <div class="setup-title">{{ t('settings.ai.manualTitle') }}</div>
                <div class="setup-desc">{{ t('settings.ai.manualDesc') }}</div>
              </div>
            </div>
            <div class="template-row">
              <button
                v-for="st in serviceTypes"
                :key="st.type"
                class="template-type-chip"
                @click="startAddCfg(st.type)"
              >
                {{ st.label }}
              </button>
            </div>
          </section>
          <div class="sections">
            <section v-for="st in serviceTypes" :key="st.type" class="card svc-group">
              <div class="svc-group-head">
                <div class="svc-group-heading">
                  <span class="svc-group-title">{{ st.label }}</span>
                  <div class="svc-group-sub">{{ serviceMeta[st.type].desc }}</div>
                </div>
                <span v-if="countActive(st.type)" class="tag tag-accent">{{ t('settings.ai.activeCount', { n: countActive(st.type) }) }}</span>
                <button v-if="st.type === 'image'" class="btn btn-ghost btn-sm ml-auto" :disabled="syncingImages" @click="syncCanvasImages">
                  {{ syncingImages ? '正在同步模型…' : '同步即梦和 LibTV' }}
                </button>
                <button class="btn btn-ghost btn-sm" :class="{ 'ml-auto': st.type !== 'image' }" @click="startAddCfg(st.type)"><Plus :size="13" /> {{ t('common.add') }}</button>
              </div>
              <div class="global-default-picker">
                <label class="field-label" :for="`global-default-${st.type}`">{{ t('settings.ai.globalDefault') }}</label>
                <BaseSelect :input-id="`global-default-${st.type}`" :model-value="defaultModelKey(st.type)" :options="globalDefaultOptions(st.type)"
                  :placeholder="t('settings.ai.noGlobalDefault')" :disabled="defaultSaving || !globalDefaultOptions(st.type).length"
                  :aria-label="`${st.label} ${t('settings.ai.globalDefault')}`" searchable @update:model-value="setDefaultModel(st.type, $event)" />
                <span v-if="!globalDefaultOptions(st.type).length" class="field-hint">{{ t('settings.ai.noEligibleModels') }}</span>
              </div>
              <div v-for="c in byType(st.type)" :key="c.id" class="config-row">
                <div class="provider-badge" :class="{ 'has-icon': !!providerIconUrl(c.provider) }" :data-provider="c.provider">
                  <img v-if="providerIconUrl(c.provider)" class="provider-badge-icon" :src="providerIconUrl(c.provider)" alt="" loading="lazy" decoding="async" />
                  <template v-else>{{ c.provider === 'jimeng' || c.provider === 'jimeng-image' ? '即' : c.provider.slice(0, 1).toUpperCase() }}</template>
                </div>
                <div class="config-main">
                  <div class="config-line">
                    <span class="config-name">{{ c.name || `${c.provider}-${c.service_type}` }}</span>
                    <span v-if="isCanvasImage(c.provider)" class="tag tag-accent">显示 {{ c.model.length }} / {{ Object.keys(c.image_model_labels || {}).length }}</span>
                    <span v-else-if="isServerVideoCli(c.provider) || c.provider === 'updream'" class="tag tag-accent">{{ t('settings.jimeng.cli') }}</span>
                    <span v-else :class="['tag', c.api_key || c.has_secret_key || c.provider === 'comfyui' ? 'tag-success' : 'tag-error']">{{ c.provider === 'comfyui' ? t('settings.comfyui.localService') : c.api_key || c.has_secret_key ? t('settings.ai.hasKey') : t('settings.ai.noKey') }}</span>
                    <span v-if="!c.is_active" class="tag">{{ t('settings.common.disabled') }}</span>
                    <span v-if="c.can_manage === false" class="tag" title="该服务由管理员跨分组共享，仅管理员可修改或删除">跨组共享</span>
                    <template v-if="showCfgGroupTags">
                      <span v-for="gLabel in cfgGroupLabels(c)" :key="gLabel" class="tag cfg-group-tag">{{ gLabel }}</span>
                      <span v-if="!cfgGroupLabels(c).length && isGroupAdmin" class="tag cfg-group-tag-empty">未分组（仅管理员可见）</span>
                    </template>
                  </div>
                  <div class="config-models">
                    <span
                      v-for="m in c.model" :key="m"
                      :class="['cfg-model-chip mono', { 'is-default': isDefaultModel(st.type, c, m) }]"
                    >
                      <template v-if="isDefaultModel(st.type, c, m)">
                        <Star :size="9" class="cfg-model-star" />
                        <span>{{ t('settings.ai.globalDefault') }}</span>
                      </template>
                      {{ c.image_model_labels?.[m] || modelLabel(m) }}
                    </span>
                  </div>
                  <div v-if="isCanvasImage(c.provider)" class="config-sub">
                    {{ c.image_source_active === false ? '关联账号已停用，请先在视频服务中启用' : '点击铅笔选择生图时显示的模型' }}
                  </div>
                  <div v-else-if="c.provider === 'updream'" class="config-sub truncate">{{ t('settings.updream.description') }}</div>
                  <div v-else class="config-sub truncate" :class="{ mono: !isServerVideoCli(c.provider) }">{{ c.provider === 'jimeng' ? t('settings.jimeng.billing') : c.provider === 'libtv' ? t('settings.libtv.description') : c.base_url || t('settings.ai.noBaseUrl') }}</div>
                </div>
                <div class="config-actions">
                <button v-if="isServerVideoCli(c.provider) && c.can_manage !== false" class="btn btn-ghost btn-sm" @click="startEditCfg(c)">{{ t('settings.jimeng.viewAccount') }}</button>
                <button v-else-if="!isServerVideoCli(c.provider) && c.can_manage !== false && (st.type === 'text' || ['comfyui', 'aicost', '302ai', 'updream'].includes(c.provider))" class="btn btn-ghost btn-sm" @click="testExistingCfg(c)">{{ t('settings.ai.test') }}</button>
                <label v-if="c.can_manage !== false" class="config-switch">
                  <input type="checkbox" class="sr-only" :checked="c.is_active" :aria-label="'启用' + c.name"
                    :disabled="toggling.has(c.id) || c.image_source_active === false || (isCanvasImage(c.provider) && !c.model.length)"
                    @change="toggleCfg(c, $event)">
                  <span class="switch" :class="{ on: c.is_active }"></span>
                </label>
                <button v-if="c.can_manage !== false" class="btn btn-ghost btn-icon btn-sm" :aria-label="'编辑' + c.name" :title="isCanvasImage(c.provider) ? '选择显示的生图模型' : '编辑'" @click="startEditCfg(c)"><Pencil :size="13" /></button>
                <button v-if="c.can_manage !== false" class="btn btn-danger btn-icon btn-sm" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="deletingCfg" @click="requestCfgDeletion(c)"><Trash2 :size="13" /></button>
                </div>
              </div>
              <p v-if="!byType(st.type).length" class="config-empty">{{ t('settings.common.empty') }}</p>
            </section>
          </div>
        </div>

        <!-- ===== 提示词入参模式 ===== -->
        <div v-else-if="tab === 'prompt-mode'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.promptMode.title') }}</h2>
            <p class="settings-desc">{{ t('settings.promptMode.desc') }}</p>
          </div>
          <form class="card svc-group" :aria-label="t('settings.promptMode.title')" @submit.prevent="savePromptMode">
            <div class="config-row">
              <div class="config-main">
                <label class="field">
                  <span class="field-label">{{ t('settings.promptMode.mode') }}</span>
                  <BaseSelect v-model="globalPromptMode" :options="promptModeOptions" :aria-label="t('settings.promptMode.mode')" :searchable="false" :disabled="promptModeLoading || promptModeSaving || !promptModeLoaded" />
                  <span class="field-hint">{{ t(globalPromptMode === 'inline' ? 'settings.promptMode.inlineDesc' : 'settings.promptMode.referenceGuideDesc') }}</span>
                </label>
              </div>
            </div>
            <div v-if="promptModeError" class="config-row" role="alert">
              <span class="field-hint">{{ promptModeError }}</span>
              <button v-if="!promptModeLoaded" type="button" class="btn btn-ghost btn-sm ml-auto" :disabled="promptModeLoading" @click="loadPromptMode">{{ t('settings.promptMode.retry') }}</button>
            </div>
            <div class="svc-group-head">
              <span v-if="promptModeLoading || promptModeSaved" class="field-hint" role="status">{{ t(promptModeLoading ? 'common.loading' : 'common.saved') }}</span>
              <button type="submit" class="btn btn-primary btn-sm ml-auto" :disabled="promptModeLoading || promptModeSaving || !promptModeLoaded">
                <Loader2 v-if="promptModeSaving" :size="13" class="animate-spin" />
                {{ t(promptModeSaving ? 'settings.promptMode.saving' : 'common.save') }}
              </button>
            </div>
          </form>
        </div>

        <!-- ===== 风格预设 ===== -->
        <div v-else-if="tab === 'styles'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.styles.title') }}</h2>
            <p class="settings-desc">{{ t('settings.styles.desc') }}</p>
          </div>
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.styles.allTitle') }}</span>
                <div class="svc-group-sub">{{ t('settings.styles.count', { active: stylePresets.filter(p => p.is_active).length, total: stylePresets.length }) }}</div>
              </div>
              <button class="btn btn-ghost btn-sm ml-auto" @click="startAddStyle"><Plus :size="13" /> {{ t('common.add') }}</button>
            </div>
            <div v-for="p in stylePresets" :key="p.id" class="config-row">
              <div class="provider-badge style-badge"><Palette :size="15" /></div>
              <div class="config-main">
                <div class="config-line">
                  <span class="config-name">{{ p.name }}</span>
                  <span class="tag mono">{{ p.value }}</span>
                  <span v-if="!p.is_active" class="tag">{{ t('settings.common.disabled') }}</span>
                </div>
                <div class="config-sub mono truncate">{{ p.prompt }}</div>
                <div v-if="p.description" class="config-sub truncate">{{ p.description }}</div>
              </div>
              <div class="config-actions">
              <label class="config-switch">
                <input type="checkbox" class="sr-only" :checked="p.is_active" @change="toggleStyle(p)">
                <span class="switch" :class="{ on: p.is_active }"></span>
              </label>
              <button class="btn btn-ghost btn-icon btn-sm" @click="startEditStyle(p)"><Pencil :size="13" /></button>
              <button class="btn btn-danger btn-icon btn-sm" @click="styleToDelete = p"><Trash2 :size="13" /></button>
              </div>
            </div>
            <p v-if="!stylePresets.length" class="config-empty">{{ t('settings.styles.empty') }}</p>
          </section>
        </div>

        <!-- ===== 存储位置 ===== -->
        <div v-else-if="tab === 'storage'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.storage.title') }}</h2>
            <p class="settings-desc">{{ t('settings.storage.desc') }}</p>
          </div>
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.storage.currentDir') }}</span>
                <div v-if="storageInfo?.computedAt" class="svc-group-sub">{{ t('settings.storage.computedAt', { time: new Date(storageInfo.computedAt).toLocaleString() }) }}</div>
              </div>
              <button v-if="isDesktopMode" class="btn btn-primary btn-sm ml-auto" :disabled="migrating" @click="pickTarget">
                <HardDrive :size="13" /> {{ t('settings.storage.changeLocation') }}
              </button>
            </div>
            <div class="config-row">
              <div class="provider-badge style-badge"><HardDrive :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.storage.dataDir') }}</span><span class="tag mono">{{ storageInfo?.mode === 'desktop' ? t('settings.storage.desktopMode') : t('settings.storage.serverMode') }}</span></div>
                <div class="config-sub mono truncate">{{ storageInfo?.dataDir || t('common.loading') }}</div>
                <div class="config-sub mono truncate">{{ storageInfo?.sqlitePath || '' }}</div>
              </div>
            </div>
            <div v-if="storageInfo?.usage" class="config-row">
              <div class="provider-badge style-badge"><Database :size="15" /></div>
              <div class="config-main">
                <div class="config-line">
                  <span class="config-name">{{ t('settings.storage.totalUsage', { size: formatBytes(storageInfo.usage.total) }) }}</span>
                  <span v-if="storageInfo.usageStale" class="tag">{{ t('settings.storage.counting') }}</span>
                </div>
                <div class="storage-breakdown">
                  <span class="tag mono">{{ t('settings.storage.breakdown.db') }} {{ formatBytes(storageInfo.usage.db) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.images') }} {{ formatBytes(storageInfo.usage.images) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.videos') }} {{ formatBytes(storageInfo.usage.videos) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.merged') }} {{ formatBytes(storageInfo.usage.merged) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.uploads') }} {{ formatBytes(storageInfo.usage.uploads) }}</span>
                  <span v-if="storageInfo.usage.temp" class="tag mono">{{ t('settings.storage.breakdown.temp') }} {{ formatBytes(storageInfo.usage.temp) }}</span>
                  <span v-if="storageInfo.usage.other" class="tag mono">{{ t('settings.storage.breakdown.other') }} {{ formatBytes(storageInfo.usage.other) }}</span>
                </div>
                <div v-if="storageInfo.freeBytes != null" class="config-sub">{{ t('settings.storage.diskFree', { size: formatBytes(storageInfo.freeBytes) }) }}</div>
              </div>
            </div>
            <p class="config-empty">{{ t('settings.storage.note') }}</p>
            <p v-if="!isDesktopMode" class="config-empty">{{ t('settings.storage.serverNote') }}</p>
          </section>
        </div>

        <!-- ===== Agent 配置（左侧 tab 切换，Prompt 与 Skills 整合在同一 Agent 下） ===== -->
        <div v-else-if="tab === 'agents'" class="skills-layout">
          <!-- Agent 左侧 tab 列表 -->
          <aside class="skills-agent-list">
            <div class="skills-agent-title">{{ t('settings.skills.agentList') }}</div>
            <button
              v-for="a in agentDefs"
              :key="a.type"
              :class="['skills-agent-item', { active: selectedAgent === a.type }]"
              @click="selectAgent(a.type)"
            >
              <span class="agent-type-badge">{{ a.icon }}</span>
              <span class="skills-agent-label">{{ a.label }}</span>
              <span v-if="agentSkillCount(a.type) > 0" class="skill-count-badge">{{ agentSkillCount(a.type) }}</span>
            </button>
          </aside>

          <!-- 右侧主区域 -->
          <div class="settings-scroll skills-main">
            <div class="settings-head skills-head">
              <span class="agent-type-badge skills-head-badge">{{ selectedAgentIcon }}</span>
              <div class="skills-head-copy">
                <h2 class="settings-title">{{ selectedAgentLabel }}</h2>
                <div class="dim" style="font-size:12px;margin-top:2px;display:flex;align-items:center;gap:6px">
                  {{ selectedAgentType }}
                  <span v-if="getAgentCfg(selectedAgent) && !getAgentCfg(selectedAgent).is_default" class="tag tag-success">{{ t('settings.common.custom') }}</span>
                  <span v-else class="tag">{{ t('common.default') }}</span>
                </div>
              </div>
              <button v-if="agentPane === 'skills'" class="btn btn-primary btn-sm ml-auto" @click="startAddSkill">
                <Plus :size="13" /> {{ t('settings.skills.add') }}
              </button>
            </div>

            <!-- Prompt 面板（子 tab 作为卡片头，与卡片同宽对齐） -->
            <div v-if="agentPane === 'prompt'" class="card agent-card">
              <div class="agent-pane-tabs">
                <div class="agent-pane-tabs-nav">
                  <button :class="['agent-pane-tab', { active: agentPane === 'prompt' }]" @click="agentPane = 'prompt'">System Prompt</button>
                  <button :class="['agent-pane-tab', { active: agentPane === 'skills' }]" @click="agentPane = 'skills'">
                    Skills<template v-if="agentSkillCount(selectedAgent) > 0"> ({{ agentSkillCount(selectedAgent) }})</template>
                  </button>
                </div>
              </div>
              <div class="agent-card-body">
                <label class="field">
                  <span class="field-label">System Prompt <span class="dim">({{ t('settings.agents.promptHint', { file: promptFileName }) }})</span>
                  </span>
                  <textarea v-model="agentForm.system_prompt" class="textarea agent-prompt-input" rows="16" :placeholder="t('settings.agents.promptPlaceholder')" />
                </label>
                <div class="agent-card-foot">
                  <button class="btn btn-ghost btn-sm" @click="resetAgentPrompt(selectedAgent)">{{ t('settings.agents.reset') }}</button>
                  <span v-if="agentSaved === selectedAgent" class="tag tag-success" style="margin-left:8px">
                    <Check :size="10" /> {{ t('common.saved') }}
                  </span>
                  <button class="btn btn-primary btn-sm ml-auto" :disabled="agentSaving" @click="saveAgentCfg(selectedAgent)">
                    <Loader2 v-if="agentSaving" :size="12" class="animate-spin" />
                    {{ t('common.save') }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Skills 面板（子 tab 同为卡片头） -->
            <template v-else>
              <div class="agent-pane-tabs-wrap card">
                <div class="agent-pane-tabs">
                  <div class="agent-pane-tabs-nav">
                    <button :class="['agent-pane-tab', { active: agentPane === 'prompt' }]" @click="agentPane = 'prompt'">System Prompt</button>
                    <button :class="['agent-pane-tab', { active: agentPane === 'skills' }]" @click="agentPane = 'skills'">
                      Skills<template v-if="agentSkillCount(selectedAgent) > 0"> ({{ agentSkillCount(selectedAgent) }})</template>
                    </button>
                  </div>
                </div>
              </div>
              <p class="settings-desc" style="margin-top:0">{{ t('settings.skills.desc') }}</p>

              <!-- 无 skill 提示 -->
              <div v-if="!currentSkills.length" class="card skills-empty">
                <div class="skills-empty-icon">
                  <FileText :size="24" />
                </div>
                <div class="skills-empty-title">{{ t('settings.skills.emptyTitle') }}</div>
                <div class="skills-empty-desc">{{ t('settings.skills.emptyDesc') }}</div>
              </div>

              <!-- Skill 列表 -->
              <div class="skill-list" v-else>
                <div v-for="s in currentSkills" :key="s.id" class="card skill-card">
                  <div class="skill-card-head" @click="toggleSkillEdit(s.id)">
                    <FileText :size="14" style="color:var(--accent);flex-shrink:0" />
                    <div style="flex:1;min-width:0">
                      <div style="font-weight:600;font-size:13px">{{ s.name }}</div>
                      <div class="dim" style="font-size:11px">{{ s.description }}</div>
                    </div>
                    <button class="btn btn-danger btn-icon btn-sm" style="margin-right:4px" @click.stop="skillToDelete = s.id">
                      <Trash2 :size="13" />
                    </button>
                    <ChevronDown :size="14" :style="{ transform: editingSkill === s.id ? 'rotate(180deg)' : '', transition: '0.2s' }" />
                  </div>
                  <div v-if="editingSkill === s.id" class="skill-card-body">
                    <textarea
                      v-model="skillContent"
                      class="textarea mono skill-content-input"
                      rows="20"
                      style="font-size:12px;line-height:1.6"
                      :placeholder="t('settings.skills.contentPlaceholder')"
                    />
                    <div class="skill-card-foot">
                      <span class="dim" style="font-size:11px">skills/{{ s.id }}/{{ skillFileName }}</span>
                      <span v-if="skillSaved === s.id" class="tag tag-success" style="margin-left:8px">
                        <Check :size="10" /> {{ t('common.saved') }}
                      </span>
                      <button class="btn btn-primary btn-sm ml-auto" :disabled="skillSaving" @click="saveSkill(s.id)">
                        <Loader2 v-if="skillSaving" :size="12" class="animate-spin" />
                        {{ t('common.save') }}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <div v-if="imageEditor" class="overlay" @click.self="closeImageEditor">
      <form class="dialog config-dialog" role="dialog" aria-modal="true" aria-labelledby="image-editor-title"
        @submit.prevent="saveImageEditor" @keydown.esc.stop.prevent="closeImageEditor">
        <div class="dialog-head">
          <div>
            <div id="image-editor-title" class="dialog-title">{{ imageEditor.platform }} 生图模型</div>
            <div class="dialog-sub">只在生图菜单中显示勾选的模型。同步目录会保留你的选择。</div>
          </div>
          <span class="tag tag-accent ml-auto">已选 {{ imageEditor.selected.length }} / {{ imageEditor.models.length }}</span>
        </div>
        <div class="dialog-body config-dialog-body">
          <label class="field">
            <span class="field-label">服务名称</span>
            <input v-model="imageEditor.name" class="input" maxlength="80" required />
          </label>
          <div class="image-filter">
            <input v-model="imageEditor.query" type="search" class="input" placeholder="搜索模型名称或编号" aria-label="搜索模型名称或编号" @keydown.enter.prevent />
            <button type="button" class="btn btn-sm btn-ghost" @click="selectFilteredImages(true)">{{ imageEditor.query.trim() ? '选中结果' : '全选' }}</button>
            <button type="button" class="btn btn-sm btn-ghost" @click="selectFilteredImages(false)">{{ imageEditor.query.trim() ? '取消结果' : '清空' }}</button>
          </div>
          <div class="image-choices">
            <label v-for="model in filteredImages" :key="model.id" class="image-choice" :class="{ chosen: imageEditor.selected.includes(model.id) }">
              <input type="checkbox" v-model="imageEditor.selected" :value="model.id" />
              <span><strong>{{ model.name }}</strong><small class="mono">{{ model.id }}</small></span>
              <Star v-if="model.id === imageEditor.defaultModel" :size="13" aria-label="全局默认" />
            </label>
            <span v-if="!filteredImages.length" class="field-hint">没有匹配的模型</span>
          </div>
          <span v-if="!imageEditor.selected.length" class="field-hint">请至少选择一个模型。如需停用整个服务，请使用列表右侧的开关。</span>
          <span v-else-if="imageEditor.defaultModel && !imageEditor.selected.includes(imageEditor.defaultModel)" class="field-hint">隐藏当前默认模型后，系统会使用其他可用模型。</span>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn btn-ghost" :disabled="savingImageEditor" @click="closeImageEditor">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="savingImageEditor || !imageEditor.selected.length || !imageEditor.name.trim()">
            {{ savingImageEditor ? '正在保存…' : t('common.save') }}
          </button>
        </div>
      </form>
    </div>

    <!-- AI Config Dialog -->
    <div v-if="cfgDialog" class="overlay">
      <form class="dialog config-dialog" @submit.prevent="saveCfg">
        <div class="dialog-head">
          <div>
            <div class="dialog-title">{{ cfgEditId ? t('settings.cfg.editTitle') : t('settings.cfg.addTitle', { type: serviceMeta[cfgForm.service_type].label }) }}</div>
            <div class="dialog-sub">{{ t(cfgForm.provider === 'jimeng' ? 'settings.jimeng.billing' : cfgForm.provider === 'libtv' ? 'settings.libtv.description' : 'settings.cfg.sub') }}</div>
          </div>
          <span class="tag tag-accent ml-auto">{{ serviceMeta[cfgForm.service_type].label }}</span>
        </div>
        <div class="dialog-body config-dialog-body">
          <div class="preset-picker">
            <button
              v-for="preset in presetsByType(cfgForm.service_type)"
              :key="`${cfgForm.service_type}-${preset.key}`"
              type="button"
              class="preset-pill"
              :disabled="cfgOperationPending"
              @click="applyProviderPreset(cfgForm.service_type, preset.key)"
            >
              {{ preset.label }}
            </button>
          </div>
          <label class="field">
            <span class="field-label">{{ t('settings.cfg.name') }}</span>
            <input v-model="cfgForm.name" class="input" :placeholder="t('settings.cfg.namePlaceholder')" />
          </label>
          <label class="field"><span class="field-label">{{ t('settings.cfg.provider') }}</span>
            <BaseSelect :model-value="cfgForm.provider" :options="providerSelectOptions" :placeholder="t('settings.cfg.providerPlaceholder')" :disabled="cfgOperationPending" searchable @update:model-value="selectCfgProvider" />
          </label>
          <section v-if="activeVideoCli" class="test-result video-cli-account" aria-labelledby="video-cli-account-label">
            <div class="test-result-head">
              <span id="video-cli-account-label" class="field-label">{{ cliLabel('account') }}</span>
              <span v-if="cliAccount?.authenticated" class="tag tag-success">{{ cliLabel('connected') }}</span>
              <span v-else-if="cliAccount?.available" class="tag tag-accent">{{ cliLabel(cliPending ? 'pending' : 'disconnected') }}</span>
            </div>
            <p v-if="!cliDialogAccountId" class="field-hint">{{ t('settings.cliAccount.saveToConnect') }}</p>
            <template v-else>
            <div v-if="cliSelectedAccountName" class="video-cli-account-name">{{ cliSelectedAccountName }}</div>
            <div class="video-cli-account-actions">
              <a v-if="cliAssistantDownloadUrl && !cfgOperationPending" class="btn btn-sm" :href="cliAssistantDownloadUrl" download>{{ t('settings.cliAccount.authorizeWeb') }}</a>
              <button v-else-if="!cliAccount?.authenticated && !cliAccount?.canvas_preparing && !cliPhoneOpen" ref="cliConnectButton" type="button" class="btn btn-sm" :disabled="cliBusy || cfgOperationPending" @click="authorizeCli">{{ t('settings.cliAccount.authorizeWeb') }}</button>
              <button type="button" class="btn btn-ghost btn-sm" :disabled="cliBusy || cliPhoneBusy || cfgOperationPending" @click="openCliAccountEditor">{{ t('settings.cliAccount.rename') }}</button>
            </div>
            <div v-if="cliEditingAccountName" class="video-cli-account-edit">
              <label class="field">
                <span class="field-label">{{ t('settings.cliAccount.name') }}</span>
                <input v-model="cliAccountName" class="input" maxlength="80" :placeholder="t('settings.cliAccount.namePlaceholder')" :disabled="cliBusy" @keydown.enter.prevent="saveCliAccountName" />
              </label>
              <div class="video-cli-account-actions">
                <button type="button" class="btn btn-sm" :disabled="!cliAccountName.trim() || cliBusy" @click="saveCliAccountName">{{ t('common.save') }}</button>
                <button type="button" class="btn btn-ghost btn-sm" :disabled="cliBusy" @click="cliEditingAccountName = false">{{ t('common.cancel') }}</button>
              </div>
            </div>
            <div v-if="cliAccount?.authenticated" class="video-cli-account-details">
              <span v-if="cliAccount.username && cliAccount.username !== cliSelectedAccountName">{{ cliAccount.username }}</span>
              <span v-if="cliAccount.plan || cliAccount.membership">{{ cliAccount.plan || cliAccount.membership }}</span>
              <strong v-if="activeVideoCli === 'jimeng' || cliAccount.credits != null">{{ cliAccount.credits == null ? cliLabel('creditsUnknown') : t(`settings.${activeVideoCli}.credits`, { n: cliAccount.credits }) }}</strong>
              <span v-if="activeVideoCli === 'libtv' && cliAccount.canvas_ready" class="tag tag-success">{{ cliAccount.canvas_name || cliLabel('canvasReady') }}</span>
            </div>
            <p v-if="cliError" class="field-hint" role="alert">{{ cliError }}</p>
            <p v-else-if="cliBusy && !cliAccount" class="field-hint" role="status">{{ cliLabel('checking') }}</p>
            <p v-else-if="cliAccount?.available === false" class="field-hint" role="status">{{ cliAccount.message || cliLabel('unavailable') }}</p>
            <p v-else-if="cliPending" class="field-hint" role="status">{{ cliAssistantDownloadUrl ? t('settings.libtv.helperInstructions') : cliLabel(activeVideoCli === 'libtv' && (cliAccount?.authenticated || cliAccount?.canvas_preparing) ? 'preparingCanvas' : 'completeAuthorization') }}</p>
            <p v-else-if="activeVideoCli === 'libtv' && cliAccount?.can_authorize === false && !cliAccount.can_authorize_phone && !cliAccount.authenticated" class="field-hint" role="status">{{ cliAccount.message || cliLabel('authorizationUnavailable') }}</p>
            <p v-else-if="activeVideoCli === 'libtv' && cliAccount?.authenticated && cliAccount.canvas_ready === false" class="field-hint" role="status">{{ cliAccount.message || cliLabel('canvasUnavailable') }}</p>
            <p v-else-if="cliJustDisconnected && !cliAccount?.authenticated && !cliPhoneOpen" class="field-hint" role="status">
              {{ t('settings.cliAccount.reconnectWeb') }}
              <a class="video-cli-switch-link" :href="cliWebsites[activeVideoCli]" target="_blank" rel="noopener noreferrer">{{ t('settings.cliAccount.openWebsite') }}</a>
            </p>
            <div class="video-cli-account-actions">
              <button v-if="activeVideoCli === 'libtv' && cliAccount?.authenticated && cliAccount.canvas_ready === false && (cliAccount.can_prepare_canvas ?? cliAccount.can_authorize !== false) && !cliPending" type="button" class="btn btn-sm" :disabled="cliBusy" @click="prepareCliCanvas">{{ cliLabel('prepareCanvas') }}</button>
              <button v-if="activeVideoCli === 'libtv' && cliAccount?.available && cliAccount.can_authorize_phone && !cliAccount.authenticated && !cliPending && !cliPhoneOpen" type="button" class="btn btn-ghost btn-sm" :disabled="cliBusy || cfgOperationPending" @click="startCliPhone">{{ t('settings.libtv.phoneAlternative') }}</button>
              <button type="button" class="btn btn-ghost btn-sm" :disabled="cliBusy || cliPhoneBusy || cfgOperationPending" @click="refreshCliAccount">{{ cliLabel('refresh') }}</button>
              <button v-if="canDisconnectCli" type="button" class="btn btn-danger btn-sm" :disabled="cliBusy || cfgOperationPending" @click="cliDisconnectConfirm = true">{{ t(cliAccount?.authenticated ? 'settings.cliAccount.disconnect' : 'settings.cliAccount.cancelAuthorization') }}</button>
            </div>
            <div v-if="cliPhoneOpen" class="video-cli-phone" role="group" aria-labelledby="libtv-phone-title" :aria-busy="cliPhoneBusy">
              <span id="libtv-phone-title" class="field-label">{{ t('settings.libtv.phoneTitle') }}</span>
              <p class="field-hint">{{ t('settings.libtv.phoneAccountHint') }}</p>
              <template v-if="cliPhoneChallenge">
                <p class="field-hint" role="status">{{ t('settings.libtv.phoneSent', { phone: cliMaskedPhone }) }}</p>
                <label class="field">
                  <span class="field-label">{{ t('settings.libtv.phoneCode') }}</span>
                  <input ref="libtvPhoneInput" v-model="cliPhoneCode" class="input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6"
                    :disabled="cliPhoneBusy || cliPhoneExpired" :aria-invalid="!!cliPhoneError" :aria-describedby="cliPhoneError || cliPhoneExpired ? 'libtv-phone-error' : undefined"
                    @keydown.enter.prevent="verifyCliPhone" />
                </label>
                <div class="video-cli-account-actions">
                  <button type="button" class="btn btn-sm" :disabled="cliPhoneBusy || cliPhoneExpired" @click="verifyCliPhone">{{ t('settings.libtv.phoneVerify') }}</button>
                  <button type="button" class="btn btn-ghost btn-sm" :disabled="cliPhoneBusy" @click="sendCliPhone">{{ t('settings.libtv.phoneResend') }}</button>
                  <button type="button" class="btn btn-ghost btn-sm" :disabled="cliPhoneBusy" @click="changeCliPhone">{{ t('settings.libtv.phoneChange') }}</button>
                  <button type="button" class="btn btn-ghost btn-sm" @click="cancelLibTVPhone">{{ t('common.cancel') }}</button>
                </div>
              </template>
              <template v-else>
                <label class="field">
                  <span class="field-label">{{ t('settings.libtv.phoneNumber') }}</span>
                  <input ref="libtvPhoneInput" v-model="cliPhoneNumber" class="input" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="11"
                    :disabled="cliPhoneBusy" :aria-invalid="!!cliPhoneError" :aria-describedby="cliPhoneError ? 'libtv-phone-error' : undefined"
                    @keydown.enter.prevent="sendCliPhone" />
                </label>
                <div class="video-cli-account-actions">
                  <button type="button" class="btn btn-sm" :disabled="cliPhoneBusy" @click="sendCliPhone">{{ t('settings.libtv.phoneSend') }}</button>
                  <button type="button" class="btn btn-ghost btn-sm" @click="cancelLibTVPhone">{{ t('common.cancel') }}</button>
                </div>
              </template>
              <p v-if="cliPhoneError" id="libtv-phone-error" class="field-hint" role="alert">{{ cliPhoneError }}</p>
              <p v-else-if="cliPhoneExpired" id="libtv-phone-error" class="field-hint" role="status">{{ t('settings.libtv.phoneCodeExpired') }}</p>
            </div>
            </template>
          </section>
          <template v-else-if="cfgForm.provider === 'jimeng-agent'">
            <label class="field"><span class="field-label">Access Key (AK)</span><input v-model.trim="cfgForm.access_key" class="input" autocomplete="off" /></label>
            <label class="field"><span class="field-label">Secret Key (SK)</span><input v-model="cfgForm.secret_key" class="input" type="password" autocomplete="new-password" :placeholder="cfgEditId ? '留空保留已保存的密钥' : '输入即梦 API Secret Key'" /></label>
            <p class="field-hint">即梦 API 使用独立 Token 计费；参考素材需要可供即梦访问的公网链接。</p>
          </template>
          <UpdreamVideoConfigFields
            v-else-if="cfgForm.provider === 'updream'"
            v-model:api-key="updreamApiKey"
            v-model:project-id="updreamProjectId"
            :config-id="updreamConfigId"
            :has-api-key="savedUpdreamApiKey"
            :missing-api-key="missingUpdreamApiKey"
            :selected-models="cfgForm.models"
            :disabled="cfgOperationPending"
            @add-model="cfgForm.models = [...new Set([...cfgForm.models, $event])]"
          />
          <template v-else>
            <label class="field"><span class="field-label">API Key</span><input v-model="cfgForm.api_key" class="input" type="password" placeholder="sk-..." /></label>
            <label class="field"><span class="field-label">Base URL</span><input v-model="cfgForm.base_url" class="input" placeholder="https://..." /></label>
          </template>
          <template v-if="cfgForm.provider === 'comfyui'">
            <p class="field-hint">{{ t('settings.comfyui.connectionHint') }}</p>
            <div class="field">
              <label class="field-label" for="comfy-resolution">{{ t('settings.comfyui.resolution') }}</label>
              <BaseSelect input-id="comfy-resolution" :model-value="cfgForm.comfy_resolution" :options="comfyResolutionOptions" :aria-label="t('settings.comfyui.resolution')" @update:model-value="setComfyResolution" />
              <div v-if="cfgForm.comfy_resolution !== 'auto'" class="field-row">
                <label class="field">
                  <span class="field-label">{{ t('settings.comfyui.width') }}</span>
                  <input v-model.number="cfgForm.comfy_width" class="input" type="number" min="32" max="4096" step="32" required @input="cfgForm.comfy_resolution = 'custom'" />
                </label>
                <label class="field">
                  <span class="field-label">{{ t('settings.comfyui.height') }}</span>
                  <input v-model.number="cfgForm.comfy_height" class="input" type="number" min="32" max="4096" step="32" required @input="cfgForm.comfy_resolution = 'custom'" />
                </label>
              </div>
              <p class="field-hint">{{ t('settings.comfyui.resolutionHint') }}</p>
              <p v-if="cfgForm.service_type === 'video'" class="field-hint">{{ t('settings.comfyui.videoSizeHint') }}</p>
              <p v-else-if="cfgForm.comfy_resolution !== 'auto'" class="field-hint">{{ t('settings.comfyui.fixedSizeHint') }}</p>
            </div>
            <label class="field">
              <span class="field-label">{{ t('settings.comfyui.timeout') }}</span>
              <input v-model.number="cfgForm.comfy_timeout" class="input" type="number" min="1" max="720" />
            </label>
            <details class="field">
              <summary class="field-label">{{ t('settings.comfyui.advanced') }}</summary>
              <p class="field-hint">{{ t('settings.comfyui.workflowHint') }}</p>
              <label class="field">
                <span class="field-label">{{ t('settings.comfyui.import') }}</span>
                <input class="input" type="file" accept=".json,application/json" @change="importComfyWorkflow" />
              </label>
              <label class="field">
                <span class="field-label">{{ t('settings.comfyui.options') }}</span>
                <textarea v-model="cfgForm.comfy_json" class="input mono" rows="9" spellcheck="false" :placeholder="comfyOptionsExample" />
              </label>
            </details>
            <p v-if="comfyConfigError" class="field-hint" role="alert">{{ comfyConfigError }}</p>
          </template>
          <div class="field">
            <span class="field-label">{{ t('settings.cfg.models') }}</span>
            <div v-if="cfgForm.models.length" class="model-chips">
              <span
                v-for="(m, i) in cfgForm.models" :key="`${m}-${i}`"
                class="model-chip"
              >
                {{ modelLabel(m) }}
                <button v-if="!isServerVideoCli(cfgForm.provider) || cfgForm.models.length > 1" type="button" class="model-chip-x" :title="t('common.delete')" @click.stop="removeModel(i)"><X :size="11" /></button>
              </span>
            </div>
            <div v-if="isServerVideoCli(cfgForm.provider)" class="preset-picker">
              <button v-for="model in cliModelOptions" :key="model" type="button" class="btn btn-ghost btn-sm" @click="cfgForm.models.push(model)"><Plus :size="12" /> {{ modelLabel(model) }}</button>
            </div>
            <div v-else class="model-add-row">
              <input
                v-model="modelInput" class="input" :placeholder="t('settings.cfg.modelPlaceholder')"
                @keydown.enter.prevent="addModel"
                @paste="onModelPaste"
              />
              <button type="button" class="btn btn-sm" :disabled="!modelInput.trim()" @click="addModel">{{ t('common.add') }}</button>
            </div>
            <span v-if="!isServerVideoCli(cfgForm.provider)" class="field-hint">{{ t('settings.cfg.modelsHint') }}</span>
            <span v-if="cfgForm.provider === '302ai' && cfgForm.service_type === 'image'" class="field-hint">{{ t('settings.cfg.image302Hint') }}</span>
            <span v-if="cfgForm.provider === '302ai' && cfgForm.service_type === 'video'" class="field-hint">{{ t('settings.cfg.video302Hint') }}</span>
          </div>
          <label v-if="cfgForm.service_type === 'text'" class="field">
            <span class="field-label">Temperature <span class="dim">({{ t('settings.cfg.tempHint') }})</span></span>
            <input v-model="cfgForm.temperature" class="input" type="number" step="0.1" min="0" max="2" :placeholder="t('settings.cfg.tempPlaceholder')" />
            <span class="field-hint">{{ t('settings.cfg.tempNote') }}</span>
          </label>
          <div v-if="showCfgGroupPicker" class="field cfg-group-share-field">
            <div class="cfg-group-share-head">
              <span class="field-label">共享到分组（可多选）</span>
              <div class="cfg-group-share-actions">
                <button v-if="availableShareGroups.length" type="button" class="btn btn-ghost btn-sm" :disabled="cfgOperationPending" @click="selectAllShareGroups">全选可用分组</button>
                <button v-if="cfgForm.owner_group_ids.length" type="button" class="btn btn-ghost btn-sm" :disabled="cfgOperationPending" @click="cfgForm.owner_group_ids = []">清空</button>
              </div>
            </div>
            <div class="cfg-group-checks">
              <label
                v-for="g in cfgShareGroupOptions"
                :key="g.id"
                class="cfg-group-check"
                :class="{ checked: cfgForm.owner_group_ids.includes(g.id), disabled: g.disabled }"
              >
                <input
                  type="checkbox"
                  :checked="cfgForm.owner_group_ids.includes(g.id)"
                  :disabled="g.disabled || cfgOperationPending"
                  @change="toggleCfgShareGroup(g.id)"
                />
                <span>{{ g.label }}</span>
              </label>
            </div>
            <span v-if="!cfgForm.owner_group_ids.length && isGroupAdmin" class="field-hint cfg-group-warn">
              未勾选分组时，该 AI 服务将存为未分组（仅管理员可见）；勾选上方分组后，对应分组内成员均可直接使用。
            </span>
            <span v-else class="field-hint">
              已勾选 {{ cfgForm.owner_group_ids.length }} 个分组；跨分组共享的服务仅管理员可修改或删除。
            </span>
          </div>
          <div v-if="cfgTestResult" class="test-result" :class="{ ok: cfgTestResult.ok, bad: !cfgTestResult.ok }">
            <div class="test-result-head">
              <span class="tag" :class="cfgTestResult.ok ? 'tag-success' : 'tag-error'">{{ cfgTestResult.status || t(cfgTestResult.ok ? 'settings.cfg.reachable' : 'settings.cfg.unreachable') }}</span>
              <span>{{ cfgTestResult.message }}</span>
            </div>
            <div class="mono test-result-url">{{ cfgTestResult.method }} {{ cfgTestResult.url }}</div>
            <div v-if="cfgTestResult.response_preview" class="mono test-result-preview">{{ cfgTestResult.response_preview }}</div>
          </div>
        </div>
        <div class="dialog-foot">
          <button v-if="!['jimeng', 'jimeng-agent'].includes(cfgForm.provider) && (!activeVideoCli || cliDialogAccountId)" type="button" class="btn btn-ghost test-draft-btn" :disabled="cfgTesting || cfgOperationPending" @click="testDraftCfg">
            <Loader2 v-if="cfgTesting" :size="12" class="animate-spin" />
            <span v-else>{{ t('settings.cfg.test') }}</span>
          </button>
          <button type="button" class="btn" :disabled="cfgOperationPending" @click="closeCfgDialog">{{ t(cfgSavedForAuthorization ? 'common.close' : 'common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="cfgOperationPending">{{ t(activeVideoCli && !cliDialogAccountId ? 'settings.cliAccount.saveAndConnect' : 'common.save') }}</button>
        </div>
      </form>
    </div>

    <!-- Add Skill Dialog -->
    <div v-if="addSkillDialog" class="overlay">
      <form class="dialog skill-dialog" @submit.prevent="confirmAddSkill">
        <div class="dialog-head">
          <div class="dialog-title">{{ t('settings.skills.addTitle', { agent: selectedAgentLabel }) }}</div>
        </div>
        <div class="dialog-body skill-dialog-body">
          <label class="field">
            <span class="field-label">{{ t('settings.skills.dirName') }} <span class="dim">({{ t('settings.skills.dirNameHint') }})</span></span>
            <input v-model="newSkillForm.id" class="input" :placeholder="t('settings.skills.dirNamePlaceholder')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.skills.name') }}</span>
            <input v-model="newSkillForm.name" class="input" :placeholder="t('settings.skills.namePlaceholder')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.skills.description') }}</span>
            <input v-model="newSkillForm.description" class="input" :placeholder="t('settings.skills.descPlaceholder')" />
          </label>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" @click="addSkillDialog = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="!newSkillForm.id">{{ t('settings.skills.create') }}</button>
        </div>
      </form>
    </div>

    <!-- Style Preset Dialog -->
    <div v-if="styleDialog" class="overlay">
      <form class="dialog config-dialog" @submit.prevent="saveStyle">
        <div class="dialog-head">
          <div>
            <div class="dialog-title">{{ styleEditId ? t('settings.styleDialog.editTitle') : t('settings.styleDialog.addTitle') }}</div>
            <div class="dialog-sub">{{ t('settings.styleDialog.sub') }}</div>
          </div>
          <span class="tag tag-accent ml-auto"><Palette :size="12" /> {{ t('settings.styleDialog.tag') }}</span>
        </div>
        <div class="dialog-body config-dialog-body">
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.name') }} <span class="required">*</span></span>
            <input v-model="styleForm.name" class="input" :placeholder="t('settings.styleDialog.namePlaceholder')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.key') }} <span class="required">*</span></span>
            <input v-model="styleForm.value" class="input mono" :placeholder="t('settings.styleDialog.keyPlaceholder')" :disabled="!!styleEditId" />
            <span class="field-hint">{{ t('settings.styleDialog.keyHint') }}</span>
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.prompt') }}</span>
            <textarea v-model="styleForm.prompt" class="textarea" rows="3" :placeholder="t('settings.styleDialog.promptPlaceholder')"></textarea>
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.description') }}</span>
            <input v-model="styleForm.description" class="input" :placeholder="t('settings.styleDialog.descPlaceholder')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.sort') }}</span>
            <input v-model.number="styleForm.sort_order" class="input" type="number" min="0" max="999" />
          </label>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" @click="styleDialog = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary">{{ t('common.save') }}</button>
        </div>
      </form>
    </div>
    <!-- 迁移确认（自建 dialog：ConfirmDialog 的删除语义/Enter 快捷键不合此处） -->
    <div v-if="migrateDialog" class="overlay">
      <form class="dialog" @submit.prevent="startMigrate">
        <div class="dialog-head"><span class="dialog-title">{{ t('settings.migrate.title') }}</span></div>
        <div class="dialog-body">
          <div class="field">
            <span class="field-label">{{ t('settings.migrate.newDir') }}</span>
            <div class="input mono" style="word-break: break-all">{{ migrateTarget }}</div>
          </div>
          <div class="field">
            <span class="field-label">{{ t('settings.migrate.dataToMove') }}</span>
            <div class="field-hint">
              {{ t('settings.migrate.sizeNote', { size: formatBytes(storageInfo?.usage?.total || 0) }) }}<template v-if="migrateTargetFree != null">{{ t('settings.migrate.freeNote', { size: formatBytes(migrateTargetFree) }) }}</template>
            </div>
          </div>
          <label class="field" style="display:flex; align-items:center; gap:8px; cursor:pointer">
            <input v-model="migrateFiles" type="checkbox" :disabled="migrating" />
            <span class="field-label" style="margin:0">{{ t('settings.migrate.moveFiles') }}</span>
          </label>
          <p v-if="!migrateFiles" class="field-hint migrate-warn">{{ t('settings.migrate.emptyWarn') }}</p>
          <p class="field-hint">{{ t('settings.migrate.note') }}</p>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" :disabled="migrating" @click="migrateDialog = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="migrating">
            <Loader2 v-if="migrating" :size="12" class="animate-spin" />
            {{ t('settings.migrate.start') }}
          </button>
        </div>
      </form>
    </div>
    <ConfirmDialog
      :open="!!cfgToDelete"
      :title="t('settings.cfg.deleteTitle')"
      :message="cfgDeleteMessage"
      :loading="deletingCfg"
      @confirm="removeCfg(cfgToDelete)"
      @cancel="!deletingCfg && (cfgToDelete = null)"
    />
    <ConfirmDialog
      :open="cliDisconnectConfirm"
      :title="cliDisconnectTitle"
      :message="t(cliAccount?.authenticated ? 'settings.cliAccount.disconnectConfirm' : 'settings.cliAccount.cancelAuthorizationConfirm', { provider: cliProviderName(activeVideoCli) })"
      :confirm-text="cliDisconnectTitle"
      :loading-text="t('settings.cliAccount.disconnecting')"
      :loading="cliDisconnecting"
      @confirm="confirmCliDisconnect"
      @cancel="!cliDisconnecting && (cliDisconnectConfirm = false)"
    />
    <ConfirmDialog
      :open="!!styleToDelete"
      :title="t('settings.styleDelete.title')"
      :message="t('settings.styleDelete.message', { name: styleToDelete?.name })"
      :loading="deletingStyle"
      @confirm="confirmDelStyle"
      @cancel="styleToDelete = null"
    />
    <ConfirmDialog
      :open="!!skillToDelete"
      :title="t('settings.skillDelete.title')"
      :message="t('settings.skillDelete.message', { id: skillToDelete })"
      :loading="deletingSkill"
      @confirm="confirmDelSkill"
      @cancel="skillToDelete = null"
    />
  </div>
</template>

<script setup>
import { Plus, Pencil, Trash2, FileText, ChevronDown, Check, Loader2, Bot, Cpu, Palette, Star, HardDrive, Database, Languages, SunMoon, Film, X, Bell, Users, Activity } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import UpdreamVideoConfigFields from '~/components/UpdreamVideoConfigFields.vue'
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import { useI18n } from 'vue-i18n'
import { activeTasksBoardAPI, aiConfigAPI, api, blackVideoOver10sAPI, promptAPI, promptModeAPI, releaseNotesAPI, skillsAPI, storageAPI, stylePresetAPI } from '~/composables/useApi'
import { useDesktopBridge } from '~/composables/useDesktopBridge'
import { useMigrateState } from '~/composables/useMigrateState'
import { useVideoCliAccount } from '~/composables/useVideoCliAccount'
import { useSiteSession } from '~/composables/useSiteSession'
import { useActiveGroup } from '~/composables/useActiveGroup'
import { useTheme } from '~/composables/useTheme'
import { providerIconUrl } from '~/composables/useProviderIcon'
import { startTour, autoTour } from '~/composables/useTour'
import { libtvVideoModels } from '../../../backend/src/services/libtv-video-models'

const { t } = useI18n()

const showBrandImage = ref(true)
const props = defineProps({ initialTab: String, configId: Number, embedded: Boolean })
const route = useRoute()
const settingsTabs = ['ai', 'prompt-mode', 'tasks-board', 'calls', 'general', 'styles', 'agents', 'storage', 'groups', 'release-notes']
const initialSettingsTab = props.initialTab || route.query.tab
const tab = ref(settingsTabs.includes(initialSettingsTab) ? initialSettingsTab : 'ai')
const activeTasksBadge = ref(0)
const { account: siteAccount } = useSiteSession()
const activeGroupState = useActiveGroup()
const groupEnforce = computed(() => Boolean(activeGroupState.enforce?.value))
const isGroupAdmin = computed(() => Boolean(activeGroupState.administrator?.value))
const activeGroup = computed(() => activeGroupState.activeGroup?.value ?? 'all')
const selectableGroups = computed(() => activeGroupState.selectableGroups?.value ?? [])
const allGroups = computed(() => activeGroupState.allGroups?.value ?? [])
const groupRevision = activeGroupState.revision
const ensureGroupLoaded = () => activeGroupState.ensureLoaded?.() ?? Promise.resolve()
const showCfgGroupTags = computed(() => groupEnforce.value && (isGroupAdmin.value ? allGroups.value.length > 0 : selectableGroups.value.length > 0))
const cfgShareGroupOptions = computed(() => {
  const list = isGroupAdmin.value ? allGroups.value : selectableGroups.value
  return list.map(g => {
    const empty = isGroupAdmin.value && g.memberCount === 0
    return {
      id: g.id,
      label: empty ? `${g.name}（暂无成员）` : g.name,
      disabled: empty,
    }
  })
})
const availableShareGroups = computed(() => cfgShareGroupOptions.value.filter(g => !g.disabled))
const showCfgGroupPicker = computed(() =>
  groupEnforce.value && (isGroupAdmin.value ? allGroups.value.length > 0 : selectableGroups.value.length > 1),
)
function cfgGroupLabels(c) {
  const ids = Array.isArray(c.owner_group_ids) && c.owner_group_ids.length
    ? c.owner_group_ids
    : (c.owner_group_id ? [c.owner_group_id] : [])
  const map = new Map((isGroupAdmin.value ? allGroups.value : selectableGroups.value).map(g => [g.id, g.name]))
  return ids.map(id => map.get(id)).filter(Boolean)
}
function toggleCfgShareGroup(groupId) {
  const idx = cfgForm.owner_group_ids.indexOf(groupId)
  if (idx >= 0) cfgForm.owner_group_ids.splice(idx, 1)
  else cfgForm.owner_group_ids.push(groupId)
}
function selectAllShareGroups() {
  cfgForm.owner_group_ids = availableShareGroups.value.map(g => g.id)
}
const localPublishAccess = ref(null)
const canPublishUpdates = computed(() => siteAccount.value?.administrator ?? (localPublishAccess.value === true))
watch([tab, siteAccount, localPublishAccess], () => {
  if ((tab.value === 'release-notes' || tab.value === 'groups') && (siteAccount.value || localPublishAccess.value !== null) && !canPublishUpdates.value) {
    tab.value = 'ai'
  }
}, { immediate: true })
onMounted(async () => {
  void activeTasksBoardAPI.get().then(res => {
    if (typeof res?.summary?.activeTotal === 'number') activeTasksBadge.value = res.summary.activeTotal
  }).catch(() => {})
  if (siteAccount.value) return
  try { localPublishAccess.value = (await releaseNotesAPI.access()).canPublish === true }
  catch { localPublishAccess.value = false }
})
const baseTabs = computed(() => [
  { id: 'ai', label: t('settings.tabs.ai'), icon: Cpu },
  { id: 'prompt-mode', label: t('settings.tabs.promptMode'), icon: FileText },
  { id: 'tasks-board', label: '任务看板', icon: Activity },
  { id: 'calls', label: '接口调用记录', icon: FileText },
  { id: 'general', label: t('settings.tabs.general'), icon: Languages },
  { id: 'styles', label: t('settings.tabs.styles'), icon: Palette },
  { id: 'agents', label: t('settings.tabs.agents'), icon: Bot },
  { id: 'storage', label: t('settings.tabs.storage'), icon: HardDrive },
  ...(canPublishUpdates.value ? [{ id: 'groups', label: '用户分组', icon: Users }] : []),
  ...(canPublishUpdates.value ? [{ id: 'release-notes', label: t('settings.tabs.releaseNotes'), icon: Bell }] : []),
])

// ===== 全局提示词入参模式 =====
const globalPromptMode = ref('reference-guide')
const promptModeLoading = ref(false), promptModeSaving = ref(false), promptModeLoaded = ref(false)
const promptModeError = ref(''), promptModeSaved = ref(false)
const promptModeOptions = computed(() => [
  { value: 'reference-guide', label: t('settings.promptMode.referenceGuide') },
  { value: 'inline', label: t('settings.promptMode.inline') },
])
let promptModeReadRequest = 0
async function loadPromptMode() {
  if (promptModeSaving.value) return
  const request = ++promptModeReadRequest
  promptModeLoading.value = true
  promptModeLoaded.value = false
  promptModeError.value = ''
  promptModeSaved.value = false
  try {
    const saved = await promptModeAPI.get()
    if (request !== promptModeReadRequest) return
    globalPromptMode.value = saved?.mode === 'inline' ? 'inline' : 'reference-guide'
    promptModeLoaded.value = true
  } catch (error) {
    if (request === promptModeReadRequest) promptModeError.value = error?.message || t('settings.promptMode.loadFailed')
  } finally {
    if (request === promptModeReadRequest) promptModeLoading.value = false
  }
}
async function savePromptMode() {
  if (promptModeLoading.value || promptModeSaving.value || !promptModeLoaded.value) return
  promptModeSaving.value = true
  promptModeSaved.value = false
  promptModeError.value = ''
  try {
    const saved = await promptModeAPI.save(globalPromptMode.value)
    globalPromptMode.value = saved.mode
    promptModeSaved.value = true
    toast.success(t('common.saved'))
  } catch (error) {
    promptModeError.value = error?.message || t('settings.promptMode.saveFailed')
  } finally {
    promptModeSaving.value = false
  }
}
watch(globalPromptMode, () => { promptModeSaved.value = false }, { flush: 'sync' })
watch(tab, active => { if (active === 'prompt-mode') void loadPromptMode() }, { immediate: true })
onBeforeUnmount(() => { promptModeReadRequest++ })

// ===== 大于 10 秒黑屏占位视频开关 =====
const blackVideoOver10s = ref(true)
const blackVideoLoading = ref(false), blackVideoSaving = ref(false), blackVideoLoaded = ref(false)
const blackVideoError = ref('')
let blackVideoReadRequest = 0
async function loadBlackVideoOver10s() {
  if (blackVideoSaving.value) return
  const request = ++blackVideoReadRequest
  blackVideoLoading.value = true
  blackVideoLoaded.value = false
  blackVideoError.value = ''
  try {
    const saved = await blackVideoOver10sAPI.get()
    if (request !== blackVideoReadRequest) return
    blackVideoOver10s.value = saved?.enabled !== false
    blackVideoLoaded.value = true
  } catch (error) {
    if (request === blackVideoReadRequest) blackVideoError.value = error?.message || t('settings.general.blackVideoLoadFailed')
  } finally {
    if (request === blackVideoReadRequest) blackVideoLoading.value = false
  }
}
async function toggleBlackVideoOver10s(next) {
  if (blackVideoLoading.value || blackVideoSaving.value || !blackVideoLoaded.value) return
  const previous = blackVideoOver10s.value
  blackVideoOver10s.value = !!next
  blackVideoSaving.value = true
  blackVideoError.value = ''
  try {
    const saved = await blackVideoOver10sAPI.save(!!next)
    blackVideoOver10s.value = saved.enabled !== false
    toast.success(t('common.saved'))
  } catch (error) {
    blackVideoOver10s.value = previous
    blackVideoError.value = error?.message || t('settings.general.blackVideoSaveFailed')
  } finally {
    blackVideoSaving.value = false
  }
}
watch(tab, active => { if (active === 'general') void loadBlackVideoOver10s() }, { immediate: true })
onBeforeUnmount(() => { blackVideoReadRequest++ })

// ===== AI Service Configs =====
const cfgs = ref([])
const modelLabel = useModelLabel()
const cfgDialog = ref(false)
const cfgEditId = ref(null)
const cfgTesting = ref(false)
const cfgSaving = ref(false)
const cfgTestResult = ref(null)
const cfgToDelete = ref(null)
const deletingCfg = ref(false)
const cfgForm = reactive({ name: '', provider: '', api_key: '', access_key: '', secret_key: '', base_url: '', models: [], service_type: 'text', temperature: '', comfy_timeout: 120, comfy_resolution: 'auto', comfy_width: 1024, comfy_height: 1024, comfy_json: '', owner_group_ids: [] })
const savedJimengAccessKey = ref('')
const isServerVideoCli = provider => provider === 'jimeng' || provider === 'libtv'
const isCanvasImage = provider => provider === 'jimeng-image' || provider === 'libtv-image'
const syncingImages = ref(false)
const toggling = reactive(new Set())
async function syncCanvasImages() {
  if (syncingImages.value) return
  syncingImages.value = true
  try {
    const { synced, errors } = await aiConfigAPI.syncCanvasImages()
    if (synced.length) {
      await loadCfgs()
      toast.success('生图模型已同步，' + synced.map(item => (item.provider === 'jimeng' ? '即梦' : 'LibTV') + ' ' + item.count + ' 个').join('，'))
    }
    if (errors.length) toast.warning(errors.join(' '))
  } catch (e) { toastError(e) }
  finally { syncingImages.value = false }
}
const activeVideoCli = computed(() => cfgDialog.value && isServerVideoCli(cfgForm.provider) ? cfgForm.provider : undefined)
const cfgAccountBinding = ref(null)
const updreamApiKey = ref('')
const updreamProjectId = ref('')
const originalUpdreamProjectId = ref('')
const updreamProjectPatch = computed(() => updreamProjectId.value.trim() === originalUpdreamProjectId.value
  ? {} : { updream_project_id: updreamProjectId.value.trim() })
const savedUpdreamApiKey = ref(false)
const localUpdream = typeof window !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
const missingUpdreamApiKey = computed(() => cfgForm.provider === 'updream' && !localUpdream && !savedUpdreamApiKey.value && !updreamApiKey.value.trim())
const updreamConfigId = computed(() => cfgAccountBinding.value?.provider === 'updream' ? cfgEditId.value : null)
watch(cfgDialog, open => { if (!open) updreamApiKey.value = '' })
watch(() => cfgForm.provider, (provider, previous) => {
  if (previous === 'updream') updreamApiKey.value = ''
  if (provider === 'updream') Object.assign(cfgForm, { api_key: '', access_key: '', secret_key: '', base_url: '' })
}, { flush: 'sync' })
const cfgSavedForAuthorization = ref(false)
const cliDialogAccountId = computed(() => {
  const binding = cfgAccountBinding.value
  return binding?.provider === activeVideoCli.value ? binding?.id : undefined
})
const {
  account: cliAccount, busy: cliBusy, pending: cliPending, error: cliError,
  phone: cliPhone, refresh: refreshCliAccount, authorize: authorizeCli, prepare: prepareCliCanvas,
  canDisconnect: canDisconnectCli, disconnecting: cliDisconnecting, disconnect: disconnectCli,
  accounts: cliAccounts = ref([]),
  assistantDownloadUrl: cliAssistantDownloadUrl = ref(''),
  renameAccount: renameCliAccount,
} = useVideoCliAccount(activeVideoCli, t, { accountId: cliDialogAccountId })
const cliEditingAccountName = ref(false)
const cliAccountName = ref('')
const cliSelectedAccountName = computed(() => cliAccounts.value.find(account => account.id === cliDialogAccountId.value)?.name || '')
function openCliAccountEditor() {
  cliEditingAccountName.value = true
  cliAccountName.value = cliSelectedAccountName.value
}
async function saveCliAccountName() {
  if (await renameCliAccount(cliAccountName.value)) cliEditingAccountName.value = false
}
const {
  open: cliPhoneOpen, number: cliPhoneNumber, code: cliPhoneCode, challenge: cliPhoneChallenge,
  busy: cliPhoneBusy, error: cliPhoneError, expired: cliPhoneExpired, masked: cliMaskedPhone,
  start: startCliPhone, close: closeCliPhone, change: changeCliPhone, send: sendCliPhone, verify: verifyCliPhone,
} = cliPhone
const libtvPhoneInput = ref(null)
const cliConnectButton = ref(null)
const cliDisconnectConfirm = ref(false)
const cliJustDisconnected = ref(false)
watch([activeVideoCli, cliDialogAccountId], () => {
  cliEditingAccountName.value = false
  cliAccountName.value = ''
  cliDisconnectConfirm.value = false
  cliJustDisconnected.value = false
})
const cfgOperationPending = computed(() => cfgSaving.value || cliDisconnecting.value || cliDisconnectConfirm.value)
const cliProviderName = provider => provider === 'jimeng' ? t('settings.jimeng.provider') : 'LibTV'
const cliWebsites = { jimeng: 'https://jimeng.jianying.com/', libtv: 'https://www.liblib.tv/zh' }
const cliDisconnectTitle = computed(() => t(cliAccount.value?.authenticated ? 'settings.cliAccount.disconnect' : 'settings.cliAccount.cancelAuthorization'))
const cfgDeleteMessage = computed(() => {
  const config = cfgToDelete.value
  if (!config) return ''
  const name = config.name || `${config.provider}-${config.service_type}`
  if (config.video_cli_account_id) return t('settings.cliAccount.deleteConfig', { name })
  const multiple = cfgs.value.some(item => item.id !== config.id && item.service_type === 'video' && item.provider === config.provider)
  return t(multiple ? 'settings.cfg.deleteMessage' : 'settings.cfg.deleteLastCli', { name, provider: cliProviderName(config.provider) })
})
watch([cliPhoneOpen, cliPhoneChallenge], ([open]) => {
  if (open) libtvPhoneInput.value?.focus()
}, { flush: 'post' })
function cancelLibTVPhone() {
  closeCliPhone()
  void nextTick(() => cliConnectButton.value?.focus())
}
async function confirmCliDisconnect() {
  if (!cliDisconnectConfirm.value || cliBusy.value || cliPhoneBusy.value || cfgSaving.value) return
  const disconnected = await disconnectCli()
  cliDisconnectConfirm.value = false
  if (!disconnected) return
  cliJustDisconnected.value = true
  void nextTick(() => cliConnectButton.value?.focus())
}
function closeCfgDialog() {
  if (!cfgOperationPending.value) cfgDialog.value = false
}
const cliLabel = key => t(`settings.${activeVideoCli.value}.${key}`)
const cliModelOptions = computed(() => {
  const models = cfgForm.provider === 'libtv' ? libtvVideoModels : cliAccount.value?.models
  return Array.isArray(models) ? models.filter(model => !cfgForm.models.includes(model)) : []
})
const comfyConfigError = ref('')
const comfyResolutionOptions = computed(() => [
  { value: 'auto', label: t('settings.comfyui.autoSize') },
  ...(cfgForm.service_type === 'video'
    ? ['608x320', '320x608', '832x480', '480x832', '1280x736', '736x1280']
    : ['1024x1024', '1344x768', '768x1344', '1536x864', '864x1536'])
    .map(value => ({ value, label: value.replace('x', ' × ') })),
  { value: 'custom', label: t('settings.comfyui.customSize') },
])
function setComfyResolution(value) {
  cfgForm.comfy_resolution = value
  if (value !== 'auto' && value !== 'custom') {
    [cfgForm.comfy_width, cfgForm.comfy_height] = value.split('x').map(Number)
  }
}
const comfyOptionsExample = '{ "maxPixels": 213000, "outputNode": "156" }'
function comfyOptions() {
  if (cfgForm.provider !== 'comfyui') return null
  const options = cfgForm.comfy_json.trim() ? JSON.parse(cfgForm.comfy_json) : {}
  if (!options || Array.isArray(options) || typeof options !== 'object') throw new Error(t('settings.comfyui.invalidJson'))
  delete options.width
  delete options.height
  if (cfgForm.comfy_resolution !== 'auto') {
    const width = Number(cfgForm.comfy_width), height = Number(cfgForm.comfy_height)
    if (![width, height].every(n => Number.isInteger(n) && n >= 32 && n <= 4096 && n % 32 === 0)) throw new Error(t('settings.comfyui.invalidSize'))
    Object.assign(options, { width, height })
  }
  return { ...options, timeoutMinutes: Number(cfgForm.comfy_timeout) }
}
async function importComfyWorkflow(event) {
  comfyConfigError.value = ''
  try {
    const file = event.target.files?.[0]
    if (!file) return
    if (file.size > 5 * 1024 * 1024) throw new Error(t('settings.comfyui.fileSize'))
    const workflow = JSON.parse(await file.text())
    if (!workflow || Array.isArray(workflow) || workflow.nodes || !Object.values(workflow).every(n => n?.class_type && n?.inputs)) throw new Error(t('settings.comfyui.apiFormat'))
    const options = comfyOptions() || {}
    const outputs = Object.entries(workflow).filter(([, n]) => /SaveImage|SaveVideo|VHS_VideoCombine/.test(n.class_type))
    if (outputs.length === 1) options.outputNode = outputs[0][0]
    options.workflow = workflow
    delete options.timeoutMinutes
    delete options.width
    delete options.height
    cfgForm.comfy_json = JSON.stringify(options, null, 2)
    toast.success(t('settings.comfyui.imported'))
  } catch (error) { comfyConfigError.value = error.message }
  event.target.value = ''
}
// 输入框支持回车添加、逗号/换行批量粘贴
const modelInput = ref('')
function addModel() {
  const names = modelInput.value.split(/[,，\n]/).map(s => s.trim()).filter(Boolean)
  for (const n of names) if (!cfgForm.models.includes(n)) cfgForm.models.push(n)
  modelInput.value = ''
}
function onModelPaste(e) {
  const text = e.clipboardData?.getData('text') || ''
  if (!/[,，\n]/.test(text)) return // 单模型走默认粘贴
  e.preventDefault()
  for (const n of text.split(/[,，\n]/).map(s => s.trim()).filter(Boolean)) {
    if (!cfgForm.models.includes(n)) cfgForm.models.push(n)
  }
}
function removeModel(i) { cfgForm.models.splice(i, 1) }
// 服务类型 label/desc 渲染时求值，type 为逻辑值
const serviceTypes = computed(() => [
  { type: 'text', label: t('common.serviceType.text') },
  { type: 'image', label: t('common.serviceType.image') },
  { type: 'video', label: t('common.serviceType.video') },
])
const providers = ['gemini', 'openai', 'volcengine', 'minimax', 'aliyun', 'comfyui']
const providerSelectOptions = computed(() => {
  const available = providers.filter(provider => provider !== 'comfyui' || cfgForm.service_type !== 'text')
    .map(provider => ({ label: provider === 'comfyui' ? 'ComfyUI' : provider, value: provider }))
  if (['text', 'image', 'video'].includes(cfgForm.service_type)) available.push({ label: '302.AI', value: '302ai' })
  if (['text', 'video'].includes(cfgForm.service_type)) available.push({ label: 'AICost', value: 'aicost' })
  if (cfgForm.service_type === 'image') available.push({ label: '火灵灵 · Midjourney', value: 'midjourney' })
  if (cfgForm.service_type === 'video') {
    available.push({ label: '即梦积分', value: 'jimeng' }, { label: '即梦 API', value: 'jimeng-agent' },
      { label: 'LibTV', value: 'libtv' }, { label: 'Updream', value: 'updream' })
  }
  return available
})
const serviceMeta = computed(() => ({
  text: { label: t('common.serviceType.text'), desc: t('settings.ai.meta.text') },
  image: { label: t('common.serviceType.image'), desc: t('settings.ai.meta.image') },
  video: { label: t('common.serviceType.video'), desc: t('settings.ai.meta.video') },
}))
const providerPresets = {
  text: {
    gemini: { label: 'Gemini 官方', baseUrl: 'https://generativelanguage.googleapis.com', models: ['gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-3-flash-preview'] },
    openai: { label: 'OpenAI 官方', baseUrl: 'https://api.openai.com', models: ['deepseek-v4-pro', 'gpt-5.6-terra'] },
    '302ai': { label: '302.AI', baseUrl: 'https://api.302ai.com/v1', models: ['gpt-4o-mini'] },
    aicost: { label: 'AICost', baseUrl: 'https://www.aicost.me', models: [] },
  },
  image: {
    comfyui: { label: 'ComfyUI · Work-Fisher', baseUrl: 'http://127.0.0.1:8188', models: ['wf-image', 'wf-z-image', 'wf-z-scene', 'wf-qwen-image'] },
    gemini: { label: 'Gemini 官方', baseUrl: 'https://generativelanguage.googleapis.com', models: ['gemini-3-pro-image', 'gemini-3.1-flash-image'] },
    openai: { label: 'OpenAI 官方', baseUrl: 'https://api.openai.com', models: ['gpt-image-2'] },
    '302ai': { label: '302.AI', baseUrl: 'https://api.302ai.com/v1', models: ['gpt-image-2'] },
    midjourney: { label: '火灵灵 · Midjourney', baseUrl: 'https://api.hllapi.vip', models: ['mj_imagine', 'mj_blend'] },
  },
  video: {
    comfyui: { label: 'ComfyUI · Work-Fisher H3', baseUrl: 'http://127.0.0.1:8188', models: ['wf-minimax-h3'] },
    aliyun: { label: '阿里云百炼 Wan 3.0', baseUrl: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com', models: ['wan3.0-video', 'wan3.0-video-prime'] },
    volcengine: { label: 'Seedance 2.0 / 2.5 官方', baseUrl: 'https://ark.cn-beijing.volces.com', models: ['doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-2-0-260128', 'doubao-seedance-2-5-260628', 'doubao-seedance-2-5-flash-261115'] },
    agentPlan: { provider: 'volcengine', label: '火山 Agent Plan', baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', models: ['doubao-seedance-2.0-mini', 'doubao-seedance-2.0-fast', 'doubao-seedance-2.0'] },
    minimax: { label: 'MiniMax H3 官方', baseUrl: 'https://api.minimaxi.com', models: ['MiniMax-H3'] },
    '302ai': { label: '302.AI', baseUrl: 'https://api.302ai.com', models: [] },
    aicost: { label: 'AICost', baseUrl: 'https://www.aicost.me', models: [] },
    jimeng: { label: '即梦积分 · 官方 CLI', baseUrl: '', models: ['jimeng-seedance-2.5', 'jimeng-seedance-2.6', 'jimeng-seedance-2.6-flash'] },
    'jimeng-agent': { label: '即梦 API', baseUrl: 'https://jimeng.jianying.com', models: ['seedance25', 'seedance25_flash', 'seedance20', 'seedance20_fast', 'seedance20_mini'] },
    libtv: { label: 'LibTV · 官方 CLI', baseUrl: '', models: libtvVideoModels },
    updream: { label: 'Updream', baseUrl: '', models: [] },
  },
}
function byType(t) { return cfgs.value.filter(c => c.service_type === t) }
function countActive(t) { return byType(t).filter(c => c.is_active).length }
function fmtModel(m) { return Array.isArray(m) ? m.join(', ') : m || '—' }
function presetsByType(type) {
  const group = providerPresets[type] || {}
  return Object.entries(group).map(([key, preset]) => ({ key, provider: key, ...preset }))
}
function selectCfgProvider(provider) {
  if (cfgOperationPending.value || cfgForm.provider === provider) return
  if (isServerVideoCli(provider) || provider === 'jimeng-agent' || provider === 'updream') {
    applyProviderPreset('video', provider)
    return
  }
  if (isServerVideoCli(cfgForm.provider)) cfgForm.models = []
  cfgForm.provider = provider
  cfgTestResult.value = null
}
function applyProviderPreset(type, key) {
  const preset = providerPresets[type]?.[key]
  if (!preset) return
  cfgTestResult.value = null
  cfgForm.provider = preset.provider || key
  cfgForm.comfy_json = ''
  cfgForm.comfy_timeout = 120
  cfgForm.comfy_resolution = 'auto'
  cfgForm.comfy_width = type === 'video' ? 608 : 1024
  cfgForm.comfy_height = type === 'video' ? 320 : 1024
  comfyConfigError.value = ''
  cfgForm.base_url = preset.baseUrl
  cfgForm.models = [...preset.models]
  // 配置名持久化进 DB：用 provider 英文 + 服务类型英文标识拼
  cfgForm.name = key === 'jimeng' ? t('settings.jimeng.provider') : key === 'libtv' ? 'LibTV' : `${preset.label}-${type}`
}

let cfgsLoadVersion = 0
async function loadCfgs() {
  const version = ++cfgsLoadVersion
  try {
    const list = await aiConfigAPI.list()
    if (version === cfgsLoadVersion) cfgs.value = list
  } catch (e) { toastError(e) }
}

// ===== 默认模型选择 =====
function defaultModelOf(type) {
  const config = cfgs.value.find(c => c.service_type === type && c.global_default_model)
  return config ? { configId: config.id, model: config.global_default_model } : null
}
function globalDefaultOptions(type) {
  const configs = cfgs.value.filter(c => c.service_type === type && c.is_active && c.global_default_eligible && Array.isArray(c.model))
  return configs.flatMap(c => {
    const name = c.name || c.provider
    const suffix = configs.filter(other => (other.name || other.provider) === name).length > 1 ? ` #${c.id}` : ''
    return [...new Set(c.model.filter(m => typeof m === 'string' && m.trim()))].map(model => ({
      value: `${c.id}/${model}`, label: `${name}${suffix} · ${c.image_model_labels?.[model] || modelLabel(model)}`, configId: c.id, model,
    }))
  })
}
function defaultModelKey(type) {
  const current = defaultModelOf(type)
  return current ? `${current.configId}/${current.model}` : ''
}
function isDefaultModel(type, c, m) {
  const d = defaultModelOf(type)
  return !!d && d.configId === c.id && d.model === m
}
const defaultSaving = ref(false)
async function setDefaultModel(type, key) {
  const selected = globalDefaultOptions(type).find(option => option.value === key)
  if (defaultSaving.value || !selected || defaultModelKey(type) === key) return
  defaultSaving.value = true
  try {
    await aiConfigAPI.setDefault(type, { configId: selected.configId, model: selected.model })
    toast.success(t('settings.ai.defaultModelSwitched', { type: serviceMeta.value[type].label, model: selected.model }))
    await loadCfgs()
  } catch (e) {
    toastError(e)
  } finally {
    defaultSaving.value = false
  }
}
async function toggleCfg(c, event) {
  if (toggling.has(c.id)) return
  const input = event?.target
  toggling.add(c.id)
  try {
    await aiConfigAPI.update(c.id, { is_active: !c.is_active })
    await loadCfgs()
  } catch (e) {
    if (input) input.checked = c.is_active
    toastError(e)
  } finally { toggling.delete(c.id) }
}
const imageEditor = ref(null)
const savingImageEditor = ref(false)
const filteredImages = computed(() => {
  const editor = imageEditor.value
  if (!editor) return []
  const query = editor.query.trim().toLowerCase()
  return editor.models.filter(m => (m.name + ' ' + m.id).toLowerCase().includes(query))
})
function selectFilteredImages(selected) {
  const ids = new Set(imageEditor.value.selected)
  for (const { id } of filteredImages.value) {
    if (selected) ids.add(id)
    else ids.delete(id)
  }
  imageEditor.value.selected = [...ids]
}
function closeImageEditor() {
  if (!savingImageEditor.value) imageEditor.value = null
}
async function saveImageEditor() {
  const editor = imageEditor.value
  if (!editor || savingImageEditor.value || !editor.selected.length || !editor.name.trim()) return
  savingImageEditor.value = true
  try {
    await aiConfigAPI.update(editor.id, { name: editor.name.trim(), model: editor.selected })
    await loadCfgs()
    imageEditor.value = null
    toast.success('已更新生图模型')
  } catch (e) { toastError(e) }
  finally { savingImageEditor.value = false }
}
function requestCfgDeletion(config) {
  if (deletingCfg.value) return
  if (config.service_type === 'video' && isServerVideoCli(config.provider)) cfgToDelete.value = config
  else void removeCfg(config)
}
async function removeCfg(config) {
  if (!config || deletingCfg.value) return
  deletingCfg.value = true
  try {
    await aiConfigAPI.del(config.id)
    cfgs.value = cfgs.value.filter(item => item.id !== config.id)
    cfgToDelete.value = null
    toast.success(t('index.deleted'))
    await loadCfgs()
  } catch (error) {
    cfgToDelete.value = null
    toastError(error)
  } finally {
    deletingCfg.value = false
  }
}
function defaultShareGroupIdsForNewCfg() {
  if (!showCfgGroupPicker.value) return []
  const current = activeGroup.value
  if (current && current !== 'all' && current !== 'ungrouped' && availableShareGroups.value.some(g => g.id === current)) {
    return [current]
  }
  if (!isGroupAdmin.value && availableShareGroups.value.length) {
    return [availableShareGroups.value[0].id]
  }
  return []
}
function startAddCfg(t) {
  cfgEditId.value = null
  updreamApiKey.value = ''
  updreamProjectId.value = originalUpdreamProjectId.value = ''
  savedUpdreamApiKey.value = false
  savedJimengAccessKey.value = ''
  cfgAccountBinding.value = null
  cfgSavedForAuthorization.value = false
  cfgTestResult.value = null
  Object.assign(cfgForm, { name: '', provider: '', api_key: '', access_key: '', secret_key: '', base_url: '', models: [], service_type: t, temperature: '', comfy_timeout: 120, comfy_resolution: 'auto', comfy_width: t === 'video' ? 608 : 1024, comfy_height: t === 'video' ? 320 : 1024, comfy_json: '', owner_group_ids: defaultShareGroupIdsForNewCfg() })
  comfyConfigError.value = ''
  const firstPreset = presetsByType(t)[0]
  if (firstPreset) applyProviderPreset(t, firstPreset.key)
  cfgDialog.value = true
}
function startEditCfg(c) {
  if (isCanvasImage(c.provider)) {
    imageEditor.value = {
      id: c.id, name: c.name, query: '', platform: c.provider === 'jimeng-image' ? '即梦' : 'LibTV',
      models: Object.entries(c.image_model_labels || {}).map(([id, name]) => ({ id, name })),
      selected: [...c.model], defaultModel: c.global_default_model,
    }
    return
  }
  comfyConfigError.value = ''
  cfgEditId.value = c.id
  updreamApiKey.value = ''
  updreamProjectId.value = originalUpdreamProjectId.value = c.provider === 'updream' ? c.updream_project_id || '' : ''
  savedUpdreamApiKey.value = c.provider === 'updream' && c.has_api_key === true
  savedJimengAccessKey.value = c.provider === 'jimeng-agent' ? (c.access_key || '') : ''
  cfgAccountBinding.value = { provider: c.provider, id: c.video_cli_account_id }
  cfgSavedForAuthorization.value = false
  cfgTestResult.value = null
  const existingGroupIds = Array.isArray(c.owner_group_ids) && c.owner_group_ids.length
    ? [...c.owner_group_ids]
    : (c.owner_group_id ? [c.owner_group_id] : [])
  Object.assign(cfgForm, {
    name: c.name || '',
    provider: c.provider,
    api_key: c.provider === 'updream' ? '' : c.api_key || '',
    access_key: c.access_key || '',
    secret_key: '',
    base_url: c.base_url || '',
    models: Array.isArray(c.model) ? [...c.model] : String(c.model || '').split(',').map(s => s.trim()).filter(Boolean),
    service_type: c.service_type,
    temperature: c.temperature ?? '',
    comfy_timeout: c.comfyui?.timeoutMinutes ?? 120,
    comfy_resolution: c.comfyui?.width && c.comfyui?.height ? 'custom' : 'auto',
    comfy_width: c.comfyui?.width ?? (c.service_type === 'video' ? 608 : 1024),
    comfy_height: c.comfyui?.height ?? (c.service_type === 'video' ? 320 : 1024),
    comfy_json: c.comfyui ? JSON.stringify(Object.fromEntries(Object.entries(c.comfyui).filter(([key]) => !['timeoutMinutes', 'width', 'height'].includes(key))), null, 2) : '',
    owner_group_ids: existingGroupIds,
  })
  cfgDialog.value = true
}
async function testCfgPayload(payload) {
  cfgTesting.value = true
  try {
    cfgTestResult.value = await aiConfigAPI.test(payload)
    if (cfgTestResult.value.ok) toast.success(t('settings.cfg.reachable'))
    else toast.warning(t('settings.cfg.unreachable'))
  } catch (e) {
    toastError(e)
  } finally {
    cfgTesting.value = false
  }
}
async function testDraftCfg() {
  if (cfgForm.provider === 'updream') {
    if (missingUpdreamApiKey.value) { toast.warning(t('settings.updream.keyRequired')); return }
    const apiKey = updreamApiKey.value.trim()
    return testCfgPayload({ service_type: 'video', provider: 'updream', model: [...cfgForm.models], ...updreamProjectPatch.value,
      ...(apiKey && { api_key: apiKey }), ...(updreamConfigId.value && { config_id: updreamConfigId.value }) })
  }
  let comfyui
  try { comfyui = comfyOptions(); comfyConfigError.value = '' }
  catch (error) { comfyConfigError.value = error.message; return }
  await testCfgPayload({
    service_type: cfgForm.service_type,
    provider: cfgForm.provider,
    api_key: cfgForm.api_key,
    base_url: cfgForm.base_url,
    model: [...cfgForm.models],
    comfyui,
    ...(cliDialogAccountId.value && { video_cli_account_id: cliDialogAccountId.value }),
  })
}
async function testExistingCfg(c) {
  startEditCfg(c)
  if (c.provider === 'updream') return testDraftCfg()
  await testCfgPayload({
    service_type: c.service_type,
    provider: c.provider,
    api_key: c.api_key || '',
    base_url: c.base_url || '',
    model: Array.isArray(c.model) ? c.model : [],
    comfyui: c.comfyui,
  })
}
async function saveCfg() {
  if (cfgOperationPending.value) return
  if (!cfgForm.provider) { toast.warning(t('settings.cfg.providerRequired')); return }
  if (missingUpdreamApiKey.value) { toast.warning(t('settings.updream.keyRequired')); return }
  if (cfgForm.provider === 'jimeng-agent' && (!cfgForm.access_key || (!cfgEditId.value && !cfgForm.secret_key))) {
    toast.warning('请填写即梦 API 的 Access Key 和 Secret Key'); return
  }
  if (cfgForm.provider === 'jimeng-agent' && !cfgForm.secret_key && cfgForm.access_key !== savedJimengAccessKey.value) {
    toast.warning('更换 Access Key 时请同时填写 Secret Key'); return
  }
  const models = [...cfgForm.models]
  const temperature = cfgForm.temperature === '' || cfgForm.temperature === null ? null : Number(cfgForm.temperature)
  if (temperature !== null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    toast.warning(t('settings.cfg.tempInvalid')); return
  }
  cfgSaving.value = true
  try {
    const comfyui = comfyOptions()
    comfyConfigError.value = ''
    const isCli = isServerVideoCli(cfgForm.provider)
    const updreamKey = updreamApiKey.value.trim()
    const payload = {
      name: cfgForm.name,
      provider: cfgForm.provider,
      ...(cfgForm.provider === 'updream'
        ? { base_url: '', ...updreamProjectPatch.value, ...(updreamKey && { api_key: updreamKey }) }
        : { base_url: isCli ? '' : cfgForm.base_url,
          api_key: isCli ? '' : cfgForm.provider === 'jimeng-agent'
            ? (cfgForm.secret_key ? JSON.stringify({ accessKey: cfgForm.access_key, secretKey: cfgForm.secret_key }) : '')
            : cfgForm.api_key }),
      model: models,
      temperature,
      comfyui,
      ...(showCfgGroupPicker.value && { owner_group_ids: [...cfgForm.owner_group_ids] }),
    }
    const needsAuthorization = isCli && !cliDialogAccountId.value
    const saved = cfgEditId.value
      ? await aiConfigAPI.update(cfgEditId.value, payload)
      : await aiConfigAPI.create({ ...payload, service_type: cfgForm.service_type, name: cfgForm.name || `${cfgForm.provider}-${cfgForm.service_type}` })
    if (needsAuthorization && saved?.video_cli_account_id) {
      cfgEditId.value = saved.id
      cfgAccountBinding.value = { provider: cfgForm.provider, id: saved.video_cli_account_id }
      cfgSavedForAuthorization.value = true
    } else {
      cfgDialog.value = false
    }
    toast.success(t('common.saved'))
    void loadCfgs()
  } catch (e) {
    if (cfgForm.provider === 'comfyui') comfyConfigError.value = e.message
    toastError(e)
  } finally {
    cfgSaving.value = false
  }
}

// ===== Agent Configs =====
const agentCfgs = ref([])
const agentPane = ref('prompt')   // 右侧子 tab：prompt | skills
const agentSaving = ref(false)
const agentSaved = ref(null)
const agentForm = reactive({ system_prompt: '' })

const agentDefs = computed(() => [
  { type: 'script_rewriter', label: t('settings.agents.scriptRewriter'), icon: '📝' },
  { type: 'extractor', label: t('settings.agents.extractor'), icon: '🔍' },
  { type: 'storyboard_breaker', label: t('settings.agents.storyboardBreaker'), icon: '🎬' },
  { type: 'prompt_generator', label: t('settings.agents.promptGenerator'), icon: '🖼' },
])

function getAgentCfg(type) {
  return agentCfgs.value.find(a => a.agent_type === type)
}


async function loadAgents() {
  try { agentCfgs.value = await promptAPI.list() }
  catch (e) { toastError(e) }
}

async function loadAgentPrompt(type) {
  try {
    const cfg = await promptAPI.get(type)
    if (selectedAgent.value === type) {
      agentForm.system_prompt = cfg.system_prompt || ''
    }
    agentSaved.value = null
  } catch (e) { toastError(e) }
}

async function resetAgentPrompt(type) {
  try {
    await promptAPI.reset(type)
    await loadAgents()
    const cfg = await promptAPI.get(type)
    agentForm.system_prompt = cfg.system_prompt || ''
    toast.success(t('settings.agents.promptReset'))
  } catch (e) { toastError(e) }
}

async function saveAgentCfg(type) {
  agentSaving.value = true
  agentSaved.value = null
  try {
    await promptAPI.update(type, {
      name: agentDefs.value.find(a => a.type === type)?.label || type,
      system_prompt: agentForm.system_prompt,
    })
    await loadAgents()
    agentSaved.value = type
    toast.success(t('settings.agents.saved', { agent: agentDefs.value.find(a => a.type === type)?.label }))
    setTimeout(() => { if (agentSaved.value === type) agentSaved.value = null }, 3000)
  } catch (e) {
    toastError(e)
  } finally {
    agentSaving.value = false
  }
}

// ===== Skills =====
const selectedAgent = ref('script_rewriter')
const allSkills = ref([])   // { id, name, description }[]
const editingSkill = ref(null)
const skillContent = ref('')
const skillSaving = ref(false)
const skillSaved = ref(null)
const addSkillDialog = ref(false)
const newSkillForm = reactive({ id: '', name: '', description: '' })

const selectedAgentType = computed(() => selectedAgent.value)
const selectedAgentLabel = computed(() => agentDefs.value.find(a => a.type === selectedAgent.value)?.label || '')
const selectedAgentIcon = computed(() => agentDefs.value.find(a => a.type === selectedAgent.value)?.icon || '')

// Agent 提示词和技能使用中文版本。
const promptFileName = computed(() => `workspace/prompts/${selectedAgent.value}.md`)
const skillFileName = 'SKILL.md'

// ===== 通用：外观主题（localStorage 持久化，即时生效） =====
const { themeMode, setThemeMode } = useTheme()
const themeOptions = computed(() => [
  { value: 'light', label: t('settings.general.appearanceLight') },
  { value: 'dark', label: t('settings.general.appearanceDark') },
  { value: 'system', label: t('settings.general.appearanceSystem') },
])

// agent type 用下划线（script_rewriter），skill 目录按 Mastra 规范用连字符（script-rewriter）
const skillDirOf = (type) => type.replace(/_/g, '-')
const skillBelongsTo = (skillId, type) => {
  const dir = skillDirOf(type)
  return skillId === dir || skillId.startsWith(dir + '/')
}

function agentSkillCount(type) {
  return allSkills.value.filter(s => skillBelongsTo(s.id, type)).length
}

const currentSkills = computed(() =>
  allSkills.value.filter(s => skillBelongsTo(s.id, selectedAgent.value))
)

async function loadAllSkills() {
  try { allSkills.value = await skillsAPI.list() }
  catch (e) { toastError(e) }
}

async function selectAgent(type) {
  if (selectedAgent.value !== type) {
    selectedAgent.value = type
    editingSkill.value = null
  }
  await loadAgentPrompt(type)
}

function startAddSkill() {
  newSkillForm.id = ''
  newSkillForm.name = ''
  newSkillForm.description = ''
  addSkillDialog.value = true
}

async function confirmAddSkill() {
  if (!newSkillForm.id) return
  const skillId = `${skillDirOf(selectedAgent.value)}/${newSkillForm.id}`
  try {
    await skillsAPI.create({ id: skillId, name: newSkillForm.name, description: newSkillForm.description })
    addSkillDialog.value = false
    await loadAllSkills()
    toast.success(t('settings.skills.created'))
  } catch (e) {
    toastError(e)
  }
}

const skillToDelete = ref(null)
const deletingSkill = ref(false)

async function confirmDelSkill() {
  const id = skillToDelete.value
  if (!id) return
  try {
    deletingSkill.value = true
    await skillsAPI.del(id)
    if (editingSkill.value === id) editingSkill.value = null
    await loadAllSkills()
    skillToDelete.value = null
    toast.success(t('index.deleted'))
  } catch (e) {
    toastError(e)
  } finally {
    deletingSkill.value = false
  }
}

async function toggleSkillEdit(id) {
  if (editingSkill.value === id) { editingSkill.value = null; return }
  try {
    const res = await skillsAPI.get(id)
    skillContent.value = res.content
    skillSaved.value = null
    editingSkill.value = id
  } catch (e) { toastError(e) }
}

async function saveSkill(id) {
  skillSaving.value = true
  skillSaved.value = null
  try {
    await skillsAPI.update(id, skillContent.value)
    await loadAllSkills()
    skillSaved.value = id
    toast.success(t('common.saved'))
    setTimeout(() => { if (skillSaved.value === id) skillSaved.value = null }, 3000)
  } catch (e) {
    toastError(e)
  } finally {
    skillSaving.value = false
  }
}

// ===== Style Presets =====
const stylePresets = ref([])
const styleDialog = ref(false)
const styleEditId = ref(null)
const styleForm = reactive({ name: '', value: '', prompt: '', description: '', sort_order: 0 })

async function loadStylePresets() {
  try { stylePresets.value = await stylePresetAPI.list(true) } catch (e) { toastError(e) }
}

async function toggleStyle(p) {
  try {
    await stylePresetAPI.update(p.id, { is_active: !p.is_active })
    loadStylePresets()
  } catch (e) { toastError(e) }
}

const styleToDelete = ref(null)
const deletingStyle = ref(false)

async function confirmDelStyle() {
  const p = styleToDelete.value
  if (!p) return
  try {
    deletingStyle.value = true
    await stylePresetAPI.del(p.id)
    styleToDelete.value = null
    toast.success(t('index.deleted'))
    loadStylePresets()
  } catch (e) {
    toastError(e)
  } finally {
    deletingStyle.value = false
  }
}

function startAddStyle() {
  styleEditId.value = null
  Object.assign(styleForm, {
    name: '', value: '', prompt: '', description: '',
    sort_order: (stylePresets.value.at(-1)?.sort_order ?? 0) + 1,
  })
  styleDialog.value = true
}

function startEditStyle(p) {
  styleEditId.value = p.id
  Object.assign(styleForm, {
    name: p.name,
    value: p.value,
    prompt: p.prompt,
    description: p.description || '',
    sort_order: p.sort_order ?? 0,
  })
  styleDialog.value = true
}

async function saveStyle() {
  if (!styleForm.name?.trim() || (!styleEditId.value && !styleForm.value?.trim())) {
    toast.warning(t('settings.styleDialog.required'))
    return
  }
  try {
    if (styleEditId.value) {
      await stylePresetAPI.update(styleEditId.value, {
        name: styleForm.name,
        prompt: styleForm.prompt ?? '',
        description: styleForm.description,
        sort_order: styleForm.sort_order,
      })
    } else {
      await stylePresetAPI.create({ ...styleForm, prompt: styleForm.prompt ?? '' })
    }
    styleDialog.value = false
    toast.success(t('common.saved'))
    loadStylePresets()
  } catch (e) { toastError(e) }
}

onMounted(async () => {
  const editConfigId = Number(props.configId || useRoute().query.config)
  await ensureGroupLoaded?.()
  loadCfgs().then(() => {
    const config = cfgs.value.find(c => c.id === editConfigId)
    if (config) { tab.value = 'ai'; startEditCfg(config) }
  })
  loadAgents(); loadAllSkills(); loadAgentPrompt(selectedAgent.value); loadStylePresets()
})
watch(groupRevision, () => { void loadCfgs() })

// ===== 应用内引导（设置页） =====
const SETTINGS_TOUR = [
  { element: '.nav-item:has(.lucide-cpu), .nav-item:nth-of-type(1)', titleKey: 'tour.settings.nav.title', descKey: 'tour.settings.nav.desc', popoverSide: 'right' },
]
onMounted(() => { if (!props.embedded) setTimeout(() => autoTour('settings', SETTINGS_TOUR, t), 800) })
function replaySettingsTour() { startTour('settings', SETTINGS_TOUR, t) }

// ===== 存储位置 =====
const desktopBridge = useDesktopBridge()
const { begin: beginMigrate, update: updateMigrate, end: endMigrate } = useMigrateState()

const storageInfo = ref(null)
const migrateDialog = ref(false)
const migrateTarget = ref('')
const migrateTargetFree = ref(null)
const migrateFiles = ref(true)
const migrating = ref(false)

const isDesktopMode = computed(() => storageInfo.value?.mode === 'desktop' && !!desktopBridge)

let usagePollTimer = null

function stopUsagePoll() {
  if (usagePollTimer) { clearInterval(usagePollTimer); usagePollTimer = null }
}

async function loadStorage() {
  try {
    storageInfo.value = await storageAPI.info()
    // 占用为空或统计已过期时 2s 轮询至新鲜（后端 stale-while-revalidate）
    stopUsagePoll()
    if (storageInfo.value?.usageStale || !storageInfo.value?.usage) {
      usagePollTimer = setInterval(async () => {
        try {
          storageInfo.value = await storageAPI.info()
          if (storageInfo.value?.usage && !storageInfo.value?.usageStale) stopUsagePoll()
        } catch { /* 轮询错误静默 */ }
      }, 2000)
    }
  } catch (e) { toastError(e, { fallback: 'settings.storage.loadFailed' }) }
}

watch(tab, (active) => {
  if (active === 'storage') loadStorage()
  else stopUsagePoll()
}, { immediate: true })

async function pickTarget() {
  if (!desktopBridge) return
  const res = await desktopBridge.pickDirectory()
  if (res.canceled) return
  if (!res.ok || !res.path) { toastError(res.error, { fallback: 'settings.migrate.pickFailed' }); return }
  migrateTarget.value = res.path
  migrateTargetFree.value = res.freeBytes ?? null
  migrateFiles.value = true
  migrateDialog.value = true
}

async function startMigrate() {
  if (!desktopBridge || !migrateTarget.value) return
  migrating.value = true
  beginMigrate()
  try {
    await desktopBridge.startMigration({ targetDir: migrateTarget.value, migrateFiles: migrateFiles.value })
    // 成功的完成提示与页面刷新由全局进度订阅（app.vue）处理
  } catch (e) {
    endMigrate()
    toastError(e, { fallback: 'settings.migrate.failed' })
  } finally {
    migrating.value = false
    migrateDialog.value = false
    stopUsagePoll()
  }
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '—'
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${n} B`
}

watch(tab, (t) => {
  // 进入 Agent 页时重载配置
  if (t === 'agents') {
    loadAgentPrompt(selectedAgent.value)
    loadAllSkills()
  }
})

onBeforeUnmount(stopUsagePoll)
</script>

<style scoped>
.settings-page { display: flex; flex-direction: column; height: 100%; background: var(--bg-base); }

.settings-layout { display: flex; flex: 1; min-height: 0; }

.settings-nav {
  width: 220px; flex-shrink: 0; padding: 16px 12px 16px; border-right: 1px solid var(--border);
  display: flex; flex-direction: column; gap: 14px;
}
.nav-group { display: flex; flex-direction: column; gap: 2px; }
.nav-group-label {
  font-size: 11px; font-weight: 650; color: var(--text-3);
  letter-spacing: 0.06em; padding: 8px 12px 4px;
}
.nav-item {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 12px; font-size: 13px; font-weight: 550;
  border: none; border-radius: var(--radius); background: transparent; color: var(--text-1);
  cursor: pointer; transition: all 0.16s var(--ease-out); text-align: left; width: 100%;
}
.nav-item:hover { background: var(--bg-hover); color: var(--text-0); }
.nav-item.active { background: var(--accent-bg); color: var(--accent-text); font-weight: 650; }
.nav-live-badge {
  margin-left: auto;
  min-width: 18px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent-gradient, var(--accent));
  color: var(--on-accent, #fff);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
}
.nav-item:focus-visible { outline: none; box-shadow: 0 0 0 3.5px var(--button-focus); }

.settings-content { flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.settings-scroll { height: 100%; overflow-y: auto; padding: 20px 28px 48px; animation: fadeUp 0.3s var(--ease-out); }
/* 各分组卡片之间的间距（通用页外观等） */
.settings-scroll > .card + .card { margin-top: 14px; }
/* 宽屏下内容列限宽居中，两侧留出呼吸空间 */
.settings-scroll > * { max-width: 1080px; margin-left: auto; margin-right: auto; }
.settings-head { margin-bottom: 20px; }
.settings-title { font-size: 22px; font-weight: 800; letter-spacing: -0.02em; }
.settings-desc { font-size: 13px; color: var(--text-2); margin-top: 6px; }

.setup-title { font-size: 15px; font-weight: 700; color: var(--text-0); }
.setup-desc { font-size: 12.5px; color: var(--text-2); margin-bottom: 14px; }
/* 模型标签编辑器（配置弹窗） */
.model-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.model-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 7px;
  font-size: 12px;
  color: var(--text-2);
  background: var(--bg-2);
  user-select: none;
}
.model-chip-x {
  display: inline-flex;
  align-items: center;
  padding: 1px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}
.model-chip-x:hover { color: var(--error); background: var(--bg-3); }
.model-add-row { display: flex; gap: 8px; }
.model-add-row .input { flex: 1; }

/* 手动模板 */
.setup-panel { padding: 18px 20px; margin-bottom: 16px; }
.setup-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.setup-panel-head.compact { margin-bottom: 12px; }
.template-row { display: flex; flex-wrap: wrap; gap: 8px; }
.template-type-chip {
  min-height: var(--button-height-sm);
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-pill);
  background: var(--button-bg);
  color: var(--text-1);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: all 0.16s var(--ease-out);
}
.template-type-chip:hover { background: var(--button-bg-hover); color: var(--text-0); }
.template-type-chip:focus-visible { outline: none; box-shadow: 0 0 0 3.5px var(--button-focus); }

/* ===== 分段选择器 ===== */
.lang-picker { display: flex; gap: 2px; padding: 3px; border-radius: var(--radius-pill); background: var(--overlay-track); }
.lang-option {
  min-height: 30px;
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: all 0.16s var(--ease-out);
  white-space: nowrap;
}
.lang-option:hover { color: var(--text-0); }
.lang-option.on { background: var(--seg-active-bg); color: var(--text-0); box-shadow: 0 1px 4px rgba(0,0,0,0.1); }
.lang-option:focus-visible { outline: none; box-shadow: 0 0 0 3.5px var(--button-focus); }

/* 按服务类型分组的配置卡 */
.sections { display: flex; flex-direction: column; gap: 16px; }
.svc-group { overflow: hidden; }
.svc-group-head {
  display: flex; align-items: center; gap: 10px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border);
}
.svc-group-heading { min-width: 0; }
.svc-group-title { font-size: 14px; font-weight: 700; color: var(--text-0); }
.svc-group-sub { font-size: 11.5px; color: var(--text-3); margin-top: 2px; }
.global-default-picker { display: grid; gap: 6px; padding: 12px 20px; border-bottom: 1px solid var(--border); }
.global-default-picker :deep(.base-select) { max-width: 540px; }
.config-row { display: flex; align-items: center; gap: 12px; padding: 12px 20px; }
.config-row + .config-row { border-top: 1px solid var(--border); }
.provider-badge {
  width: 36px; height: 36px; border-radius: 10px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  font-weight: 700; font-size: 14px; color: var(--on-accent);
  background: var(--accent);
  box-shadow: 0 1px 4px rgba(0,0,0,0.12);
}
.provider-badge[data-provider="openai"] { background: #10a37f; }
.provider-badge[data-provider="gemini"] { background: #4285f4; }
.provider-badge[data-provider="volcengine"] { background: #ff5c39; }
/* 有厂商图标时用中性底，彩色图标直接展示 */
.provider-badge.has-icon { background: var(--bg-2); }
.provider-badge-icon { width: 20px; height: 20px; object-fit: contain; }
.config-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.config-line { display: flex; align-items: center; gap: 8px; min-width: 0; }
.config-name { font-size: 13.5px; font-weight: 650; color: var(--text-0); }
.config-sub { font-size: 11.5px; color: var(--text-3); }
.config-models { display: flex; flex-wrap: wrap; gap: 4px; margin: 3px 0; }
.cfg-model-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--text-2);
  font-size: 10.5px;
}
.cfg-model-chip.is-default {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--accent);
  font-weight: 600;
}
.cfg-model-star { fill: currentColor; }
.config-empty { font-size: 12px; color: var(--text-3); padding: 14px 20px; }
.config-switch { display: inline-flex; flex-shrink: 0; cursor: pointer; }
.config-switch input:focus-visible + .switch { box-shadow: 0 0 0 3.5px var(--button-focus); }
.config-switch input:disabled + .switch { opacity: .55; cursor: not-allowed; }
.image-filter { display: flex; gap: 8px; align-items: center; }
.image-filter .input { min-width: 0; flex: 1; }
.image-choices {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(245px, 100%), 1fr)); gap: 8px;
  overflow-y: auto; min-height: 110px; max-height: 41vh; flex: 0 1 auto; padding-right: 4px;
}
.image-choice {
  display: flex; align-items: center; gap: 10px; padding: 10px 12px; cursor: pointer;
  border: 1px solid var(--border); border-radius: 9px; min-width: 0;
}
.image-choice.chosen { border-color: var(--accent); background: var(--accent-bg); }
.image-choice input { accent-color: var(--accent); width: 15px; height: 15px; flex-shrink: 0; }
.image-choice span { display: grid; gap: 3px; min-width: 0; overflow-wrap: anywhere; }
.image-choice strong { font-size: 13px; font-weight: 600; }
.image-choice small { font-size: 11px; color: var(--text-3); }
.image-choice svg { color: var(--accent); fill: currentColor; margin-left: auto; }
.btn-icon.btn-sm { width: 30px; min-width: 30px; height: 30px; min-height: 30px; }

/* Agent */
.agent-card { overflow: hidden; }
.agent-type-badge {
  width: 36px; height: 36px; border-radius: 10px;
  background: var(--accent-bg); color: var(--accent-text);
  display: flex; align-items: center; justify-content: center;
  font-size: 16px; flex-shrink: 0;
}
.agent-card-body { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 12px; }
/* tab 头在上，body 不再需要顶边框（头自带 border-bottom） */
.agent-card-foot { display: flex; align-items: center; gap: 8px; padding-top: 4px; }

/* Agent 右侧子 tab（System Prompt / Skills）：作为卡片头，与卡片同宽，不再单独悬浮 */
.agent-pane-tabs {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
}
.agent-pane-tabs-wrap .agent-pane-tabs { border-bottom: 1px solid var(--border); }
.agent-pane-tabs-wrap { padding: 0; margin-bottom: 14px; overflow: hidden; }
.agent-pane-tabs-nav {
  display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; padding: 3px;
  background: var(--bg-1); border: 1px solid var(--border); border-radius: 10px;
}
.agent-pane-tab {
  padding: 5px 18px; border: none; border-radius: 7px;
  background: transparent; color: var(--text-2);
  font: 600 12px var(--font-body); cursor: pointer;
  white-space: nowrap; text-align: center;
  transition: background 0.15s, color 0.15s;
}
.agent-pane-tab:hover { color: var(--text-0); }
.agent-pane-tab.active { background: var(--accent-bg); color: var(--accent-text); }

/* 编辑器尽量占满剩余视口高度，仍可手动拖拽 */
.agent-prompt-input { min-height: max(320px, calc(100vh - 340px)); resize: vertical; }
.skill-content-input { min-height: max(300px, calc(100vh - 420px)); resize: vertical; }

/* Skills 布局 */
.skills-layout { display: flex; height: 100%; overflow: hidden; }
.skills-agent-list {
  width: 210px; flex-shrink: 0; border-right: 1px solid var(--border);
  display: flex; flex-direction: column; gap: 4px;
  overflow-y: auto; padding: 20px 10px 16px;  /* 顶 padding 与右侧标题行起点对齐 */
}
.skills-agent-title {
  font-size: 11px; font-weight: 650; letter-spacing: 0.06em;
  color: var(--text-3); padding: 8px 10px 4px;
}
.skills-agent-item {
  display: flex; align-items: center; gap: 8px;
  padding: 7px 10px; font-size: 13px; font-weight: 550; cursor: pointer;
  border: none; border-radius: var(--radius); background: transparent; color: var(--text-1);
  transition: all 0.16s var(--ease-out); width: 100%; text-align: left;
}
.skills-agent-item:hover { background: var(--bg-hover); color: var(--text-0); }
.skills-agent-item.active { background: var(--accent-bg); color: var(--accent-text); font-weight: 650; }
.skills-agent-item:focus-visible { outline: none; box-shadow: 0 0 0 3.5px var(--button-focus); }
.skills-agent-item .agent-type-badge { width: 26px; height: 26px; border-radius: 8px; font-size: 13px; }
.skills-agent-label { flex: 1; min-width: 0; }
.skill-count-badge {
  font-size: 10px; font-weight: 700; font-family: var(--font-mono);
  background: var(--bg-active); color: var(--text-2);
  padding: 1px 6px; border-radius: 99px;
}
.skills-agent-item.active .skill-count-badge { background: var(--accent-bg); color: var(--accent-text); }
.skills-main { flex: 1; min-width: 0; }
.skills-head {
  display: flex;
  align-items: flex-start;   /* 以标题块顶部为基线，徽章/按钮对齐标题第一行 */
  gap: 12px;
}
.skills-head .settings-title { line-height: 26px; }
.skills-head .btn { margin-top: -2px; }  /* 视觉上与标题第一行居中（按钮比标题行高） */
.skills-head-badge { width: 32px; height: 32px; font-size: 16px; }
.skills-head-copy { min-width: 0; }
.skills-empty { padding: 48px 24px; text-align: center; }
.skills-empty-icon {
  width: 56px; height: 56px; border-radius: 16px; margin: 0 auto 12px;
  background: var(--accent-bg); color: var(--accent-text);
  display: flex; align-items: center; justify-content: center;
}
.skills-empty-title { font-size: 14px; font-weight: 650; color: var(--text-0); }
.skills-empty-desc { font-size: 12px; color: var(--text-3); margin-top: 4px; }

/* Skill */
.skill-list { display: flex; flex-direction: column; gap: 10px; }
.skill-card { overflow: hidden; }
.skill-card-head { display: flex; align-items: center; gap: 10px; padding: 12px 16px; cursor: pointer; transition: background 0.15s; }
.skill-card-head:hover { background: var(--bg-hover); }
.skill-card-body { padding: 14px 16px 16px; display: flex; flex-direction: column; gap: 10px; border-top: 1px solid var(--border); }
.skill-card-foot { display: flex; align-items: center; gap: 8px; }

/* Shared */
.field { display: flex; flex-direction: column; gap: 5px; }
.field-label { font-size: 12px; font-weight: 550; color: var(--text-1); }
.field-hint { font-size: 11px; color: var(--text-3); margin-top: 2px; }
.required { color: var(--error); }
.field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }

/* Dialogs */
.config-dialog { width: min(720px, calc(100vw - 40px)); }
.config-dialog-body { display: flex; flex-direction: column; gap: 14px; }
.skill-dialog { width: 440px; }
.skill-dialog-body { display: flex; flex-direction: column; gap: 12px; }
.dialog-sub { margin-top: 4px; font-size: 12px; color: var(--text-2); }
.test-draft-btn { margin-right: auto; }
.preset-picker { display: flex; flex-wrap: wrap; gap: 8px; }
.preset-pill {
  min-height: var(--button-height-sm);
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-pill);
  background: var(--button-bg);
  color: var(--text-1);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: all 0.16s var(--ease-out);
}
.preset-pill:hover { background: var(--button-bg-hover); color: var(--text-0); }
.preset-pill:focus-visible { outline: none; box-shadow: 0 0 0 3.5px var(--button-focus); }
.test-result {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-radius: var(--radius-lg);
  padding: 12px 14px;
  border: 1px solid var(--border);
  background: var(--bg-0);
}
.test-result.ok { border-color: var(--success); background: var(--success-bg); }
.test-result.bad { border-color: var(--error); background: var(--error-bg); }
.test-result-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-1);
}
.test-result-url,
.test-result-preview {
  font-size: 11px;
  color: var(--text-2);
  word-break: break-all;
}
.video-cli-account-details,
.video-cli-account-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.video-cli-account-details { font-size: 12px; color: var(--text-2); }
.video-cli-account-details strong { color: var(--text-0); }
.video-cli-account-actions a { text-decoration: none; }
.video-cli-account-name { font-weight: 600; overflow-wrap: anywhere; }
.video-cli-account-edit { display: grid; gap: 9px; padding: 10px 0; border-block: 1px solid var(--border); }
.video-cli-switch-link { color: var(--accent); text-decoration: underline; }
.video-cli-phone { display: grid; gap: 9px; padding-top: 10px; border-top: 1px solid var(--border); }
.video-cli-phone .field { max-width: 320px; }
.video-cli-phone [role="alert"] { color: var(--error); }

/* 存储位置 */
.storage-breakdown {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}
.cfg-group-tag { background: var(--accent-bg, var(--bg-2)); color: var(--accent-text, var(--accent)); }
.cfg-group-tag-empty { color: var(--warning, #d97706); }
.cfg-group-share-field { gap: 8px; }
.cfg-group-share-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.cfg-group-share-actions { display: inline-flex; gap: 6px; }
.cfg-group-checks { display: flex; flex-wrap: wrap; gap: 8px; }
.cfg-group-check {
  display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px;
  border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--bg-1);
  color: var(--text-1); font-size: 12.5px; cursor: pointer; user-select: none;
}
.cfg-group-check.checked { border-color: var(--accent); background: var(--accent-bg, var(--bg-2)); color: var(--text-0); font-weight: 500; }
.cfg-group-check.disabled { opacity: 0.55; cursor: not-allowed; }
.cfg-group-warn { color: var(--warning, #d97706); }
.migrate-warn {
  color: var(--error);
}
@media (max-width: 650px) {
  html:root body .settings-layout .settings-nav {
    width: calc(100% - 24px);
    min-width: 0;
    margin: 8px 12px 0;
    padding: 4px;
    overscroll-behavior-inline: contain;
  }
  .nav-group { flex: none; }
  html:root body .settings-layout .settings-nav .nav-item {
    width: auto;
    min-height: 32px;
    padding: 4px 8px;
    font-size: 11px;
  }
  html:root body .settings-page .settings-scroll { padding: 10px 12px 26px; overscroll-behavior-y: contain; }
  .settings-head { margin-bottom: 10px; }
  html:root body .settings-page .settings-head .settings-title { font-size: 17px; }
  html:root body .settings-page :is(.svc-group-head, .config-actions, .setup-panel, .global-default-picker) .btn {
    min-height: 32px;
    padding-inline: 9px;
    font-size: 11px;
  }
  .sections { gap: 10px; }
  html:root body .settings-page :is(.setup-panel, .svc-group-head, .global-default-picker, .config-row) { padding: 10px 12px; }
  html:root body .settings-page .config-row { gap: 8px; }
}
</style>
