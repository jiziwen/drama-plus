import type { validateStoryboard } from "../../../backend/workspace/skills/script-to-video/scripts/validation";
import {
  getPreviewCardBoundAssetIds,
  type PreviewAsset,
  type PreviewCard,
} from "./scriptVideoPreview";
import {
  annotateScriptVideoAssets,
  describeScriptVideoReferenceProblem,
  isScriptVideoPromptUpload,
  withoutCameraOnlyScriptVideoAssets,
  type MentionAsset,
} from "../../../backend/src/services/script-video-mentions";
import { scriptVideoPromptStylePrefix } from "../../../backend/src/services/script-video-style";
import { scriptVideoStoryboardBody } from "../../../backend/src/services/script-video-format";
import { getScriptVideoMaterialUse, type ScriptVideoDeliveryOptions } from "../../../backend/src/services/script-video-delivery";
import { scriptVideoFinalPromptAssetIds } from "../../../backend/src/services/script-video-final-prompt-edit";
import { isCompleteScriptVideoCultivationShot } from "../../../backend/src/services/script-video-cultivation";
import type { ScriptVideoStoryboardMode } from "../../../backend/src/services/script-video-storyboard-mode";
import { getScriptVideoSourceCoverageIssues } from "../../../backend/src/services/script-video-source-coverage";
import { assertScriptVideoCards, getScriptVideoContentWarnings, hasInvalidScriptVideoTimeline, ScriptVideoAIError, type ScriptVideoIssue, type ScriptVideoProduction } from "../../../backend/src/services/script-video-types";

export type PreviewValidation = ReturnType<typeof validateStoryboard> & {
  cardCount: number;
  warnings: ScriptVideoIssue[];
};

export type PreviewAssetContext = Pick<ScriptVideoDeliveryOptions, "stylePreset" | "cast" | "promptMode" | "assetNameCache"> & {
  script?: string;
  episodeNumber?: number;
  production?: ScriptVideoProduction;
  storyboardMode?: ScriptVideoStoryboardMode;
  scope?: "episode" | "card" | "prefix";
  episodeAssetIds?: readonly string[];
};

const cardInspectionCache = new WeakMap<PreviewCard, { sig: string; value: ReturnType<typeof computePreviewCardAssets> }>();

function assetsFingerprint(assets: readonly PreviewAsset[]) {
  let out = String(assets.length);
  for (const asset of assets) {
    out += `\0${asset.id}|${asset.name}|${asset.kind ?? ''}|${asset.isCrowd ? 1 : 0}|${asset.image ? '1' : '0'}|${asset.voiceMode ?? ''}|${asset.voiceAudio?.url ? '1' : '0'}|${asset.assetIdentity ?? ''}|${asset.aliases?.join(',') ?? ''}`;
  }
  return out;
}

