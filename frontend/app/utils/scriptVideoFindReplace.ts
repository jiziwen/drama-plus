import {
  resolveScriptVideoFinalPromptEdit,
  type ScriptVideoFinalPromptBinding,
} from "../../../backend/src/services/script-video-final-prompt-edit";
import { splitScriptVideoPromptStyle } from "../../../backend/src/services/script-video-style";
import {
  getPreviewCardBoundAssetIds,
  replacePreviewPrompt,
  type PreviewAsset,
  type PreviewCard,
  type PreviewProduction,
} from "./scriptVideoPreview";
import {
  inspectPreviewPromptEdit,
  type PreviewAssetContext,
} from "./scriptVideoPreviewValidation";
import {
  extractMentionTokenAtOffset,
  getScopedFindReplaceEpisodes,
  normalizeFindReplaceLineBreaks,
  scanSuspiciousMentions,
  type FindReplaceEpisodeInput,
  type FindReplaceScope,
  type SuspiciousMentionChip,
} from "./scriptVideoSuspiciousMentions";

export {
  extractMentionTokenAtOffset,
  scanSuspiciousMentions,
  type FindReplaceEpisodeInput,
  type FindReplaceScope,
  type SuspiciousMentionChip,
};

export type FindReplaceMatch = {
  id: string;
  episodeId: string;
  episodeNumber: number;
  cardId: string;
  cardIndex: number;
  cardTitle: string;
  occurrenceIndex: number;
  start: number;
  end: number;
};

export type FindReplaceCardSummary = {
  episodeId: string;
  episodeNumber: number;
  cardId: string;
  cardIndex: number;
  cardTitle: string;
  count: number;
  firstMatchGlobalIndex: number;
};

export type FindReplaceCardSnapshot = {
  episodeId: string;
  cardId: string;
  card: PreviewCard;
};

export type FindReplaceUndoSnapshot = {
  label: string;
  summary: string;
  snapshots: FindReplaceCardSnapshot[];
};

export type ReplaceCardResult = {
  card: PreviewCard;
  replacedCount: number;
  addedAssetIds: string[];
  removedAssetIds: string[];
};

function splitCardPromptBody(
  card: PreviewCard,
  stylePreset?: PreviewProduction["stylePreset"],
): { prefix: string; body: string; isFinalEdit: boolean } {
  if (card.finalPromptEdit) {
    return {
      prefix: "",
      body: normalizeFindReplaceLineBreaks(card.finalPromptEdit.text),
      isFinalEdit: true,
    };
  }
  const normalized = normalizeFindReplaceLineBreaks(card.prompt || "");
  const split = splitScriptVideoPromptStyle(normalized, stylePreset);
  return { prefix: split.prefix, body: split.body, isFinalEdit: false };
}

function joinPrefixAndBody(prefix: string, body: string): string {
  if (!prefix) return body;
  if (!body) return prefix;
  return !prefix.endsWith("\n") ? `${prefix}\n\n${body}` : `${prefix}${body}`;
}

export function getCardSearchableBody(
  card: PreviewCard,
  stylePreset?: PreviewProduction["stylePreset"],
): string {
  return splitCardPromptBody(card, stylePreset).body;
}

export function findMatchesInText(
  text: string,
  query: string,
): Array<{ start: number; end: number }> {
  if (!query || !text) return [];
  const matches: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor <= text.length - query.length) {
    const found = text.indexOf(query, cursor);
    if (found < 0) break;
    matches.push({ start: found, end: found + query.length });
    cursor = found + query.length;
  }
  return matches;
}

export function collectFindReplaceMatches(params: {
  episodes: readonly FindReplaceEpisodeInput[];
  scope: FindReplaceScope;
  activeEpisodeId: string;
  activeCardId: string;
  query: string;
  stylePreset?: PreviewProduction["stylePreset"];
  activeCardDisplayText?: string;
}): {
  matches: FindReplaceMatch[];
  cardSummaries: FindReplaceCardSummary[];
} {
  const {
    episodes,
    scope,
    activeEpisodeId,
    activeCardId,
    query,
    stylePreset,
    activeCardDisplayText,
  } = params;
  if (!query) return { matches: [], cardSummaries: [] };

  const scopedEpisodes = getScopedFindReplaceEpisodes(episodes, scope, activeEpisodeId);
  const matches: FindReplaceMatch[] = [];
  const cardSummaries: FindReplaceCardSummary[] = [];

  for (const episode of scopedEpisodes) {
    const cards = episode.cards || [];
    for (let cardIndex = 0; cardIndex < cards.length; cardIndex++) {
      const card = cards[cardIndex]!;
      if (scope === "card" && (episode.id !== activeEpisodeId || card.id !== activeCardId)) {
        continue;
      }
      const isActiveCard = episode.id === activeEpisodeId && card.id === activeCardId;
      const searchable =
        isActiveCard && activeCardDisplayText !== undefined
          ? normalizeFindReplaceLineBreaks(activeCardDisplayText)
          : getCardSearchableBody(card, stylePreset);
      const hits = findMatchesInText(searchable, query);
      if (!hits.length) continue;

      const firstMatchGlobalIndex = matches.length;
      const cardTitle = card.title || `片段 ${String(cardIndex + 1).padStart(2, "0")}`;
      hits.forEach((hit, occurrenceIndex) => {
        matches.push({
          id: `${episode.id}:${card.id}:${occurrenceIndex}`,
          episodeId: episode.id,
          episodeNumber: episode.number,
          cardId: card.id,
          cardIndex,
          cardTitle,
          occurrenceIndex,
          start: hit.start,
          end: hit.end,
        });
      });
      cardSummaries.push({
        episodeId: episode.id,
        episodeNumber: episode.number,
        cardId: card.id,
        cardIndex,
        cardTitle,
        count: hits.length,
        firstMatchGlobalIndex,
      });
    }
  }

  return { matches, cardSummaries };
}

