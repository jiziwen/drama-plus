/**
 * Drizzle schema - SQLite column mappings.
 * 自 MySQL 迁移：varchar(x)→text（SQLite 不校验长度）、int→integer、
 * boolean→integer boolean mode、时间戳仍为 text 存 ISO 字符串，表/列名不变。
 */
import { blob, sqliteTable, text, integer, primaryKey } from 'drizzle-orm/sqlite-core'

export const feedbackStatuses = ['open', 'in_progress', 'resolved'] as const

export const feedback = sqliteTable('feedback', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  title: text('title').notNull(),
  description: text('description').notNull(),
  contact: text('contact').notNull(),
  pagePath: text('page_path').notNull(),
  submittedBy: text('submitted_by').notNull(),
  status: text('status', { enum: feedbackStatuses }).notNull().default('open'),
  operatorNote: text('operator_note').notNull().default(''),
  revision: integer('revision').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const feedbackScreenshots = sqliteTable('feedback_screenshots', {
  feedbackId: integer('feedback_id').notNull().references(() => feedback.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  mimeType: text('mime_type').notNull(),
  content: blob('content', { mode: 'buffer' }).notNull(),
}, table => [primaryKey({ columns: [table.feedbackId, table.position] })])

export const releaseNotes = sqliteTable('release_notes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  requestId: text('request_id').notNull().unique(),
  title: text('title').notNull(),
  changes: text('changes', { mode: 'json' }).$type<string[]>().notNull(),
  publishedAt: text('published_at').notNull(),
})

export const siteSessions = sqliteTable('site_sessions', {
  sessionHash: text('session_hash').primaryKey().notNull(),
  username: text('username').notNull(),
  expiresAt: integer('expires_at').notNull(),
})

export const siteBridgeTokens = sqliteTable('site_bridge_tokens', {
  tokenHash: text('token_hash').primaryKey().notNull(),
  tokenPrefix: text('token_prefix').notNull(),
  kind: text('kind', { enum: ['token', 'bind_code'] }).notNull(),
  username: text('username').notNull(),
  defaultGroupId: text('default_group_id'),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at'),
  lastUsedAt: integer('last_used_at'),
})

export const siteUsers = sqliteTable('site_users', {
  username: text('username').primaryKey().notNull(),
  passwordHash: text('password_hash'),
  disabled: integer('disabled', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
})

export const userGroups = sqliteTable('user_groups', {
  id: text('id').primaryKey().notNull(),
  name: text('name').notNull().unique(),
  description: text('description').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const userGroupMembers = sqliteTable('user_group_members', {
  groupId: text('group_id').notNull().references(() => userGroups.id, { onDelete: 'cascade' }),
  username: text('username').notNull(),
  createdAt: text('created_at').notNull(),
}, table => [primaryKey({ columns: [table.groupId, table.username] })])

export const apiCallLogs = sqliteTable('api_call_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  provider: text('provider').notNull(),
  category: text('category').notNull(),
  model: text('model'),
  taskId: integer('task_id'),
  dramaId: integer('drama_id'),
  ownerUsername: text('owner_username'),
  ownerGroupId: text('owner_group_id'),
  method: text('method').notNull(),
  url: text('url').notNull(),
  status: text('status').notNull(),
  statusCode: integer('status_code'),
  durationMs: integer('duration_ms'),
  request: text('request'),
  requestKey: text('request_key'),
  response: text('response'),
  error: text('error'),
  createdAt: text('created_at').notNull(),
})

export const dramas = sqliteTable('dramas', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  scriptProjectId: text('script_project_id'),
  ownerUsername: text('owner_username'),
  ownerGroupId: text('owner_group_id'),
  title: text('title').notNull(),
  description: text('description'),
  genre: text('genre'),
  style: text('style').default('3d'),
  aspectRatio: text('aspect_ratio').default('16:9'),
  totalEpisodes: integer('total_episodes').default(1),
  totalDuration: integer('total_duration').default(0),
  status: text('status').notNull().default('draft'),
  thumbnail: text('thumbnail'),
  tags: text('tags'),
  metadata: text('metadata'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
})

export const episodes = sqliteTable('episodes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  dramaId: integer('drama_id').notNull(),
  episodeNumber: integer('episode_number').notNull(),
  title: text('title').notNull(),
  content: text('content'),
  scriptContent: text('script_content'),
  description: text('description'),
  duration: integer('duration').default(0),
  status: text('status').default('draft'),
  videoUrl: text('video_url'),
  thumbnail: text('thumbnail'),
  imageConfigId: integer('image_config_id'),
  videoConfigId: integer('video_config_id'),
  resolution: text('resolution').default('720p'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
})

export const characters = sqliteTable('characters', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  dramaId: integer('drama_id').notNull(),
  name: text('name').notNull(),
  role: text('role'),
  description: text('description'),
  appearance: text('appearance'),
  styling: text('styling'),
  finalPrompt: text('final_prompt'),
  personality: text('personality'),
  imageUrl: text('image_url'),
  referenceImages: text('reference_images'),
  imageModel: text('image_model'),
  imageConfigId: integer('image_config_id'),
  referenceModel: text('reference_model'),
  referenceConfigId: integer('reference_config_id'),
  editPrompt: text('edit_prompt'),
  seedValue: text('seed_value'),
  sortOrder: integer('sort_order'),
  localPath: text('local_path'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
})

// Episode-Character many-to-many
export const episodeCharacters = sqliteTable('episode_characters', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  episodeId: integer('episode_id').notNull(),
  characterId: integer('character_id').notNull(),
  createdAt: text('created_at').notNull(),
})

// Episode-Scene many-to-many
export const episodeScenes = sqliteTable('episode_scenes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  episodeId: integer('episode_id').notNull(),
  sceneId: integer('scene_id').notNull(),
  createdAt: text('created_at').notNull(),
})

// Episode-Prop many-to-many
export const episodeProps = sqliteTable('episode_props', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  episodeId: integer('episode_id').notNull(),
  propId: integer('prop_id').notNull(),
  createdAt: text('created_at').notNull(),
})