function cardInspectionSignature(card: PreviewCard, assets: readonly PreviewAsset[], context: PreviewAssetContext) {
  const shotsSig = Array.isArray(card.shots)
    ? card.shots.map(shot => `${shot.id}:${shot.duration}:${shot.visualAssetIds?.join(',') ?? ''}:${shot.speakerAssetIds?.join(',') ?? ''}:${shot.camera?.length ?? 0}:${shot.action?.length ?? 0}:${shot.dialogue?.length ?? 0}`).join(';')
    : '';
  const editSig = card.finalPromptEdit
    ? `${card.finalPromptEdit.text}\x1e${card.finalPromptEdit.promptMode ?? ''}\x1e${card.finalPromptEdit.bodyOnly ? 1 : 0}\x1e${card.finalPromptEdit.references.map(ref => `${ref.key}:${ref.tag}:${ref.name}:${ref.named ? 1 : 0}`).join(',')}`
    : '';
  const styleSig = context.stylePreset ? `${context.stylePreset.id ?? ''}:${context.stylePreset.name ?? ''}:${context.stylePreset.promptPrefix ?? ''}` : '';
  const castSig = context.cast?.map(item => item.name).join(',') ?? '';
  const planSig = card.assetPlan
    ? `${card.assetPlan.assetIds.join(',')}|${card.assetPlan.imageAssetIds.join(',')}|${card.assetPlan.speakerAssetIds.join(',')}|${card.assetPlan.audioAssetIds.join(',')}|${card.assetPlan.issues.length}`
    : '';
  return [
    card.prompt,
    card.assetIds.join(','),
    card.openingAssetIds?.join(',') ?? '',
    card.manualAssetIds?.join(',') ?? '',
    card.manualReferenceAssetIds?.join(',') ?? '',
    card.excludedAssetIds?.join(',') ?? '',
    card.excludeBlackVideoReference ? '1' : '0',
    card.referenceVideos?.map(video => video.url).join(',') ?? '',
    card.characters ?? '',
    card.promptNeedsSync ? '1' : '0',
    card.manuallyAdded ? '1' : '0',
    shotsSig,
    editSig,
    planSig,
    styleSig,
    castSig,
    context.promptMode ?? '',
    context.episodeAssetIds?.join(',') ?? '*',
    assetsFingerprint(assets),
  ].join('\x1f');
}

function assetExplicitlyMentionedInPrompt(asset: Pick<PreviewAsset, "name" | "aliases" | "kind">, promptText: string) {
  if (!promptText.includes("@")) return false;
  if (asset.name && promptText.includes("@" + asset.name)) return true;
  if ((asset.kind === "character" || asset.kind === "creature") && asset.name && promptText.includes(`@音色[${asset.name}]`)) return true;
  return (asset.aliases ?? []).some(alias => {
    const trimmed = alias.trim();
    return !!trimmed && promptText.includes("@" + trimmed);
  });
}

export function previewAssetsInEpisode(card: PreviewCard, assets: PreviewAsset[], context: PreviewAssetContext) {
  if (!context.episodeAssetIds) return assets;
  if (card.finalPromptEdit?.bodyOnly) return assets;
  const excluded = new Set(card.excludedAssetIds);
  const editedIds = card.finalPromptEdit ? scriptVideoFinalPromptAssetIds(card.finalPromptEdit, assets) : [];
  const missingPlanIds = (card.assetPlan?.issues ?? []).flatMap(issue =>
    issue.code === "ASSET_PLAN_MISSING" && issue.usage === "visual" && issue.candidateIds.length === 1 && !excluded.has(issue.candidateIds[0]!)
      ? [issue.candidateIds[0]!]
      : [],
  );
  const promptText = card.finalPromptEdit?.text ?? card.prompt ?? "";
  const explicitlyMentionedIds = promptText.includes("@")
    ? assets.filter(asset => !excluded.has(asset.id) && assetExplicitlyMentionedInPrompt(asset, promptText)).map(asset => asset.id)
    : [];
  const ids = new Set([
    ...context.episodeAssetIds,
    ...getPreviewCardBoundAssetIds(card),
    ...editedIds,
    ...missingPlanIds,
    ...explicitlyMentionedIds,
  ]);
  return assets.filter(asset => ids.has(asset.id));
}

