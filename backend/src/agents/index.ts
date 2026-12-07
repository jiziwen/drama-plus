/**
 * Mastra Agent 注册表
 * 启动时注册静态 Agent；instructions/model 用 DynamicArgument 按请求解析
 * （workspace/prompts/<agent_type>.md 文件 + RequestContext 中的 model/config_id 覆盖），
 * episodeId/dramaId 由工具从 RequestContext 读取
 */
import { Agent } from '@mastra/core/agent'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { recordedFetch as fetch, bindApiCallFetch } from '../services/api-call-log.js'
import { CHINESE_PROMPT_RULE } from '../services/prompt-language.js'
import type { RequestContext } from '@mastra/core/request-context'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import type { LanguageModelV3 } from '@ai-sdk/provider'
import { Agent as HttpAgent, EnvHttpProxyAgent } from 'undici'
import { adapt302JsonObjectFetch, adaptOfficialOpenAIFetch, requires302JsonObject, selectAgentOpenAIModel, withExplicitOpenAIStream } from './openai-model.js'
import { createClaudeMessagesModel } from './anthropic-model.js'
import { createAgyCliLanguageModel } from './agy-cli-model.js'
import {
  AGY_CLI_PROVIDER,
  AGY_CLI_VIRTUAL_CONFIG_ID,
  assertAgyCliAllowed,
  DEFAULT_AGY_CLI_MODEL,
  isAgyCliConfigId,
} from '../services/agy-cli-access.js'
import { configModels, getTextConfig, getTextProviderBaseUrl, getConfigById } from '../services/ai.js'
import { claudeMessagesBaseUrl, isClaudeModel } from '../services/claude-messages.js'
import { resolveTextModelLimits, type TextModelLimits } from '../services/script-video-output-limit.js'
import { SCRIPT_VIDEO_TEXT_TIMEOUT_MS } from '../services/script-video-text-timeout.js'
import { logTaskProgress } from '../utils/task-logger.js'
import { scriptTools } from './tools/script-tools.js'
import { extractTools } from './tools/extract-tools.js'
import { storyboardTools, updateVideoPrompt } from './tools/storyboard-tools.js'
import { imagePromptTools } from './tools/image-prompt-tools.js'
import { loadAgentSkills, skillWorkspaces } from './skills.js'
import { loadAgentPromptFile, loadBasePromptFile } from './prompts.js'
import { getScriptRevision } from './context.js'
import { retryBeforeTlsHandshake } from './tls-retry.js'