function replaceTextOccurrences(
  text: string,
  query: string,
  replacement: string,
  mode: "all" | "single",
  occurrenceIndex = 0,
): { text: string; replacedCount: number } {
  const hits = findMatchesInText(text, query);
  if (!hits.length) return { text, replacedCount: 0 };

  if (mode === "single") {
    const target = hits[occurrenceIndex];
    if (!target) return { text, replacedCount: 0 };
    return {
      text: text.slice(0, target.start) + replacement + text.slice(target.end),
      replacedCount: 1,
    };
  }

  let out = "";
  let last = 0;
  for (const hit of hits) {
    out += text.slice(last, hit.start) + replacement;
    last = hit.end;
  }
  out += text.slice(last);
  return { text: out, replacedCount: hits.length };
}

function buildUpdatedFinalPromptReferences(
  previousRefs: readonly ScriptVideoFinalPromptBinding[],
  nextText: string,
  assets: readonly PreviewAsset[],
): { references: ScriptVideoFinalPromptBinding[]; activeAssetIds: string[] } {
  const kept: ScriptVideoFinalPromptBinding[] = [];
  const takenTags = new Set<string>();
  const takenNumberedKeys = new Set<string>();

  for (const ref of previousRefs) {
    if (!nextText.includes(ref.tag) || takenTags.has(ref.tag)) continue;
    if (!ref.named && takenNumberedKeys.has(ref.key)) continue;
    takenTags.add(ref.tag);
    if (!ref.named) takenNumberedKeys.add(ref.key);
    kept.push(ref);
  }

  const resolved = resolveScriptVideoFinalPromptEdit(
    { text: nextText, references: kept },
    assets,
  );
  const existingKeys = new Set(kept.map((ref) => ref.key));
  for (const part of resolved.parts) {
    if (!part.named || !part.binding) continue;
    if (takenTags.has(part.text) || existingKeys.has(part.binding.key)) continue;
    takenTags.add(part.text);
    existingKeys.add(part.binding.key);
    kept.push({
      tag: part.text,
      key: part.binding.key,
      name: part.binding.name,
      named: true,
    });
  }

  const activeAssetIds = [...resolved.keys].flatMap((key) =>
    key.startsWith("image:") || key.startsWith("audio:") ? [key.slice(6)] : [],
  );

  return { references: kept, activeAssetIds };
}

function extractExplicitMentionIds(
  card: PreviewCard,
  prompt: string,
  assets: PreviewAsset[],
  context: PreviewAssetContext,
) {
  const analysis = inspectPreviewPromptEdit(card, prompt, assets, context);
  const characters = new Set(
    assets
      .filter((asset) => asset.kind === "character" || asset.kind === "creature")
      .map((asset) => asset.id),
  );
  const explicitIds = new Set(
    analysis.mentions
      .filter(
        (hit) =>
          (!hit.literal && characters.has(hit.id)) ||
          (hit.explicit && hit.usage !== "context"),
      )
      .map((hit) => hit.id),
  );
  return { analysis, explicitIds };
}