export function inspectPreviewPromptEdit(
  card: PreviewCard,
  prompt: string,
  assets: PreviewAsset[],
  context: PreviewAssetContext,
  pendingReferenceIds: readonly string[] = [],
) {
  const draft = { ...card, prompt, assetPlan: undefined, assetIds: getPreviewCardBoundAssetIds(card) };
  const available = previewAssetsInEpisode(card, assets, context);
  const availableIds = new Set(available.map(asset => asset.id));
  const planBoundIds = card.assetPlan ? new Set(getPreviewCardBoundAssetIds(card)) : availableIds;
  const assetNameCache = context.assetNameCache ?? new WeakMap<MentionAsset, string[]>();
  const explicitOutsideIds = (text: string) => !text.includes("@") ? [] : annotateScriptVideoAssets(text, assets, draft.assetIds, {
    card: draft, characters: card.characters, cast: context.cast, assetNameCache,
    protectedPrefix: context.stylePreset && scriptVideoPromptStylePrefix(context.stylePreset),
  }).mentions.filter(hit => hit.explicit && !hit.literal && hit.usage !== "context" && !planBoundIds.has(hit.id)).map(hit => hit.id);
  const outside = (card.assetPlan || available.length < assets.length) ? explicitOutsideIds(prompt) : [];
  const previous = new Set(outside.length ? explicitOutsideIds(card.prompt) : []);
  const pending = new Set(pendingReferenceIds);
  const newIds = [...new Set(outside.filter(id => !previous.has(id) || pending.has(id)))];
  const newAssets = new Set(newIds);
  const referenceAssets = newIds.length ? assets.filter(asset => availableIds.has(asset.id) || newAssets.has(asset.id)) : available;
  draft.assetIds.push(...newIds);
  return { ...inspectPreviewCardAssets(draft, referenceAssets, { ...context, assetNameCache }), pendingReferenceIds: newIds, referenceAssets };
}

export function getPreviewMaterialUse(
  card: PreviewCard,
  assets: PreviewAsset[],
  context: PreviewAssetContext,
) {
  const current = card.promptNeedsSync ? { ...card, prompt: scriptVideoStoryboardBody(card) } : card;
  return getScriptVideoMaterialUse(current, previewAssetsInEpisode(current, assets, context), context);
}

export function inspectPreviewCardAssets(
  card: PreviewCard,
  assets: PreviewAsset[],
  context: PreviewAssetContext = {},
) {
  const scoped = previewAssetsInEpisode(card, assets, context);
  const sig = cardInspectionSignature(card, scoped, context);
  const cached = cardInspectionCache.get(card);
  if (cached && cached.sig === sig) return cached.value;
  const value = computePreviewCardAssets(card, scoped, context);
  cardInspectionCache.set(card, { sig, value });
  return value;
}