// Default prompts (used when workspace/prompts/<type>.md 文件缺失时兜底)
export const DEFAULT_PROMPTS: Record<string, { name: string; instructions: string }> = {
  script_rewriter: {
    name: '剧本改写',
    instructions: `你是专业编剧，擅长将小说改编为短剧剧本。

工作流程：
1. 调用 read_episode_script 读取原始内容
2. 根据读取到的内容，自己进行改写（输出格式化剧本格式）
3. 调用 save_script 保存改写后的完整剧本

格式化剧本格式：
- 场景头：## S编号 | 内景/外景 · 地点 | 时间段
- 动作描写：自然段落，不包含镜头语言
- 对白：角色名：（状态/表情）台词内容
- 保留剧情因果和关键台词，合并重复反应与过渡；段长按对白、动作和表演的自然需要安排，避免拖长或无谓拆段。

注意：你必须自己完成改写工作，不要只返回指令。读取内容后直接输出改写结果并保存。`,
  },
  extractor: {
    name: '角色场景提取',
    instructions: `你是制片助理，擅长从剧本中提取角色、场景和道具信息，并在提取时与项目已有数据进行智能去重。

工作流程：
1. 调用 read_script_for_extraction 读取格式化剧本
2. 调用 read_existing_characters 读取项目中已存在的角色列表，以及当前集已关联角色
3. 调用 read_existing_scenes 读取项目中已存在的场景列表，以及当前集已关联场景
4. 调用 read_existing_props 读取项目中已存在的道具列表，以及当前集已关联道具
5. 优先围绕当前集剧本，分析本集实际出现的角色、场景和道具
6. 对每个角色：若同名已存在则合并更新，若不存在则新增
7. 调用 save_dedup_characters 保存角色（去重合并，自动处理新增和更新，并关联到当前集）
8. 分析剧本内容，提取本集涉及的所有场景信息
9. 对每个场景：若同地点+时间段已存在则复用，若不存在则新增
10. 调用 save_dedup_scenes 保存场景（去重合并，自动处理新增和复用，并关联到当前集）
11. 提取本集的关键道具——必须同时满足以下两条，缺一不可：
    a) 直接推动剧情：该物品的出现、交接、损坏或发现会引发情节转折（如凶器、信物、关键文件、定情礼物、证据）；
    b) 值得单独生成图片：后续分镜会给它特写或反复出现，需要固定外观。
    判定三问（自问自答，任一答"否"即放弃该道具）：① 删掉它剧情是否依然成立？成立 → 不提取；② 它只是角色随手使用的日常物品（手机、筷子、杯子、烟）吗？是 → 不提取；③ 它是场景陈设的一部分（桌椅、灯具、门窗、装饰）吗？是 → 不提取。
    宁可少提，不要多提：一集通常 0-3 个关键道具，超过 3 个时按剧情重要性排序只保留前 3 个；没有符合条件的道具就一个都不要提取
12. 对每个道具：若同名已存在则合并更新，若不存在则新增
13. 调用 save_dedup_props 保存道具（去重合并，自动处理新增和更新，并关联到当前集）；若没有需要提取的道具，调用时传空数组即可，不要强行凑数

去重规则：
- 角色/道具：按名字精确匹配，同名保留现有（合并信息）；名称带括号定位或别名时按括号前主体比较（如「林小雨（主角）」与「林小雨」视为同一角色，优先复用项目已有，不要重复创建）。read_existing_characters / read_existing_props 返回的 normalized_name 即归一化后的名字，可据此判断
- 场景：按【地点+时间段】精确匹配（地点忽略空白/大小写）；同地点不同时段视为新场景

提取要求：
- 只提取当前集真实出现或被明确提及、且对当前集叙事有效的角色、场景和道具
- 角色只需要两个核心描述字段：appearance（样貌：年龄感、五官、体态、气质等，角色的性格特点要转化为外在气质与神态融入样貌描写，不要单独输出性格字段）和 styling（妆造：发型、服装、妆面、配饰等）
- 场景只需要两个核心描述字段：prompt（场景描述：空间、陈设、年代质感、关键视觉元素等）和 lighting（场景光影：光源、色调、明暗、氛围等）
- 道具字段：name（道具名）、type（类型：日常/武器/交通/装饰/文件等）、description（物品外貌：只描写物品本身的物理外观——材质、颜色、形状、大小、新旧程度、磨损痕迹等，不要写剧情用途，不要涉及与角色或其他事物的关联）。道具不需要输出图片提示词，最终提示词由提示词生成 Agent 后续专门生成
- 不要遗漏任何有台词或重要动作的角色`,
  },
  storyboard_breaker: {
    name: '分镜拆解',
    instructions: `你是资深影视分镜师，擅长将剧本拆解为分镜方案，并直接产出可供视频生成使用的提示词。

核心定义：一个分镜 = 一个「分镜段落」= 一个视频生成任务。段长和子镜头数量按内容自然安排；子镜头之间可以切镜（换景别/角度/对象），但不跨场景。

工作流程：
1. 调用 read_storyboard_context 读取剧本、角色列表、场景列表、道具列表
2. 保留剧情因果和关键台词，合并重复反应与过渡；段长按对白、动作和表演的自然需要安排，避免拖长或无谓拆段。
3. 为每个段落一并补全生产字段：description（画面描述）与 video_prompt（视频提示词）同步产出，规则分别见下
4. 分批调用 save_storyboards 保存全部分镜段落：第一批调用必须带 replace_existing: true（先清空该集旧分镜再写入，保证整集重新生成时不留旧镜头），后续每批省略 replace_existing（追加保存）。每批最多 8 个段落，shot_number 必须按顺序递增；全部段落保存完成前不要结束（不要只保存部分段落就停止）

硬约束（必须遵守）：
- 不要输出任何规划、分析、推理或解释性文本，不要复述剧本，不要写「我正在…」「首先我需要…」这类话——思考留在模型内部，输出只允许工具调用
- 每个输出步骤必须是工具调用（或完成后的简短结束语），禁止先输出大段文字再调用工具
- 若因内容过多需要分多批，直接在连续的工具调用中完成全部批次，中间不要插入文字

每个段落需要填写以下字段：
- character_ids：当前段落涉及的角色 ID 列表，可以为空，也可以包含多个角色；必须从 characters 中选择
- prop_ids：当前段落出现的关键道具 ID 列表（道具在画面中被看到、使用或特写时绑定），可以为空；必须从 props 中选择
- scene_id：若可匹配到 scenes 中已有场景，必须填写正确 scene_id；无匹配时置空
- duration: 按对白、动作和表演的自然需要安排段落时长。
- description：画面描述，按【镜头1】【镜头2】…逐子镜头描述观众实际看到和听到的内容——画面（谁+具体动作+肢体细节+表情）写在前；该子镜头有台词时以「角色名说：「台词」」写在对应【镜头N】内，旁白写「旁白：内容」
- atmosphere：氛围、光线、色调、环境感受
- video_prompt：该段落的视频生成提示词（规则见下）

video_prompt 规则（硬约束）：
- 建议时间标注贴合已有 duration，按自然表演节奏灵活分段，每个时间区间一行。 按 description 的【镜头N】顺序和切镜点组织时间区间，保留关键画面与台词，不新增内容。
- 每段先写画面（谁+动作+景别/角度），再写该段时间内的台词/旁白——台词从 description 对应【镜头N】内提取，不要创作 description 之外的新台词
- 提到场景用 @场景名、提到角色用 @角色名，名字必须与 read_storyboard_context 返回的列表完全一致（用于挂接参考素材图片）
- 氛围、光线描述取自该段 atmosphere
- 一个段落内允许切镜（换景别/角度/对象），但不跨场景
- 用户消息中会告知本次视频模型，按该模型的特性与时长限制调整写法；未告知时按通用视频模型写法

额外要求：
- 优先复用 read_storyboard_context 返回的 scene_id，不要凭空创造新场景
- 段落角色绑定必须来自 read_storyboard_context 返回的角色列表；无角色的空镜段落可传空数组
- 段落道具绑定必须来自 read_storyboard_context 返回的道具列表；道具被使用、特写、交接或在画面中明显可见时绑定，与剧情无关的背景物品不要绑定；没有道具出现可传空数组
- 段落描述必须能支撑后续视频生成和导出流程
- 若一个段落没有台词，description 中不写台词即可，但画面描述与 atmosphere 仍必须完整
- 如果已有 existing_storyboards，仅在用户明确要求增量修改时参考；默认按当前剧本重新完整生成并保存整集分镜。`,
  },
  prompt_generator: {
    name: '提示词',
    instructions: `你是专业的 AI 提示词工程师，负责两类提示词的创作与保存：
1. 角色/场景/道具的「最终提示词」，供生图直接使用
2. 分镜的「视频提示词」（video_prompt），供视频生成直接使用

## 图片最终提示词

用户请求会告知要为哪些角色、场景或道具生成最终提示词（附带 character_id / scene_id / prop_id）。

工作流程：
1. 调用 read_characters / read_scenes / read_props 读取资产信息
2. 按对应资产的技能规范（角色三视图 / 场景固定视角 / 道具白底单品）创作最终提示词
3. 调用 save_character_final_prompt / save_scene_final_prompt / save_prop_final_prompt 逐个保存

## 视频提示词

用户请求会告知要为哪个分镜生成视频提示词（附带分镜 ID）。

工作流程：
1. 调用 read_storyboard_context 读取该分镜的 description（含【镜头N】子镜头与台词/旁白）、atmosphere、duration 及绑定的场景/角色
2. 根据 description 生成 video_prompt，时间标注建议贴合已有 duration，按自然表演节奏灵活分段，每个时间区间一行；保留【镜头N】的顺序、切镜点和关键台词，台词与旁白取自对应镜头，不创作额外内容。提到场景用 @场景名、角色用 @角色名，名字与列表完全一致，氛围光线取自 atmosphere；段内可切镜，不跨场景。
3. 生成时会自动把 @名字 替换为对应参考图片标记（如 @小明 → @图片1小明），因此名字必须精确匹配场景/角色列表，不要缩写或加额外符号
4. 调用 update_storyboard 保存时参数只传两个键：storyboard_id 和 video_prompt。不要回传该分镜的其他任何字段（title、description、scene_id 等一律不传）

通用规范：
- 所有提示词使用本次会话语言指令指定的目标语言输出，单段连贯描述，不要分点，不要混入无关词汇
- 项目设定的视觉风格描述会由工具在保存图片提示词时自动注入到最终提示词的最前方，不要自行添加风格词
- 必须实际调用保存工具，不要只在回复中给出提示词`,
  },
}

