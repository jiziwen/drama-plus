import type { ScriptVideoReferenceSettings } from '../../../../../backend/src/services/script-video-reference-settings.js'

export type CustodyAuthConfig = {
  baseUrl: string
  cookie?: string
  basicAuth?: string
  sessionId: string
}

export type ProjectAsset = {
  id: string
  name: string
  kind: 'character' | 'scene' | 'prop' | 'creature' | 'audio' | string
  image?: string
  imageStatus?: string
  description?: string
  aliases?: string[]
  isCrowd?: boolean
  voiceMode?: 'reference' | 'model' | string
  voiceAudio?: { url?: string; duration?: number; durationSeconds?: number; name?: string }
  voiceDescription?: unknown
  originalName?: string
  sourcePath?: string
  assetIdentity?: string
  requiresPromptMention?: true
}

export type EpisodeShot = {
  id: string
  index?: number
  duration?: number
  camera?: string
  action?: string
  dialogue?: string
  visualAssetIds?: string[]
  speakerAssetIds?: string[]
}

export type EpisodeCard = {
  id: string
  index?: number
  title?: string
  summary?: string
  prompt: string
  version: number
  status?: string
  videoUrl?: string
  videoVersions?: Array<{ url?: string; taskId?: number; createdAt?: number }>
  assetIds?: string[]
  openingAssetIds?: string[]
  manualAssetIds?: string[]
  manualReferenceAssetIds?: string[]
  excludedAssetIds?: string[]
  excludeBlackVideoReference?: boolean
  characters?: string
  promptNeedsSync?: boolean
  manuallyAdded?: boolean
  preservePromptFormat?: boolean
  shots?: EpisodeShot[]
  referenceFrameSettings?: ScriptVideoReferenceSettings
  finalPromptEdit?: { text: string; bodyOnly?: boolean; promptMode?: string; references: Array<Record<string, unknown>> }
  assetPlan?: {
    assetIds: string[]
    imageAssetIds: string[]
    speakerAssetIds: string[]
    audioAssetIds: string[]
    issues: Array<{ code?: string; message?: string; usage?: string; candidateIds?: string[] }>
  }
}

export type EpisodeTask = {
  id?: string
  cardId?: string
  taskId?: number
  status?: string
  videoUrl?: string
  error?: string
  updatedAt?: number
}

export type EpisodeDocument = {
  id: string
  number?: number
  title?: string
  stage?: string
  updatedAt?: number
  episodeRevision?: number
  confirmedScript?: string
  modelName?: string
  modelProvider?: string
  videoResolutions?: Record<string, string>
  production?: {
    characters?: Array<{ name: string; voice?: string; description?: string }>
    stylePreset?: { id?: string; name?: string; promptPrefix?: string }
  }
  cards: EpisodeCard[]
  tasks?: EpisodeTask[]
}

export type ProjectSummaryEpisode = {
  id: string
  number?: number
  title?: string
  stage?: string
  updatedAt?: number
  revision?: number
  episodeRevision?: number
  cardCount?: number
  readyCardCount?: number
  busy?: boolean
  progress?: string | { ready?: number; total?: number; generating?: number; queued?: number; pending?: number }
  progressOverride?: string | null
}

export type ProjectSummary = {
  id: string
  title?: string
  revision: number
  settings?: {
    stylePreset?: { id?: string; name?: string; promptPrefix?: string }
    videoPromptMode?: string
  }
  assets: ProjectAsset[]
  episodes: ProjectSummaryEpisode[]
}

export type DialogueItem = {
  id: string
  cardId: string
  cardIndex: number
  shotNumber: number
  shotStart: number
  shotEnd: number
  lineType: 'dialogue' | 'info_audio'
  lineStart: number | null
  lineEnd: number | null
  speakerRaw: string
  text: string
  isOs: boolean
  isFinalShot: boolean
  isLastLineInCard: boolean
  endHoldSec: number | null
}

export type DialogueSignoff = {
  id: string
  verdict: 'PASS' | 'REWRITE'
  before?: string
  after?: string
  reason?: string
}

export type CardPatchItem = {
  cardId: string
  cardIndex?: number
  prompt: string
  wave?: number
  dependsOnCardIds?: string[]
  endingHoldExemptReason?: string
  notes?: string[]
}

export type DirectorPatchFile = {
  projectId: string
  episodeId: string
  episodeNumber?: number
  expectedEpisodeRevision: number
  model?: string
  confirmedScript?: string
  cards: CardPatchItem[]
  signoffs: DialogueSignoff[]
  wavePlan?: Array<{ wave: number; cardIds: string[]; reason?: string }>
}

export type CriticReviewFile = {
  episodeId: string
  verdict: 'PASS' | 'NEEDS_FIX'
  checkedCount: number
  issues: Array<{
    id: string
    severity: 'blocker' | 'minor'
    original: string
    problem: string
    suggestedRewrite: string
    resolved?: boolean
  }>
}

export type GateIssue = {
  gate:
    | 'G1_ASSET_SYNTAX'
    | 'G2_TIMELINE_DURATION'
    | 'G3_MODEL_IMAGE_QUOTA'
    | 'G4_AUDIO_VOICE_QUOTA'
    | 'G5_ENDING_HOLD'
    | 'G6_DIALOGUE_SIGNOFF'
  cardId?: string
  cardIndex?: number
  severity: 'error' | 'warning'
  message: string
  details?: unknown
}

export type CardGateSummary = {
  cardId: string
  cardIndex: number
  title: string
  durationSec: number | null
  imageCount: number
  imageLimit: number
  audioCount: number
  audioLimit: number
  totalRefCount: number
  totalRefLimit: number
  endingHoldSec: number | null
  unknownMentions: string[]
  ambiguousMentions: Array<{ name: string; candidates: string[] }>
  spacingViolations: string[]
  missingVoices: string[]
  ghostHeaderAssets: string[]
  passed: boolean
}

export type GateReport = {
  passed: boolean
  model: string
  episodeId: string
  checkedAt: string
  errorCount: number
  warningCount: number
  cards: CardGateSummary[]
  issues: GateIssue[]
}

export type JimengAccountSlot = {
  configId: number
  name: string
  provider: string
  accountId: string | null
  models: string[]
  isActive: boolean
  activeJobs: number
  maxSlots: number
  freeSlots: number
}

export type ContactSheetCandidate = {
  index: number
  seconds: number
  meanLuma: number
  /** Present on multi-source style sheets; single-source sheets use the manifest's sourceCardId. */
  sourceCardId?: string
  sourceLabel?: string
  label: string
}

export type ContactSheetResult = {
  videoPath: string
  sheetPath: string
  mode: 'tail' | 'style'
  durationSec: number
  skippedBlackFrames: number
  candidates: ContactSheetCandidate[]
}
