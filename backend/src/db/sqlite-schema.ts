/**
 * SQLite 启动建表 DDL + 种子数据（自 mysql-schema.ts 翻译）
 * - AUTO_INCREMENT → AUTOINCREMENT；删除 ENGINE/CHARSET；TINYINT(1) → INTEGER
 * - MySQL 内联 INDEX 拆为独立 CREATE INDEX IF NOT EXISTS
 * - 种子语句去掉 FROM DUAL（SQLite 非法），幂等语义（WHERE NOT EXISTS）保留
 */
import type Database from 'better-sqlite3'
import { requestFingerprint, parseLoggedJson } from '../utils/api-call-request.js'

export const sqliteSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL,
    contact TEXT NOT NULL, page_path TEXT NOT NULL, submitted_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open', operator_note TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS feedback_screenshots (
    feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
    position INTEGER NOT NULL, mime_type TEXT NOT NULL, content BLOB NOT NULL,
    PRIMARY KEY (feedback_id, position)
  )`,
  `CREATE TABLE IF NOT EXISTS release_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL, changes TEXT NOT NULL, published_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS site_sessions (
    session_hash TEXT PRIMARY KEY NOT NULL, username TEXT NOT NULL, expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_site_sessions_expires ON site_sessions(expires_at)`,
  `CREATE INDEX IF NOT EXISTS idx_site_sessions_username ON site_sessions(username)`,
  `CREATE TABLE IF NOT EXISTS site_bridge_tokens (
    token_hash TEXT PRIMARY KEY NOT NULL,
    token_prefix TEXT NOT NULL,
    kind TEXT NOT NULL,
    username TEXT NOT NULL,
    default_group_id TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    last_used_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_site_bridge_tokens_user_kind ON site_bridge_tokens(username, kind)`,
  `CREATE TABLE IF NOT EXISTS site_users (
    username TEXT PRIMARY KEY NOT NULL,
    password_hash TEXT,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_groups (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_group_members (
    group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
    username TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (group_id, username)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_group_members_user ON user_group_members(username)`,
  `CREATE TABLE IF NOT EXISTS api_call_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, category TEXT NOT NULL,
    model TEXT, task_id INTEGER, drama_id INTEGER, method TEXT NOT NULL, url TEXT NOT NULL,
    status TEXT NOT NULL, status_code INTEGER, duration_ms INTEGER, request TEXT, response TEXT,
    error TEXT, created_at TEXT NOT NULL, request_key TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_api_call_logs_created ON api_call_logs(created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_api_call_logs_task ON api_call_logs(task_id, id)`,
  `CREATE TABLE IF NOT EXISTS dramas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    script_project_id TEXT,
    title TEXT NOT NULL,
    description TEXT,
    genre TEXT,
    style TEXT DEFAULT '3d',
    aspect_ratio TEXT DEFAULT '16:9',
    total_episodes INTEGER DEFAULT 1,
    total_duration INTEGER DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft',
    thumbnail TEXT,
    tags TEXT,
    metadata TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS episodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    episode_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT,
    script_content TEXT,
    description TEXT,
    duration INTEGER DEFAULT 0,
    status TEXT DEFAULT 'draft',
    video_url TEXT,
    thumbnail TEXT,
    image_config_id INTEGER,
    video_config_id INTEGER,
    resolution TEXT DEFAULT '720p',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    role TEXT,
    description TEXT,
    appearance TEXT,
    styling TEXT,
    final_prompt TEXT,
    personality TEXT,
    image_url TEXT,
    reference_images TEXT,
    seed_value TEXT,
    sort_order INTEGER,
    local_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS scenes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    episode_id INTEGER,
    location TEXT NOT NULL,
    time TEXT NOT NULL,
    prompt TEXT NOT NULL,
    lighting TEXT,
    final_prompt TEXT,
    storyboard_count INTEGER DEFAULT 1,
    image_url TEXT,
    status TEXT DEFAULT 'pending',
    local_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS storyboards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    scene_id INTEGER,
    storyboard_number INTEGER NOT NULL,
    title TEXT,
    location TEXT,
    time TEXT,
    shot_type TEXT,
    angle TEXT,
    movement TEXT,
    result TEXT,
    atmosphere TEXT,
    image_prompt TEXT,
    video_prompt TEXT,
    bgm_prompt TEXT,
    sound_effect TEXT,
    description TEXT,
    duration INTEGER DEFAULT 0,
    composed_image TEXT,
    first_frame_image TEXT,
    last_frame_image TEXT,
    reference_images TEXT,
    video_url TEXT,
    subtitle_url TEXT,
    composed_video_url TEXT,
    status TEXT DEFAULT 'pending',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS episode_characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    character_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_episode_characters_episode_id ON episode_characters (episode_id)`,
  `CREATE INDEX IF NOT EXISTS idx_episode_characters_character_id ON episode_characters (character_id)`,

  `CREATE TABLE IF NOT EXISTS episode_scenes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    scene_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_episode_scenes_episode_id ON episode_scenes (episode_id)`,
  `CREATE INDEX IF NOT EXISTS idx_episode_scenes_scene_id ON episode_scenes (scene_id)`,

  `CREATE TABLE IF NOT EXISTS episode_props (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER NOT NULL,
    prop_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_episode_props_episode_id ON episode_props (episode_id)`,
  `CREATE INDEX IF NOT EXISTS idx_episode_props_prop_id ON episode_props (prop_id)`,

  `CREATE TABLE IF NOT EXISTS storyboard_characters (
    storyboard_id INTEGER NOT NULL,
    character_id INTEGER NOT NULL,
    PRIMARY KEY (storyboard_id, character_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_storyboard_characters_character_id ON storyboard_characters (character_id)`,

  `CREATE TABLE IF NOT EXISTS storyboard_props (
    storyboard_id INTEGER NOT NULL,
    prop_id INTEGER NOT NULL,
    PRIMARY KEY (storyboard_id, prop_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_storyboard_props_prop_id ON storyboard_props (prop_id)`,

  `CREATE TABLE IF NOT EXISTS ai_service_configs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    service_type TEXT NOT NULL,
    provider TEXT,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL,
    model TEXT,
    endpoint TEXT,
    query_endpoint TEXT,
    video_cli_account_id TEXT,
    priority INTEGER DEFAULT 0,
    is_default INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    settings TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS ai_service_config_groups (
    config_id INTEGER NOT NULL REFERENCES ai_service_configs(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (config_id, group_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ai_service_config_groups_group ON ai_service_config_groups(group_id)`,

  `CREATE TABLE IF NOT EXISTS ai_service_providers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    display_name TEXT,
    service_type TEXT NOT NULL,
    provider TEXT NOT NULL,
    default_url TEXT,
    preset_models TEXT,
    description TEXT,
    is_active INTEGER DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS style_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    value TEXT NOT NULL,
    prompt TEXT NOT NULL,
    description TEXT,
    sort_order INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (value)
  )`,

  `CREATE TABLE IF NOT EXISTS sys_task (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    storyboard_id INTEGER,
    drama_id INTEGER,
    scene_id INTEGER,
    character_id INTEGER,
    prop_id INTEGER,
    provider TEXT,
    prompt TEXT,
    model TEXT,
    params TEXT,
    task_id TEXT,
    result_url TEXT,
    local_path TEXT,
    status TEXT DEFAULT 'processing',
    error_msg TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sys_task_status_type ON sys_task (status, type)`,
  `CREATE INDEX IF NOT EXISTS idx_sys_task_type ON sys_task (type)`,
  `CREATE INDEX IF NOT EXISTS idx_sys_task_drama_id ON sys_task (drama_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sys_task_storyboard_id ON sys_task (storyboard_id)`,

  `CREATE TABLE IF NOT EXISTS video_merges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    episode_id INTEGER,
    drama_id INTEGER,
    title TEXT,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    scenes TEXT,
    merged_url TEXT,
    duration INTEGER,
    task_id TEXT,
    error_msg TEXT,
    created_at TEXT NOT NULL,
    completed_at TEXT,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS props (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT,
    description TEXT,
    prompt TEXT,
    final_prompt TEXT,
    image_url TEXT,
    reference_images TEXT,
    local_path TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    drama_id INTEGER,
    episode_id INTEGER,
    storyboard_id INTEGER,
    storyboard_num INTEGER,
    name TEXT,
    description TEXT,
    type TEXT,
    category TEXT,
    url TEXT,
    thumbnail_url TEXT,
    local_path TEXT,
    file_size INTEGER,
    mime_type TEXT,
    width INTEGER,
    height INTEGER,
    duration INTEGER,
    format TEXT,
    image_gen_id INTEGER,
    video_gen_id INTEGER,
    is_favorite INTEGER DEFAULT 0,
    view_count INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
  )`,

  // 应用级全局设置（key-value，如 AI 内容语言 content_language）
  `CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS downmarket_dramas (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    revision INTEGER NOT NULL,
    document TEXT NOT NULL,
    lease_until INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS downmarket_drama_references (
    drama_id TEXT PRIMARY KEY REFERENCES downmarket_dramas(id) ON DELETE CASCADE,
    source TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS novel_projects (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    file_name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    document TEXT NOT NULL,
    lease_until INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS novel_chapters (
    project_id TEXT NOT NULL REFERENCES novel_projects(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    source TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    segment_count INTEGER NOT NULL DEFAULT 0,
    storyboard TEXT,
    assets TEXT,
    PRIMARY KEY (project_id, number)
  )`,
  `CREATE TABLE IF NOT EXISTS ai_chats (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    document TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_chat_attachments (
    chat_id TEXT NOT NULL REFERENCES ai_chats(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    document TEXT NOT NULL,
    PRIMARY KEY (chat_id, message_id)
  )`,
]

/**
 * 风格预设种子数据 — value 存入 dramas.style，prompt 注入生图提示词（作为前缀拼接）
 *
 * prompt 统一按多维结构书写，保证跨模型/跨镜头的风格控制力：
 *   核心媒介与渲染 → 线条/造型 → 上色/材质 → 光影 → 色彩调性 → 背景处理 → 画质锚点 → avoid 禁忌项
 */
export const stylePresetSeeds = [
  {
    name: '仿真人实拍', value: 'photoreal-live', sortOrder: 1,
    prompt: '真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部层次扎实，中性真实白平衡，保留人物与服饰固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥蓬松自然发丝与真实微表情，棉麻布料垂坠与器物旧化质感朴实厚重，未修图影视剧单反定妆照实拍纪实氛围。',
    description: '影视级仿真人实拍电影质感（纯正向干爽雾面实拍词，不发油不过曝，无 3D 与漫画冲击帧）',
  },
  {
    name: '古装实拍·大官人', value: 'daguaren-live', sortOrder: 2,
    prompt: '东方古装真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部黑位扎实且保留微弱环境反光，白平衡中性微暖，保留人物与服化道固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥略毛躁自然黑发与真实微表情，粗麻斜纹织物、哑光皮毛与做旧哑光黄铜器物质感朴实厚重，未修图古装剧组单反定妆照与实拍纪实电影氛围。',
    description: '提炼自即梦《大官人》（与光同尘）：纯正向雾面实拍词，实测干爽哑光 9.5 分、黑位扎实高光柔和',
  },
  {
    name: '3D 漫剧', value: '3d', sortOrder: 2,
    prompt: '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。',
    description: '8K UE5 写实 3D CG 电影质感（与分镜标准画质头完全一致）',
  },
  {
    name: '冷色调', value: 'cool-tone', sortOrder: 3,
    prompt: `全局核心要求复核确认画面风格：电影级写实人像、低调戏剧光人像、伦勃朗光人像、硬调肖像
相机 / 镜头参数全画幅高像素机身、85mm/105mm 中长焦定焦、f/1.4 大光圈、8K RAW、眼部对焦、超浅景深
画质规格8K 超高清、无损 RAW、高动态范围、14bit 色深、焦点锐利、焦外柔焦、皮肤细节还原
色调倾向暖色调、电影 LUT 调色、暗色系、冷暖对比。
具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）不许出现文字，不许出现字幕，不许出现背景音乐，不要出现重复的人物，只有音效，和角色台词：
3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，HDR高动态范围成像，细节极度丰富真实，整体画面明亮通透，曝光充足偏高但高光不死白，色彩干净通透，高饱和自然，画面清晰锐利，真实高级游戏CG质感。需要有皮肤纹理。
整体画面清爽、明亮、通透、干净。
人物皮肤触发高级次表面散射SSS，皮肤内部透出温润半透明红晕，带自然血色与生命感，肤质细腻真实，血肉感饱满但不恐怖，面部光影柔和立体，角色具有高品质3A游戏CG人物质感。
具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）不许出现文字，不许出现字幕，不许出现背景音乐，只有音效，和角色台词：
影调：低调，高反差影调，蓝灰低饱和调色，暗部压黑但保留细节，具体内容，不许出现字幕，禁止生成背景音乐，禁止生成环境氛围音，仅保留对白和必要的物理音效`,
    description: '低调高反差蓝灰电影影调，适合悬疑、权谋、古装暗调题材',
  },
  {
    name: '暖色调', value: 'warm-tone', sortOrder: 4,
    prompt: `全局核心要求复核确认画面为3D漫剧风格：电影级写实人像、低调戏剧光人像、伦勃朗光人像、硬调肖像
相机 / 镜头参数全画幅高像素机身、85mm/105mm 中长焦定焦、f/1.4 大光圈、8K RAW、眼部对焦、超浅景深
光影质感Chiaroscuro 明暗对比、高反差硬光、侧前方主光、弱轮廓光、低调布光、深邃阴影、硬光质感
画质规格8K 超高清、无损 RAW、高动态范围、14bit 色深、焦点锐利、焦外柔焦、皮肤细节还原
色调倾向暖色调、甜宠剧电影 LUT 调色、清爽明亮、干净通透、自然高饱和、低油腻感、轻微冷暖对比、肤色自然红润、整体色彩高级柔和。
具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）不许出现文字，不许出现字幕，不许出现背景音乐，不要出现重复的人物，只有必要物理音效和角色台词：
3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，HDR高动态范围成像，细节极度丰富真实，整体画面明亮通透，曝光充足偏高但高光不死白，色彩干净通透，高饱和自然，画面清晰锐利，真实高级游戏CG质感。
画面带有柔和泛光与轻微发光感，空气中有干净细腻的氛围感，远景空气透视自然，空间纵深强。清晰自然方向光照射，形成柔和但明确的光影层次，体积光轻微可见，光线穿过室内窗边、街道阳光、咖啡厅玻璃或城市夜景灯光，增强现代浪漫感和电影感。
整体画面清爽、明亮、通透、干净、甜美、高级、有恋爱氛围。
人物皮肤触发高级次表面散射SSS，皮肤内部透出温润半透明红晕，带自然血色与生命感，肤质细腻真实，血肉感饱满但不恐怖，面部光影柔和立体，角色具有高品质3A游戏CG人物质感。
图片画风影调参考。
具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）禁止出现文字，禁止出现字幕，禁止出现背景音乐，只有必要物理音效和角色台词
影调：现代甜宠3D漫剧明亮高质感影调，清爽通透，柔和高反差但不压黑，暗部保留充足细节，白天场景保持明亮自然日光，禁止生成黑夜感，室内场景保持干净柔和补光，夜晚场景使用城市灯光、暖色室内光或霓虹反射增强浪漫氛围，人物面部必须清晰可见。具体内容，不许出现字幕，禁止生成背景音乐，禁止生成环境氛围音，仅保留对白和必要的物理音效。
禁止出现文字，禁止出现字幕，禁止出现背景音乐，只有必要物理音效和角色台词`,
    description: '现代甜宠明亮通透暖电影影调，适合都市、言情、甜宠题材',
  },
  {
    name: '日漫赛璐璐', value: 'anime', sortOrder: 2,
    prompt: 'Japanese TV anime style, clean cel shading with hard-edged shadow shapes, crisp uniform black line art, vivid saturated color palette, expressive large-eyed character design with on-model proportions, detailed hand-painted anime backgrounds, dramatic anime key lighting with screentone highlights, key-visual poster quality, consistent character design across shots, avoid 3D CGI look, avoid painterly soft blending, avoid watercolor texture, avoid photorealism, avoid thick western comic outlines',
    description: '日式赛璐璐动画风格',
  },
  {
    name: '吉卜力手绘', value: 'ghibli', sortOrder: 3,
    prompt: 'Studio Ghibli hand-drawn animation style, soft painterly brushwork with organic hand-crafted line quality, lush warm watercolor painted backgrounds, gentle natural daylight with nostalgic warm glow, muted earthy natural color palette, whimsical cozy storybook atmosphere, subtle film-grain softness, theatrical background art quality, consistent character design across shots, avoid hard cel shading, avoid 3D render look, avoid neon over-saturated colors, avoid sharp digital edges, avoid photorealism',
    description: '吉卜力手绘治愈风',
  },
  {
    name: '水彩绘本', value: 'watercolor', sortOrder: 4,
    prompt: 'delicate watercolor storybook illustration, soft translucent color washes, visible cold-press paper texture, fluid hand-painted brushstrokes with gentle pigment bleeds, light airy atmosphere, harmonious pastel palette, whimsical children book charm, loose expressive edges, consistent character design across shots, avoid bold black outlines, avoid digital airbrush look, avoid harsh contrast, avoid 3D rendering, avoid photorealism',
    description: '水彩插画质感',
  },
  {
    name: '美式漫画', value: 'comic', sortOrder: 5,
    prompt: 'Western graphic-novel comic book style, bold confident black ink outlines, halftone dot shading and screentone gradients, dynamic saturated colors with dramatic contrast, dramatic spotlight lighting, flat graphic print look, sharp inking details, dynamic cinematic composition, consistent character design across shots, avoid painterly soft blending, avoid watercolor washes, avoid photorealistic rendering, avoid 3D CGI look, avoid anime cel shading',
    description: '美式漫画粗线条风格',
  },
  {
    name: '国风 2.5D', value: 'guofeng', sortOrder: 7,
    prompt: 'Chinese guofeng 2.5D illustration style, semi-realistic donghua-quality character art, elegant flowing line work, rich traditional Chinese aesthetic elements, layered ink-wash inspired atmospheric backgrounds, refined silk and fabric textures, soft luminous lighting with gentle haze, sophisticated muted jewel-tone palette, xianxia drama poster quality, consistent character design across shots, avoid flat cel shading, avoid western comic ink style, avoid photorealism, avoid plastic 3D look, avoid modern clothing and props unless specified',
    description: '国风动画/仙侠剧质感，2.5D 半写实',
  },
  {
    name: '韩系网漫', value: 'webtoon', sortOrder: 8,
    prompt: 'Korean webtoon manhwa style, clean digital painting with soft gradient shading, slim elegant character proportions, large expressive eyes with detailed highlights, soft glowing skin rendering, romantic dreamy lighting, modern pastel-to-vivid color palette, detailed fashion and fabric rendering, webtoon key visual quality, consistent character design across shots, avoid heavy black ink outlines, avoid halftone dots, avoid 3D render look, avoid watercolor paper texture, avoid chibi proportions',
    description: '韩国条漫/网漫精致上色风',
  },
  {
    name: '黑白漫画', value: 'noir', sortOrder: 9,
    prompt: 'black and white manga illustration, high-contrast monochrome ink work, dynamic hatching and cross-hatching shading, bold solid blacks with dramatic negative space, screentone gray gradation, expressive confident ink linework, cinematic noir lighting, professional manga page quality, consistent character design across shots, strictly no color, avoid grayscale blur smudging, avoid painterly soft edges, avoid photorealism, avoid 3D render look',
    description: '黑白漫/ Noir 高对比墨水风',
  },
  {
    name: '钢笔写生', value: 'pen-ink-sketch', sortOrder: 10,
    prompt: 'monochrome pen-and-ink observational sketch, black ink on subtly textured white drawing paper, natural proportions and simplified forms, economical freehand contours with varied line weight and occasional breaks, quick directional pen strokes, sparse hatching and occasional cross-hatching for shadows, small solid black accents, concentrated texture in selected details balanced by generous areas of bare paper, quiet documentary sketchbook feel, consistent linework across assets and shots, black and white only, avoid ink wash, pencil smudges, smooth gradients, manga screentones, polished vector outlines, photorealism and 3D rendering, no added captions, signatures or watermarks',
    description: '黑墨线描、疏密排线与大面积留白，适合乡村、街景和生活纪实题材',
  },
]

/**
 * 旧版种子 prompt（v1 一句话风格描述）— 用于内容寻址升级：
 * 仅当库中行的 prompt 仍等于旧种子值（未被用户在设置页编辑过）才覆盖为新 prompt
 */
const LEGACY_SEED_PROMPTS: Record<string, string[]> = {
  '3d': [
    '3D CG animation style, game-engine quality render, semi-realistic stylized characters, refined facial features, detailed materials and textures, cinematic lighting, high detail',
    'high-quality 3D CG animation still, modern game-engine cinematic render, Unreal Engine and Pixar grade quality, semi-realistic stylized characters with refined facial features, clean sculpted anatomy, detailed skin shader with subtle subsurface scattering, PBR materials with crisp detailed textures, volumetric cinematic lighting with soft rim light, rich depth of field, polished film color grading, detailed environment art, sharp focus, consistent character design across shots, avoid flat lighting, avoid plastic waxy skin, avoid low-poly blurry look, avoid 2D flat cel shading, avoid anime line art',
  ],
  anime: ['Japanese anime style, cel shading, clean crisp line art, vivid saturated colors, expressive character designs, detailed painted backgrounds'],
  ghibli: ['Studio Ghibli style, hand-drawn animation, soft watercolor painted backgrounds, warm nostalgic lighting, gentle natural palette, whimsical cozy atmosphere'],
  watercolor: ['watercolor illustration style, soft translucent washes, visible paper texture, delicate fluid brushwork, light airy atmosphere, hand-painted storybook feel'],
  comic: ['Western comic book style, bold black ink outlines, halftone dot shading, dynamic saturated colors, dramatic contrast lighting, flat graphic novel look'],
}

/**
 * 已下架的种子预设 — 内容寻址删除：仅当库中行的 prompt 仍是种子原文
 * （未被用户编辑过）才删除；用户改过的同名行视为用户数据保留。
 * live（真人写实）：真人影像过不了平台真人内容审核，下架。
 */
const REMOVED_SEED_PROMPTS: Record<string, string> = {
  live: 'ultra-realistic cinematic live-action look, professional film photography, natural skin tones with detailed pores and realistic texture, true human anatomy and proportions, shallow depth of field with creamy bokeh, cinematic three-point lighting, subtle film grain, 35mm lens cinematic framing, true-to-life color grading, detailed real-world environments, consistent actor appearance across shots, avoid cartoon or anime features, avoid 3D render look, avoid illustration style, avoid plastic waxy skin, avoid over-smoothing beauty filter',
}

// INSERT ... SELECT WHERE NOT EXISTS → 幂等：只补缺失行，不覆盖用户编辑
// （SQLite 无 FROM DUAL，无 FROM 的 SELECT 合法）
const SEED_SQL = 'INSERT INTO style_presets ("name", "value", "prompt", "description", "sort_order", "is_active", "created_at", "updated_at") SELECT ?, ?, ?, ?, ?, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM style_presets WHERE value = ?)'
// 内容寻址升级：命中旧种子原文才更新（用户在设置页改过的行不动）
const UPGRADE_SQL = 'UPDATE style_presets SET "name" = ?, "prompt" = ?, "description" = ?, "sort_order" = ?, "updated_at" = ? WHERE "value" = ? AND "prompt" = ?'
// 内容寻址下架：命中下架种子原文才删除
const REMOVE_SQL = 'DELETE FROM style_presets WHERE "value" = ? AND "prompt" = ?'

export function initSqliteSchema(sqlite: Database.Database) {
  for (const statement of sqliteSchemaStatements) {
    sqlite.exec(statement)
  }
  // Additive migration: existing descriptions, media and generation history are preserved.
  const mediaColumns: Record<string, Record<string, string>> = {
    site_users: { password_hash: 'TEXT', disabled: 'INTEGER NOT NULL DEFAULT 0' },
    dramas: { script_project_id: 'TEXT', owner_username: 'TEXT', owner_group_id: 'TEXT' },
    characters: { image_model: 'TEXT', image_config_id: 'INTEGER', reference_model: 'TEXT', reference_config_id: 'INTEGER', reference_images: 'TEXT', edit_prompt: 'TEXT' },
    scenes: { image_model: 'TEXT', image_config_id: 'INTEGER', reference_model: 'TEXT', reference_config_id: 'INTEGER', reference_images: 'TEXT', edit_prompt: 'TEXT' },
    props: { image_model: 'TEXT', image_config_id: 'INTEGER', reference_model: 'TEXT', reference_config_id: 'INTEGER', reference_images: 'TEXT', edit_prompt: 'TEXT' },
    storyboards: { video_model: 'TEXT', video_config_id: 'INTEGER' },
    ai_service_configs: { video_cli_account_id: 'TEXT', owner_username: 'TEXT', owner_group_id: 'TEXT' },
    api_call_logs: { owner_username: 'TEXT', owner_group_id: 'TEXT' },
    sys_task: { owner_username: 'TEXT', owner_group_id: 'TEXT' },
    downmarket_dramas: { owner_username: 'TEXT', owner_group_id: 'TEXT' },
    novel_projects: { owner_username: 'TEXT', owner_group_id: 'TEXT' },
    ai_chats: { owner_username: 'TEXT', owner_group_id: 'TEXT' },
  }
  sqlite.transaction(() => {
    for (const [table, fields] of Object.entries(mediaColumns)) {
      const columns = new Set((sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(c => c.name))
      for (const [name, type] of Object.entries(fields)) {
        if (!columns.has(name)) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
      }
    }
  })()
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_dramas_script_project_id
    ON dramas(script_project_id) WHERE script_project_id IS NOT NULL`)
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_api_call_logs_owner_group ON api_call_logs(owner_group_id, id)`)
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_sys_task_owner_group ON sys_task(owner_group_id, id)`)
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_downmarket_dramas_owner_group ON downmarket_dramas(owner_group_id)`)
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_novel_projects_owner_group ON novel_projects(owner_group_id)`)
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_ai_chats_owner_group ON ai_chats(owner_group_id)`)
  sqlite.exec(`CREATE INDEX IF NOT EXISTS idx_ai_service_configs_owner_group ON ai_service_configs(owner_group_id)`)
  sqlite.exec(`INSERT OR IGNORE INTO ai_service_config_groups (config_id, group_id, created_at)
    SELECT id, owner_group_id, COALESCE(updated_at, created_at, '')
    FROM ai_service_configs
    WHERE owner_group_id IS NOT NULL AND TRIM(owner_group_id) != ''`)
  sqlite.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_config_video_cli_account
    ON ai_service_configs(provider, video_cli_account_id) WHERE video_cli_account_id IS NOT NULL`)
  const callColumns = new Set((sqlite.prepare('PRAGMA table_info(api_call_logs)').all() as { name: string }[]).map(c => c.name))
  if (!callColumns.has('request_key')) sqlite.exec('ALTER TABLE api_call_logs ADD COLUMN request_key TEXT')
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_api_call_logs_request_key ON api_call_logs(request_key, id)')
  const pendingKeys = sqlite.prepare('SELECT id, provider, category, model, task_id, drama_id, method, url, request FROM api_call_logs WHERE request_key IS NULL LIMIT 25')
  const saveKey = sqlite.prepare('UPDATE api_call_logs SET request_key = ? WHERE id = ?')
  sqlite.transaction(() => {
    while (true) {
      const rows = pendingKeys.all() as { id: number; provider: string; category: string; model: string | null; task_id: number | null; drama_id: number | null; method: string; url: string; request: string | null }[]
      if (!rows.length) break
      for (const row of rows) {
        const request = parseLoggedJson(row.request)
        const body = request && 'body' in Object(request) ? request.body : request
        const key = requestFingerprint({ provider: row.provider, category: row.category, model: row.model, taskId: row.task_id, dramaId: row.drama_id,
          method: row.method, url: row.url, headers: request?.headers,
          body: body?.contentType === 'multipart/form-data' || body?.binary || request?.truncated ? { legacyId: row.id, body } : body })
        saveKey.run(key, row.id)
      }
    }
  })()
  // 兼容已安装的桌面版；仅增加任务恢复元数据，不改写历史生成结果。
  const taskColumns = new Set((sqlite.prepare('PRAGMA table_info(sys_task)').all() as { name: string }[]).map(c => c.name))
  for (const [name, type] of Object.entries({ config_id: 'INTEGER', config_base_url: 'TEXT', stage: 'TEXT', error_code: 'TEXT' })) {
    if (!taskColumns.has(name)) sqlite.exec(`ALTER TABLE sys_task ADD COLUMN ${name} ${type}`)
  }
  const insertSeed = sqlite.prepare(SEED_SQL)
  const upgradeSeed = sqlite.prepare(UPGRADE_SQL)
  const removeSeed = sqlite.prepare(REMOVE_SQL)
  for (const s of stylePresetSeeds) {
    const ts = new Date().toISOString()
    insertSeed.run(s.name, s.value, s.prompt, s.description, s.sortOrder, ts, ts, s.value)
    const legacyPrompts = LEGACY_SEED_PROMPTS[s.value]
    if (legacyPrompts) {
      for (const legacyPrompt of legacyPrompts) {
        const res = upgradeSeed.run(s.name, s.prompt, s.description, s.sortOrder, ts, s.value, legacyPrompt)
        if (res.changes > 0) console.log(`🎨 风格预设「${s.name}」已升级为结构化提示词`)
      }
    }
  }
  for (const [value, prompt] of Object.entries(REMOVED_SEED_PROMPTS)) {
    const res = removeSeed.run(value, prompt)
    if (res.changes > 0) console.log(`🗑️ 风格预设「${value}」已下架`)
  }
}