export function replaceCardPromptText(params: {
  card: PreviewCard;
  query: string;
  replacement: string;
  assets: PreviewAsset[];
  context: PreviewAssetContext;
  mode: "all" | "single";
  occurrenceIndex?: number;
}): ReplaceCardResult {
  const { card, query, replacement, assets, context, mode, occurrenceIndex = 0 } = params;
  if (!query || query === replacement) {
    return { card, replacedCount: 0, addedAssetIds: [], removedAssetIds: [] };
  }

  const { prefix, body, isFinalEdit } = splitCardPromptBody(card, context.stylePreset);
  const replacedBody = replaceTextOccurrences(body, query, replacement, mode, occurrenceIndex);
  if (!replacedBody.replacedCount) {
    return { card, replacedCount: 0, addedAssetIds: [], removedAssetIds: [] };
  }

  const manualSet = new Set([
    ...(card.manualAssetIds ?? []),
    ...(card.manualReferenceAssetIds ?? []),
  ]);

  // Case 1: Card uses direct finalPromptEdit
  if (isFinalEdit && card.finalPromptEdit) {
    const previousResolved = resolveScriptVideoFinalPromptEdit(card.finalPromptEdit, assets);
    const previousFinalAssetIds = new Set(
      [...previousResolved.keys].flatMap((key) =>
        key.startsWith("image:") || key.startsWith("audio:") ? [key.slice(6)] : [],
      ),
    );
    const { references, activeAssetIds } = buildUpdatedFinalPromptReferences(
      card.finalPromptEdit.references,
      replacedBody.text,
      assets,
    );
    const nextFinalAssetIds = new Set(activeAssetIds);
    const existingBoundSet = new Set(getPreviewCardBoundAssetIds(card));
    const addedAssetIds = activeAssetIds.filter((id) => !existingBoundSet.has(id));
    const removedAssetIds = [...previousFinalAssetIds].filter(
      (id) => !nextFinalAssetIds.has(id) && !manualSet.has(id),
    );
    const removedSet = new Set(removedAssetIds);

    const nextCard: PreviewCard = {
      ...card,
      finalPromptEdit: {
        ...card.finalPromptEdit,
        text: replacedBody.text,
        references,
      },
      assetIds: [
        ...new Set([
          ...getPreviewCardBoundAssetIds(card).filter((id) => !removedSet.has(id)),
          ...activeAssetIds,
        ]),
      ],
    };

    const rawPromptSplit = splitScriptVideoPromptStyle(
      normalizeFindReplaceLineBreaks(card.prompt || ""),
      context.stylePreset,
    );
    const syncedRaw = replaceTextOccurrences(
      rawPromptSplit.body,
      query,
      replacement,
      mode,
      occurrenceIndex,
    );
    if (syncedRaw.replacedCount > 0) {
      nextCard.prompt = joinPrefixAndBody(rawPromptSplit.prefix, syncedRaw.text);
    }

    if (nextCard.excludedAssetIds?.length) {
      nextCard.excludedAssetIds = nextCard.excludedAssetIds.filter(
        (id) => !nextFinalAssetIds.has(id),
      );
      if (!nextCard.excludedAssetIds.length) delete nextCard.excludedAssetIds;
    }

    return {
      card: nextCard,
      replacedCount: replacedBody.replacedCount,
      addedAssetIds,
      removedAssetIds,
    };
  }

  // Case 2: Standard card.prompt
  const nextPrompt = joinPrefixAndBody(prefix, replacedBody.text);
  const before = extractExplicitMentionIds(
    card,
    normalizeFindReplaceLineBreaks(card.prompt || ""),
    assets,
    context,
  );
  const after = extractExplicitMentionIds(card, nextPrompt, assets, context);

  const existingCardIds = new Set(card.assetIds);
  const addedAssetIds = [...after.explicitIds].filter((id) => !existingCardIds.has(id));
  const removedAssetIds = [...before.explicitIds].filter(
    (id) => !after.explicitIds.has(id) && !manualSet.has(id),
  );
  const removedSet = new Set(removedAssetIds);

  const replacedCard = replacePreviewPrompt(card, nextPrompt, {
    before: before.analysis.mentions,
    after: after.analysis.mentions,
  });

  const keptIds = card.assetIds.filter((id) => !removedSet.has(id) || after.explicitIds.has(id));
  const nextCard: PreviewCard = {
    ...replacedCard,
    assetIds: [...new Set([...keptIds, ...after.explicitIds])],
  };

  if (nextCard.excludedAssetIds?.length) {
    nextCard.excludedAssetIds = nextCard.excludedAssetIds.filter(
      (id) => !after.explicitIds.has(id),
    );
    if (!nextCard.excludedAssetIds.length) delete nextCard.excludedAssetIds;
  }

  if (nextCard.openingAssetIds?.length && removedSet.size) {
    nextCard.openingAssetIds = nextCard.openingAssetIds.filter((id) => !removedSet.has(id));
    if (!nextCard.openingAssetIds.length) delete nextCard.openingAssetIds;
  }

  if (card.manuallyAdded) nextCard.promptNeedsSync = false;

  return {
    card: nextCard,
    replacedCount: replacedBody.replacedCount,
    addedAssetIds,
    removedAssetIds,
  };
}