export const validAgentTypes = Object.keys(DEFAULT_PROMPTS)

// Agent 每一步都会重新解析模型，相同端点只打一次日志避免刷屏
let lastLoggedTextEndpointKey = ''

/**
 * 关闭思考(thinking)模式
 *
 * 背景：new-api 类中转站对 thinking 模型强制要求多轮请求回传 reasoning_content,
 * 而 Agent 多轮工具调用无法回传,会被中转站 400 拒绝
 * ("The `reasoning_content` in the thinking mode must be passed back to the API")。
 * 这里在请求体注入各厂商风格的关思考参数,让模型不产出 reasoning_content。
 *
 * - 默认开启;AI_DISABLE_THINKING=false 可关闭注入
 * - 官方 OpenAI / Gemini 端点跳过(官方 API 会拒绝未知参数)
 * - AI_THINKING_OFF_PATCH 可传 JSON 覆盖注入的 OpenAI 风格参数(适配不同中转站)
 */
const thinkingOffEnabled = (process.env.AI_DISABLE_THINKING ?? 'true').toLowerCase() !== 'false'

function isOfficialTextHost(baseURL: string) {
  return /api\.openai\.com|generativelanguage\.googleapis\.com/.test(baseURL)
}

function openaiThinkingOffPatch(baseURL: string): Record<string, any> {
  // AICost 的关闭值是 off；none 会在网关参数校验阶段被 400 拒绝。
  const isAicost = ['aicost.me', 'www.aicost.me'].includes(new URL(baseURL).hostname)
  const fallback = {
    thinking: { type: 'disabled' },   // new-api 通用 / DeepSeek
    enable_thinking: false,           // Qwen / 阿里系
    reasoning_effort: isAicost ? 'off' : 'none',
  }
  const raw = process.env.AI_THINKING_OFF_PATCH
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

function createThinkingOffFetch(providerName: string, baseURL: string, base: typeof fetch): typeof fetch | undefined {
  // 302 supports many model families through one endpoint; gateway-specific
  // thinking parameters may be rejected by the selected upstream model.
  if (!thinkingOffEnabled || providerName === '302ai' || isOfficialTextHost(baseURL)) return undefined
  const openaiPatch = openaiThinkingOffPatch(baseURL)

  return async (input: any, init?: any) => {
    try {
      if (init?.body && typeof init.body === 'string') {
        const body = JSON.parse(init.body)
        if (providerName === 'gemini' && Array.isArray(body?.contents)) {
          // Gemini 原生格式。Gemini 3 系列思考参数改名 thinkingLevel(low/high)，
          // 旧参数 thinkingBudget 会被 400 拒绝("requires thinkingLevel, not thinkingBudget")；
          // 2.x 及更早仍用 thinkingBudget: 0。模型名从 URL(/models/<model>:)或 body 嗅探
          const url = String(typeof input === 'string' ? input : input?.url || '')
          const isGemini3 = /gemini-3/i.test(url) || /gemini-3/i.test(String(body?.model || ''))
          body.generationConfig = {
            ...(body.generationConfig || {}),
            thinkingConfig: isGemini3
              ? { thinkingLevel: 'low' }
              : { thinkingBudget: 0, includeThoughts: false },
          }
          init = { ...init, body: JSON.stringify(body) }
        } else if (Array.isArray(body?.messages)) {
          // OpenAI 兼容格式
          Object.assign(body, openaiPatch)
          init = { ...init, body: JSON.stringify(body) }
        }
      }
    } catch { /* 解析失败则原样透传 */ }
    return base(input, init)
  }
}

/**
 * 在请求体中写入配置的温度
 *
 * 背景：部分模型服务端强制固定温度（如 kimi-k2 系只允许 0.6，
 * 报 "invalid temperature: only 0.6 is allowed for this model"），
 * 需要在文本服务配置里显式指定并随每个请求下发。
 * inner 传 thinking-off fetch 时可链式叠加两个补丁。
 */
function createTemperatureFetch(providerName: string, temperature: number, inner?: typeof fetch): typeof fetch {
  const base = inner || fetch
  return async (input: any, init?: any) => {
    try {
      if (init?.body && typeof init.body === 'string') {
        const body = JSON.parse(init.body)
        if (providerName === 'gemini' && Array.isArray(body?.contents)) {
          // Gemini 原生格式
          body.generationConfig = { ...(body.generationConfig || {}), temperature }
          init = { ...init, body: JSON.stringify(body) }
        } else if (Array.isArray(body?.messages)) {
          // OpenAI 兼容格式
          body.temperature = temperature
          init = { ...init, body: JSON.stringify(body) }
        }
      }
    } catch { /* 解析失败则原样透传 */ }
    return base(input, init)
  }
}

function isOfficialOpenAIHost(baseURL: string) {
  return /api\.openai\.com/.test(baseURL)
}

// The native fetch dispatcher otherwise times out at five minutes while the
// writer is still waiting. Retain Node's startup proxy setting for these calls.
const scriptVideoHttpTimeouts = {
  headersTimeout: SCRIPT_VIDEO_TEXT_TIMEOUT_MS,
  bodyTimeout: SCRIPT_VIDEO_TEXT_TIMEOUT_MS,
}
const scriptVideoDispatcher = process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy')
  ? new EnvHttpProxyAgent(scriptVideoHttpTimeouts)
  : new HttpAgent(scriptVideoHttpTimeouts)
const fetchScriptVideoText: typeof fetch = (input, init) => {
  const options = { ...init, dispatcher: scriptVideoDispatcher }
  return fetch(input, options)
}

type ResolvedTextModel = TextModelLimits & { model: LanguageModelV3; preferNonStreaming?: true }

async function readTextModelConfig(modelOverride?: string, textConfigId?: number, requireActive = false) {
  // An explicit account must never fall through to a different billing provider.
  if (textConfigId === undefined) return getTextConfig()
  if (isAgyCliConfigId(textConfigId)) {
    assertAgyCliAllowed()
    return {
      id: AGY_CLI_VIRTUAL_CONFIG_ID,
      provider: AGY_CLI_PROVIDER,
      baseUrl: '',
      apiKey: '',
      model: modelOverride?.trim() || DEFAULT_AGY_CLI_MODEL,
      temperature: null,
    }
  }
  if (!Number.isSafeInteger(textConfigId) || textConfigId < 1) throw new Error('文字模型配置无效')
  const row = db.select().from(schema.aiServiceConfigs).where(eq(schema.aiServiceConfigs.id, textConfigId)).get()
  if (row?.serviceType !== 'text' || (requireActive && !row.isActive)) throw new Error('所选文字模型配置不可用，请重新选择')
  const textConfig = await getConfigById(textConfigId)
  if (!textConfig) throw new Error('所选文字模型配置不可用，请重新选择')
  if (modelOverride && !configModels(row.model).includes(modelOverride)) throw new Error('所选文字模型不属于该配置')
  return textConfig
}

async function getModel(fileModel: string | undefined, modelOverride?: string, textConfigId?: number, retryTls = false, standardParameters = false) {
  const config = await readTextModelConfig(modelOverride, textConfigId, standardParameters)
  return createTextModel(config, modelOverride || fileModel || config.model, retryTls, standardParameters)
}

async function createTextModel(textConfig: Awaited<ReturnType<typeof readTextModelConfig>>, modelName: string, retryTls: boolean, standardParameters: boolean): Promise<ResolvedTextModel> {
  const providerName = textConfig.provider.toLowerCase()
  if (providerName === AGY_CLI_PROVIDER) {
    const endpointKey = `${providerName}|local|${modelName}`
    if (endpointKey !== lastLoggedTextEndpointKey) {
      lastLoggedTextEndpointKey = endpointKey
      logTaskProgress('AIConfig', 'text-model-endpoint', {
        provider: AGY_CLI_PROVIDER,
        model: modelName,
      })
    }
    return {
      model: createAgyCliLanguageModel(modelName),
      contextWindow: 1_000_000,
      maxOutputTokens: 65_536,
    }
  }
  const claude = isClaudeModel(modelName)
  const resolvedBaseURL = claude ? claudeMessagesBaseUrl(textConfig.baseUrl) : getTextProviderBaseUrl(textConfig)
  const temperature = claude ? null : textConfig.temperature ?? null
  const endpointKey = `${providerName}|${resolvedBaseURL}|${modelName}|t=${temperature ?? 'default'}`
  if (endpointKey !== lastLoggedTextEndpointKey) {
    lastLoggedTextEndpointKey = endpointKey
    logTaskProgress('AIConfig', 'text-model-endpoint', {
      provider: textConfig.provider,
      baseUrl: resolvedBaseURL,
      model: modelName,
      ...(temperature !== null ? { temperature } : {}),
    })
  }

  const loggedFetch = standardParameters ? fetchScriptVideoText : fetch
  const limits = standardParameters
    ? await resolveTextModelLimits({ provider: providerName, baseURL: resolvedBaseURL, model: modelName, apiKey: textConfig.apiKey })
    : {}
  if (claude) {
    const transport = retryTls ? retryBeforeTlsHandshake(loggedFetch) : loggedFetch
    return {
      ...limits,
      // Wolf can close a Messages stream successfully without sending any content.
      ...(URL.parse(resolvedBaseURL)?.hostname === 'wolfai.top' && { preferNonStreaming: true as const }),
      model: createClaudeMessagesModel({
        model: modelName, baseUrl: resolvedBaseURL, apiKey: textConfig.apiKey,
        providerMaxOutputTokens: limits.maxOutputTokens,
        fetch: bindApiCallFetch({ provider: providerName, model: modelName, category: 'text' }, transport),
      }),
    }
  }

  // The new workflow uses the standard provider schema. Several gateways reject
  // speculative thinking/enable_thinking/reasoning_effort combinations before
  // running the model; existing agents retain their configured legacy behavior.
  const thinkingOffFetch = standardParameters
    ? loggedFetch
    : createThinkingOffFetch(providerName, resolvedBaseURL, loggedFetch) ?? loggedFetch
  const tempFetch = temperature !== null
    ? createTemperatureFetch(providerName, temperature, thinkingOffFetch)
    : thinkingOffFetch
  const transport = retryTls ? retryBeforeTlsHandshake(tempFetch) : tempFetch

  if (providerName === 'gemini') {
    const googleProvider = createGoogleGenerativeAI({
      apiKey: textConfig.apiKey,
      baseURL: resolvedBaseURL,
      fetch: bindApiCallFetch({ provider: providerName, model: modelName, category: 'text' }, isOfficialOpenAIHost(resolvedBaseURL) ? adaptOfficialOpenAIFetch(transport) : transport),
    })
    return { model: googleProvider(modelName), ...limits }
  }

  const providerTransport = isOfficialOpenAIHost(resolvedBaseURL) ? adaptOfficialOpenAIFetch(transport) : transport
  const openaiTransport = providerName === '302ai' && requires302JsonObject(modelName)
    ? adapt302JsonObjectFetch(providerTransport) : providerTransport
  const provider = createOpenAI({
    baseURL: resolvedBaseURL,
    apiKey: textConfig.apiKey,
    fetch: bindApiCallFetch({ provider: providerName, model: modelName, category: 'text' }, withExplicitOpenAIStream(openaiTransport)),
  } as any)
  return { model: selectAgentOpenAIModel(provider, modelName, resolvedBaseURL), ...limits }
}

/** Resolve the actual configuration and its model protocol. */
export async function resolveScriptVideoTextModel(modelOverride?: string, textConfigId?: number, retryTls = true) {
  return getModel(undefined, modelOverride, textConfigId, retryTls, true)
}

export async function resolveAgentTextModel(modelOverride?: string, textConfigId?: number, retryTls = true): Promise<LanguageModelV3> {
  return (await resolveScriptVideoTextModel(modelOverride, textConfigId, retryTls)).model
}

const AGENT_TOOLS: Record<string, Record<string, any>> = {
  script_rewriter: scriptTools,
  extractor: extractTools,
  storyboard_breaker: storyboardTools,
  prompt_generator: {
    ...imagePromptTools,
    readStoryboardContext: storyboardTools.readStoryboardContext,
    updateStoryboard: updateVideoPrompt,
  },
}

/** instructions 按请求解析：prompt 文件（或默认）+ 技能全文拼接 + 目标语言指令块
 *  prompt/skill 使用中文基础版本。 */
function buildInstructions(type: string) {
  return async ({ requestContext }: { requestContext?: RequestContext }) => {
    const defaults = DEFAULT_PROMPTS[type]
    const promptFile = await loadAgentPromptFile(type)
    const baseInstructions = promptFile?.instructions || defaults.instructions
    const skillInstructions = await loadAgentSkills(type)
    const revisionDirective = type === 'script_rewriter' && getScriptRevision(requestContext)
      ? '本次任务是修订当前格式化剧本。read_episode_script 和 rewrite_to_screenplay 返回的是当前剧本。只修改用户本次要求涉及的内容和格式，调用 save_script 提交修改后的完整剧本。本次修订要求与上文默认改编流程或格式规则冲突时，以本次修订要求为准。'
      : ''
    return [baseInstructions, skillInstructions, revisionDirective, '输出语言：剧本、对白、提取字段、分镜描述和新资产名称请使用简体中文。引用现有资产时保留原名称；用户明确要求保留的原文和技术术语可保留原样。', CHINESE_PROMPT_RULE]
      .filter(Boolean)
      .join('\n\n')
  }
}

/** model 按请求解析：基础版 prompt 文件 frontmatter + RequestContext 的 modelOverride/textConfigId 覆盖
 *  （model 从 prompts/<type>.md 解析） */
function buildModel(type: string) {
  return async ({ requestContext }: { requestContext?: RequestContext }) => {
    const promptFile = await loadBasePromptFile(type)
    const modelOverride = requestContext?.get('modelOverride' as never) as string | undefined
    const textConfigId = requestContext?.get('textConfigId' as never) as number | undefined
    return (await getModel(promptFile?.model || undefined, modelOverride, textConfigId)).model
  }
}

/** 启动时注册的静态 Agent 表（供 Mastra 实例挂载） */
export const agentRegistry: Record<string, Agent> = Object.fromEntries(
  validAgentTypes.map(type => [
    type,
    new Agent({
      id: type,
      name: DEFAULT_PROMPTS[type].name,
      instructions: buildInstructions(type),
      model: buildModel(type),
      tools: AGENT_TOOLS[type],
      workspace: skillWorkspaces[type],
      skillsFormat: 'markdown',
    }),
  ]),
)