export const scenes = sqliteTable('scenes', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  dramaId: integer('drama_id').notNull(),
  episodeId: integer('episode_id'),
  location: text('location').notNull(),
  time: text('time').notNull(),
  prompt: text('prompt').notNull(),
  lighting: text('lighting'),
  finalPrompt: text('final_prompt'),
  storyboardCount: integer('storyboard_count').default(1),
  imageUrl: text('image_url'),
  referenceImages: text('reference_images'),
  imageModel: text('image_model'),
  imageConfigId: integer('image_config_id'),
  referenceModel: text('reference_model'),
  referenceConfigId: integer('reference_config_id'),
  editPrompt: text('edit_prompt'),
  status: text('status').default('pending'),
  localPath: text('local_path'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
})

export const storyboards = sqliteTable('storyboards', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  episodeId: integer('episode_id').notNull(),
  sceneId: integer('scene_id'),
  storyboardNumber: integer('storyboard_number').notNull(),
  title: text('title'),
  location: text('location'),
  time: text('time'),
  shotType: text('shot_type'),
  angle: text('angle'),
  movement: text('movement'),
  result: text('result'),
  atmosphere: text('atmosphere'),
  imagePrompt: text('image_prompt'),
  videoPrompt: text('video_prompt'),
  bgmPrompt: text('bgm_prompt'),
  soundEffect: text('sound_effect'),
  description: text('description'),
  duration: integer('duration').default(0),
  composedImage: text('composed_image'),
  firstFrameImage: text('first_frame_image'),
  lastFrameImage: text('last_frame_image'),
  referenceImages: text('reference_images'),
  videoUrl: text('video_url'),
  videoModel: text('video_model'),
  videoConfigId: integer('video_config_id'),
  subtitleUrl: text('subtitle_url'),
  composedVideoUrl: text('composed_video_url'),
  status: text('status').default('pending'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
})

export const storyboardCharacters = sqliteTable('storyboard_characters', {
  storyboardId: integer('storyboard_id').notNull(),
  characterId: integer('character_id').notNull(),
}, (table) => [
  primaryKey({ columns: [table.storyboardId, table.characterId] }),
])

export const storyboardProps = sqliteTable('storyboard_props', {
  storyboardId: integer('storyboard_id').notNull(),
  propId: integer('prop_id').notNull(),
}, (table) => [
  primaryKey({ columns: [table.storyboardId, table.propId] }),
])

export const aiServiceConfigs = sqliteTable('ai_service_configs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  serviceType: text('service_type').notNull(),
  provider: text('provider'),
  name: text('name').notNull(),
  ownerUsername: text('owner_username'),
  ownerGroupId: text('owner_group_id'),
  baseUrl: text('base_url').notNull(),
  apiKey: text('api_key').notNull(),
  model: text('model'),
  endpoint: text('endpoint'),
  queryEndpoint: text('query_endpoint'),
  videoCliAccountId: text('video_cli_account_id'),
  priority: integer('priority').default(0),
  isDefault: integer('is_default', { mode: 'boolean' }).default(false),
  isActive: integer('is_active', { mode: 'boolean' }).default(true),
  settings: text('settings'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  // 注意: 此表无 deleted_at
})