function computePreviewCardAssets(
  card: PreviewCard,
  assets: PreviewAsset[],
  context: PreviewAssetContext = {},
) {
  const prompt = typeof card.prompt === "string" ? card.prompt : "";
  const protectedPrefix = context.stylePreset && scriptVideoPromptStylePrefix(context.stylePreset);
  const assetNameCache = context.assetNameCache;
  if (card.assetPlan) {
    const plan = card.assetPlan;
    const ids = new Set(getPreviewCardBoundAssetIds(card));
    const available = assets.filter(asset => ids.has(asset.id) ||
      assetExplicitlyMentionedInPrompt(asset, prompt));
    const plannedShots = new Map(plan.shots.map(shot => [shot.shotId, shot]));
    const shots = card.shots.map(shot => ({ ...shot,
      visualAssetIds: plannedShots.get(shot.id)?.visualAssetIds ?? [],
      speakerAssetIds: plannedShots.get(shot.id)?.speakerAssetIds ?? [],
    }));
    const references = annotateScriptVideoAssets(prompt, available, [...ids], {
      card: { ...card, shots }, characters: card.characters, cast: context.cast,
      excludedIds: card.excludedAssetIds, protectedPrefix, assetNameCache,
    });
    const byId = new Map(assets.map(asset => [asset.id, asset]));
    const materialUse = getPreviewMaterialUse(card, assets, context);
    const warnings: { code: string; message: string }[] = plan.issues.map(({code, message}) => ({code, message}));
    for (const id of materialUse.imageIds) {
      if (!byId.get(id)?.image) warnings.push({ code: "ASSET_GAP", message: `缺少「${byId.get(id)?.name || id}」的配图，请补齐素材。` });
    }
    return { ...references, problems: [], selectedAssetIds: [...ids], materialUse, issues: [], warnings };
  }
  const references = annotateScriptVideoAssets(prompt, assets, card.assetIds, {
    card,
    characters: card.characters,
    cast: context.cast,
    excludedIds: card.excludedAssetIds,
    autoBind: true,
    protectedPrefix,
    assetNameCache,
  });
  const effectiveCard = withoutCameraOnlyScriptVideoAssets({ ...card, shots: Array.isArray(card.shots) ? card.shots : [] }, assets, references);
  const shots = effectiveCard.shots;
  const bound = new Set(effectiveCard.assetIds);
  const byId = new Map(assets.map(asset => [asset.id, asset]));
  const materialUse = getPreviewMaterialUse(effectiveCard, assets, context);
  const visual = new Set([
    ...(card.openingAssetIds || []),
    ...shots.flatMap(shot => shot.visualAssetIds || []),
    ...references.mentions.filter(hit => hit.explicit && (hit.usage === "visual" ||
      hit.usage === "context" && !hit.literal)).map(hit => hit.id),
  ]);
  const missing = [...visual]
    .filter(id => byId.has(id))
    .filter(id => !byId.get(id)?.image)
    .map(id => byId.get(id)?.name || id);
  const unbound = [...new Set(references.mentions
    .filter(hit => hit.explicit && !bound.has(hit.id) &&
      ((hit.usage === "visual" || hit.usage === "context" && !hit.literal) && materialUse.imageIds.includes(hit.id) ||
       hit.usage === "speaker" && materialUse.speakerIds.includes(hit.id) ||
       hit.usage === "audio" && materialUse.audioIds.includes(hit.id)))
    .map(hit => `@${hit.name}`))];
  const warnings: { code: string; message: string }[] = [];
  if (bound.size !== effectiveCard.assetIds.length)
    warnings.push({ code: "DUPLICATE_ASSET", message: "存在重复配图。" });
  for (const id of bound)
    if (!byId.has(id)) warnings.push({ code: "UNKNOWN_ASSET_ID", message: `素材 ID 不在本项目中：${id}` });
  const declared = [
    { ids: card.openingAssetIds || [], speaker: false },
    ...shots.flatMap(shot => [
      { ids: shot.visualAssetIds || [], speaker: false },
      { ids: shot.speakerAssetIds || [], speaker: true },
    ]),
  ];
  for (const { ids, speaker } of declared) {
    for (const id of ids) {
      const asset = byId.get(id);
      if (!asset) warnings.push({ code: "UNKNOWN_ASSET_ID", message: `镜头素材 ID 不在本项目中：${id}` });
      else if (!bound.has(id)) warnings.push({ code: "UNBOUND_ASSET", message: `请为本段绑定 @${asset.name}。` });
      if (asset && speaker && asset.kind !== "character")
        warnings.push({ code: "SPEAKER_ASSET_KIND", message: `发声者须使用角色素材：@${asset.name}` });
    }
  }
  if (missing.length)
    warnings.push({ code: "ASSET_GAP", message: `缺少「${missing.join("、")}」的配图，请重新选择素材。` });
  for (const problem of references.problems)
    warnings.push({
      code: problem.type === "ambiguous" ? "AMBIGUOUS_ASSET" : "UNKNOWN_ASSET",
      message: `${describeScriptVideoReferenceProblem(prompt, problem)}。`,
    });
  if (unbound.length)
    warnings.push({ code: "UNBOUND_ASSET", message: `请在「视频提示词」的 @ 菜单重新选取 ${unbound.join("、")}。` });
  const inferredMissing = materialUse.imageIds
    .filter(id => !visual.has(id) && byId.has(id) && !byId.get(id)?.image)
    .map(id => byId.get(id)!.name);
  if (inferredMissing.length)
    warnings.push({ code: "ASSET_GAP", message: `文案可能使用了「${inferredMissing.join("、")}」，请核对是否需要补充配图。` });
  const inferredUnbound = [...new Set(references.mentions
    .filter(hit => !hit.explicit && !bound.has(hit.id) &&
      ((hit.usage === "visual" || hit.usage === "context" && !hit.literal) && materialUse.imageIds.includes(hit.id) ||
       hit.usage === "speaker" && materialUse.speakerIds.includes(hit.id)))
    .map(hit => hit.name))];
  if (inferredUnbound.length)
    warnings.push({ code: "UNBOUND_ASSET", message: `文案可能使用了尚未绑定的「${inferredUnbound.join("、")}」，可在分镜中补充素材。` });
  return { ...references, selectedAssetIds: effectiveCard.assetIds, materialUse, issues: [] as { code: string; message: string }[], warnings };
}

/** Only execution requirements block automatic actions. Natural-language
 * directions and inferred material usage remain available to the editor. */
export function validatePreviewCards(
  cards: PreviewCard[],
  assets: PreviewAsset[],
  context?: PreviewAssetContext,
): PreviewValidation {
  const sharedContext = context
    ? (context.assetNameCache ? context : { ...context, assetNameCache: new WeakMap<MentionAsset, string[]>() })
    : { assetNameCache: new WeakMap<MentionAsset, string[]>() };
  const result: PreviewValidation = {
    ok: true, issues: [], segments: [], beatCount: 0, packageCount: 0, promptCount: 0,
    cardCount: cards.length, warnings: [],
  };
  const error = (code: string, message: string) =>
    result.issues.push({ level: "ERROR", code, message });
  if (!cards.length) error("NO_CARDS", "本集尚无分镜片段。");
  const cardIds = new Set<string>();
  const displayedPlanWarnings = new Set<string>();
  const warningKey = ({ cardId, code, message }: ScriptVideoIssue) => JSON.stringify(
    cardId && (code === "PROMPT_DURATION" || code === "PROMPT_TIMELINE") ? [cardId, code] : [cardId, code, message],
  );
  for (const [index, card] of cards.entries()) {
    const prefix = `「${card.title}」`;
    if (typeof card.id !== "string" || !card.id.trim() || cardIds.has(card.id)) error("CARD_ID_DUPLICATE", `${prefix}片段标识无效或重复。`);
    cardIds.add(card.id);
    if (card.promptNeedsSync)
      error("PROMPT_STALE", `${prefix}分镜已修改，请先让 AI 同步提示词，或完成提示词修改。`);
    if (typeof card.prompt !== "string" || !card.prompt.trim() || (card.finalPromptEdit && !card.finalPromptEdit.text.trim())) {
      error("EMPTY_PROMPT", `${prefix}视频提示词为空。`);
      continue;
    }
    if (!card.preservePromptFormat && [card.opening, card.scene, card.characters, card.independentGeneration, card.ending].some(value => typeof value !== "string" || !value.trim()))
      result.warnings.push({ code: "FORMAL_METADATA_MISSING", cardId: card.id, message: `${prefix}部分场景、人物或衔接说明未填写，请按需要核对。` });
    const declared = card.prompt.match(/(?:全段|本段总时长|总时长)\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?)\s*秒/u);
    if (declared && Number(declared[1]) !== card.duration)
      result.warnings.push({ code: "PROMPT_DURATION", cardId: card.id, message: `${prefix}提示词写了 ${declared[1]} 秒，实际片段为 ${card.duration} 秒，请核对文案。` });
    if (hasInvalidScriptVideoTimeline(card.prompt, card.duration))
      result.warnings.push({ code: "PROMPT_TIMELINE", cardId: card.id, message: `${prefix}提示词时码与片段时长可能不一致，请核对镜头安排。` });
    if (!Number.isFinite(card.duration) || card.duration <= 0 || card.duration > 30)
      error("DUR008", `${prefix}片段时长须大于 0 秒且不超过 30 秒。`);
    if (!Array.isArray(card.shots) || !card.shots.length) {
      error("DUR007", `${prefix}缺少分镜镜头。`);
      continue;
    }
    if (card.shots.some(shot => !shot || !Number.isFinite(shot.duration) || shot.duration <= 0 || shot.duration > 30)) {
      error("DUR006", `${prefix}逐镜时长须为大于 0 且不超过 30 的秒数。`);
      continue;
    } else if (Number.isFinite(card.duration) && Math.abs(card.shots.reduce((sum, shot) => sum + shot.duration, 0) - card.duration) > 1e-8)
      error("DUR009", `${prefix}逐镜时长之和与片段时长不符。`);
    result.segments.push({ number: String(index + 1), duration: card.duration, shotCount: card.shots.length });
    const shotIds = new Set<string>();
    for (const shot of card.shots) {
      if (typeof shot.id !== "string" || !shot.id.trim() || shotIds.has(shot.id))
        error("SHOT_ID_DUPLICATE", `${prefix}镜头标识无效或重复。`);
      shotIds.add(shot.id);
    }
    if (card.shots.some(shot => typeof shot.dialogue !== "string" ||
      [shot.camera, shot.action].some(value => typeof value !== "string" || !value.trim()))) {
      error("SHOT_FORMAT", `${prefix}镜头字段格式无效。`);
      continue;
    }
    if (context?.storyboardMode === "cultivation" && !card.manuallyAdded && !card.preservePromptFormat) {
      const incomplete = card.shots.flatMap((shot, index) => isCompleteScriptVideoCultivationShot(shot) ? [] : [index + 1]);
      if (incomplete.length) result.warnings.push({
        code: "CULTIVATION_SHOT_FORMAT", cardId: card.id,
        message: `${prefix}镜头 ${incomplete.join("、")} 需要完整的配音指令、音效和情绪提示。`,
      });
    }
    const references = [card.assetIds, card.openingAssetIds, card.manualAssetIds, card.excludedAssetIds,
      ...card.shots.flatMap(shot => [shot.visualAssetIds, shot.speakerAssetIds])];
    if (!Array.isArray(card.assetIds) || references.some(ids => ids !== undefined &&
      (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id.trim())))) {
      error("ASSET_BINDINGS_INVALID", `${prefix}素材绑定格式无效。`);
      continue;
    }
    const materials = inspectPreviewCardAssets(card, assets, sharedContext);
    for (const issue of materials.warnings) {
      const warning = { ...issue, cardId: card.id };
      if (card.assetPlan && issue.code.startsWith("ASSET_PLAN_")) displayedPlanWarnings.add(warningKey(warning));
      result.warnings.push({ ...warning, message: prefix + warning.message });
    }
  }
  let canCheckStaleCoverage = context?.script !== undefined && result.issues.length > 0 &&
    result.issues.every(issue => issue.code === "PROMPT_STALE");
  if (!result.issues.length || canCheckStaleCoverage) {
    try {
      assertScriptVideoCards({ script: context?.script ?? "", assets, cards, production: context?.production });
    } catch (failure) {
      if (!(failure instanceof ScriptVideoAIError)) throw failure;
      if (canCheckStaleCoverage) canCheckStaleCoverage = false;
      else for (const issue of failure.issues) error(issue.code, issue.message);
    }
  }
  result.ok = !result.issues.some((issue) => issue.level === "ERROR");
  if (context?.script !== undefined) {
    const input = {
      script: context.script, episodeNumber: context.episodeNumber, assets, cards,
      production: context.production, scope: context.scope ?? "card",
    };
    if (result.ok) result.warnings.push(...getScriptVideoContentWarnings(input)
      .filter(issue => !displayedPlanWarnings.has(warningKey(issue))));
    else if (canCheckStaleCoverage) result.warnings.push(...getScriptVideoSourceCoverageIssues(input));
  }
  const displayedWarnings = new Set<string>();
  result.warnings = result.warnings.filter(issue => {
    const key = warningKey(issue);
    if (displayedWarnings.has(key)) return false;
    displayedWarnings.add(key);
    return true;
  });
  return result;
}