export const aiServiceConfigGroups = sqliteTable('ai_service_config_groups', {
  configId: integer('config_id').notNull().references(() => aiServiceConfigs.id, { onDelete: 'cascade' }),
  groupId: text('group_id').notNull().references(() => userGroups.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, table => [primaryKey({ columns: [table.configId, table.groupId] })])

export const aiServiceProviders = sqliteTable('ai_service_providers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  displayName: text('display_name'),
  serviceType: text('service_type').notNull(),
  provider: text('provider').notNull(),
  defaultUrl: text('default_url'),
  presetModels: text('preset_models'),
  description: text('description'),
  isActive: integer('is_active', { mode: 'boolean' }).default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const stylePresets = sqliteTable('style_presets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  value: text('value').notNull(),
  prompt: text('prompt').notNull(),
  description: text('description'),
  sortOrder: integer('sort_order').default(0),
  isActive: integer('is_active', { mode: 'boolean' }).default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  // 注意: 此表无 deleted_at（硬删除），value 列有唯一索引（见 sqlite-schema.ts DDL）
})

// 统一生成任务表：图片/视频生成共用，type 区分，生成参数存 params(JSON)
export const sysTask = sqliteTable('sys_task', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  configId: integer('config_id'),
  configBaseUrl: text('config_base_url'),
  stage: text('stage'),
  errorCode: text('error_code'),
  type: text('type').notNull(), // image | video
  storyboardId: integer('storyboard_id'),
  dramaId: integer('drama_id'),
  sceneId: integer('scene_id'),
  characterId: integer('character_id'),
  propId: integer('prop_id'),
  ownerUsername: text('owner_username'),
  ownerGroupId: text('owner_group_id'),
  provider: text('provider'),
  prompt: text('prompt'),
  model: text('model'),
  // image: {size, frameType, referenceImages[]}
  // video: {referenceMode, firstFrameUrl, lastFrameUrl, referenceImageUrls[], referenceVideoUrls[], referenceAudioUrls[], referenceFileUrl, referenceLinkUrl, generateAudio, duration, aspectRatio, resolution, seed, promptExtend, watermark}
  params: text('params'),
  taskId: text('task_id'),
  resultUrl: text('result_url'),
  localPath: text('local_path'),
  status: text('status').default('processing'),
  errorMsg: text('error_msg'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  completedAt: text('completed_at'),
})

export const videoMerges = sqliteTable('video_merges', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  episodeId: integer('episode_id'),
  dramaId: integer('drama_id'),
  title: text('title'),
  provider: text('provider'),
  model: text('model'),
  status: text('status').default('pending'),
  scenes: text('scenes'), // JSON
  mergedUrl: text('merged_url'),
  duration: integer('duration'),
  taskId: text('task_id'),
  errorMsg: text('error_msg'),
  createdAt: text('created_at').notNull(),
  completedAt: text('completed_at'),
  deletedAt: text('deleted_at'),
})

export const props = sqliteTable('props', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  dramaId: integer('drama_id').notNull(),
  name: text('name').notNull(),
  type: text('type'),
  description: text('description'),
  prompt: text('prompt'),
  finalPrompt: text('final_prompt'),
  imageUrl: text('image_url'),
  referenceImages: text('reference_images'),
  imageModel: text('image_model'),
  imageConfigId: integer('image_config_id'),
  referenceModel: text('reference_model'),
  referenceConfigId: integer('reference_config_id'),
  editPrompt: text('edit_prompt'),
  localPath: text('local_path'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
})

export const assets = sqliteTable('assets', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  dramaId: integer('drama_id'),
  episodeId: integer('episode_id'),
  storyboardId: integer('storyboard_id'),
  storyboardNum: integer('storyboard_num'),
  name: text('name'),
  description: text('description'),
  type: text('type'),
  category: text('category'),
  url: text('url'),
  thumbnailUrl: text('thumbnail_url'),
  localPath: text('local_path'),
  fileSize: integer('file_size'),
  mimeType: text('mime_type'),
  width: integer('width'),
  height: integer('height'),
  duration: integer('duration'),
  format: text('format'),
  imageGenId: integer('image_gen_id'),
  videoGenId: integer('video_gen_id'),
  isFavorite: integer('is_favorite', { mode: 'boolean' }).default(false),
  viewCount: integer('view_count').default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
})

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const downmarketDramas = sqliteTable('downmarket_dramas', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  ownerUsername: text('owner_username'),
  ownerGroupId: text('owner_group_id'),
  revision: integer('revision').notNull(),
  document: text('document').notNull(),
  leaseUntil: integer('lease_until').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
})

export const downmarketDramaReferences = sqliteTable('downmarket_drama_references', {
  dramaId: text('drama_id').primaryKey().references(() => downmarketDramas.id, { onDelete: 'cascade' }),
  source: text('source').notNull(),
})

export const novelProjects = sqliteTable('novel_projects', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  fileName: text('file_name').notNull(),
  ownerUsername: text('owner_username'),
  ownerGroupId: text('owner_group_id'),
  revision: integer('revision').notNull(),
  document: text('document').notNull(),
  leaseUntil: integer('lease_until').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
})

export const novelChapters = sqliteTable('novel_chapters', {
  projectId: text('project_id').notNull().references(() => novelProjects.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  title: text('title').notNull(),
  source: text('source').notNull(),
  version: integer('version').notNull().default(0),
  segmentCount: integer('segment_count').notNull().default(0),
  storyboard: text('storyboard'),
  assets: text('assets'),
}, table => [primaryKey({ columns: [table.projectId, table.number] })])

export const aiChats = sqliteTable('ai_chats', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  ownerUsername: text('owner_username'),
  ownerGroupId: text('owner_group_id'),
  document: text('document').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const aiChatAttachments = sqliteTable('ai_chat_attachments', {
  chatId: text('chat_id').notNull().references(() => aiChats.id, { onDelete: 'cascade' }),
  messageId: text('message_id').notNull(),
  document: text('document').notNull(),
}, table => [primaryKey({ columns: [table.chatId, table.messageId] })])
