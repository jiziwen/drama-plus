import { computed, ref, watch, type ComputedRef, type Ref } from "vue";
import { toast } from "vue-sonner";
import type { ScriptVideoPromptMode } from "../../../backend/src/services/script-video-delivery";
import type { PreviewAsset, PreviewCard, PreviewProduction } from "~/utils/scriptVideoPreview";
import {
  collectFindReplaceMatches,
  scanSuspiciousMentions,
  replaceCardPromptText,
  type FindReplaceCardSnapshot,
  type FindReplaceEpisodeInput,
  type FindReplaceMatch,
  type FindReplaceScope,
  type FindReplaceUndoSnapshot,
  type SuspiciousMentionChip,
} from "~/utils/scriptVideoFindReplace";

export type ScriptVideoFindReplaceScrollRequest = {
  token: number;
  episodeId: string;
  cardId: string;
  start: number;
  end: number;
};

export type UseScriptVideoFindReplaceOptions = {
  projectId: ComputedRef<string>;
  episodes: ComputedRef<FindReplaceEpisodeInput[]>;
  activeEpisodeId: ComputedRef<string>;
  activeCardId: ComputedRef<string>;
  assets: ComputedRef<PreviewAsset[]>;
  stylePreset: ComputedRef<PreviewProduction["stylePreset"] | undefined>;
  promptMode: ComputedRef<ScriptVideoPromptMode | undefined>;
  ensureAllEpisodesLoaded: () => Promise<void>;
  navigateToCard: (episodeId: string, cardId: string) => Promise<void> | void;
  applyCardUpdates: (
    updates: Array<{ episodeId: string; card: PreviewCard }>,
    options?: { saveNow?: boolean },
  ) => Promise<void> | void;
};

function cloneCard(card: PreviewCard): PreviewCard {
  return JSON.parse(JSON.stringify(card)) as PreviewCard;
}

export function useScriptVideoFindReplace(options: UseScriptVideoFindReplaceOptions) {
  const open = ref(false);
  const query = ref("");
  const replacement = ref("");
  const scope = ref<FindReplaceScope>("card");
  const activeMatchIndex = ref(0);
  const loadingAllEpisodes = ref(false);
  const replacing = ref(false);
  const lastUndo = ref<FindReplaceUndoSnapshot | null>(null);
  const activeCardDisplayText = ref<string | undefined>(undefined);
  const focusQueryToken = ref(0);
  const scrollRequest = ref<ScriptVideoFindReplaceScrollRequest | null>(null);
  let scrollSeq = 0;
  let preserveNextMatchIndex = false;

  const unloadedEpisodeCount = computed(
    () => options.episodes.value.filter((ep) => ep.loaded === false).length,
  );

  const matchResult = computed(() =>
    collectFindReplaceMatches({
      episodes: options.episodes.value,
      scope: scope.value,
      activeEpisodeId: options.activeEpisodeId.value,
      activeCardId: options.activeCardId.value,
      query: query.value,
      stylePreset: options.stylePreset.value,
      activeCardDisplayText: activeCardDisplayText.value,
    }),
  );

  const matches = computed(() => matchResult.value.matches);
  const cardSummaries = computed(() => matchResult.value.cardSummaries);

  const clampedActiveIndex = computed(() => {
    if (!matches.value.length) return -1;
    return Math.min(Math.max(0, activeMatchIndex.value), matches.value.length - 1);
  });

  const activeMatch = computed<FindReplaceMatch | undefined>(() =>
    clampedActiveIndex.value >= 0 ? matches.value[clampedActiveIndex.value] : undefined,
  );

  const suspiciousChips = computed<SuspiciousMentionChip[]>(() => {
    if (!open.value) return [];
    return scanSuspiciousMentions({
      episodes: options.episodes.value,
      scope: scope.value,
      activeEpisodeId: options.activeEpisodeId.value,
      activeCardId: options.activeCardId.value,
      assets: options.assets.value,
      stylePreset: options.stylePreset.value,
    });
  });

  // Lightweight badge indicator for the toolbar button (scans current episode only when bar is closed)
  const episodeSuspiciousCount = computed(() => {
    if (!options.activeEpisodeId.value || !options.assets.value.length) return 0;
    return scanSuspiciousMentions({
      episodes: options.episodes.value,
      scope: "episode",
      activeEpisodeId: options.activeEpisodeId.value,
      activeCardId: options.activeCardId.value,
      assets: options.assets.value,
      stylePreset: options.stylePreset.value,
      limit: 20,
    }).length;
  });

  const activeCardHighlights = computed(() => {
    if (!open.value || !query.value) return [];
    const epId = options.activeEpisodeId.value;
    const cardId = options.activeCardId.value;
    const activeId = activeMatch.value?.id;
    return matches.value
      .filter((item) => item.episodeId === epId && item.cardId === cardId)
      .map((item) => ({
        start: item.start,
        end: item.end,
        active: item.id === activeId,
      }));
  });

  watch(
    () => options.projectId.value,
    () => {
      open.value = false;
      query.value = "";
      replacement.value = "";
      lastUndo.value = null;
      activeMatchIndex.value = 0;
      activeCardDisplayText.value = undefined;
    },
  );

  watch(
    () => [query.value, scope.value] as const,
    () => {
      if (preserveNextMatchIndex) {
        preserveNextMatchIndex = false;
        return;
      }
      const epId = options.activeEpisodeId.value;
      const cardId = options.activeCardId.value;
      const firstInCurrentCard = matches.value.findIndex(
        (m) => m.episodeId === epId && m.cardId === cardId,
      );
      activeMatchIndex.value = firstInCurrentCard >= 0 ? firstInCurrentCard : 0;
    },
  );

  watch(
    () => matches.value.length,
    (count) => {
      if (count === 0) activeMatchIndex.value = 0;
      else if (activeMatchIndex.value >= count) activeMatchIndex.value = count - 1;
    },
  );

  async function setScope(nextScope: FindReplaceScope) {
    scope.value = nextScope;
    if (nextScope === "project" && unloadedEpisodeCount.value > 0 && !loadingAllEpisodes.value) {
      loadingAllEpisodes.value = true;
      try {
        await options.ensureAllEpisodesLoaded();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "加载全项目分集失败");
      } finally {
        loadingAllEpisodes.value = false;
      }
    }
  }

  function syncActiveCardDisplayText(text: string | undefined) {
    activeCardDisplayText.value = text;
  }

  function openBar(selectedText?: string) {
    if (!open.value) {
      scope.value = "card";
    }
    open.value = true;
    const trimmed = selectedText?.trim();
    if (trimmed && !trimmed.includes("\n") && trimmed.length <= 120) {
      query.value = trimmed;
    }
    focusQueryToken.value += 1;
  }

  function closeBar() {
    open.value = false;
  }

  function toggleBar(selectedText?: string) {
    if (open.value && !selectedText?.trim()) {
      closeBar();
      return;
    }
    openBar(selectedText);
  }

  function emitScrollToMatch(match: FindReplaceMatch) {
    scrollSeq += 1;
    scrollRequest.value = {
      token: scrollSeq,
      episodeId: match.episodeId,
      cardId: match.cardId,
      start: match.start,
      end: match.end,
    };
  }

  async function jumpToMatchIndex(index: number) {
    const list = matches.value;
    if (!list.length) return;
    const normalized = ((index % list.length) + list.length) % list.length;
    activeMatchIndex.value = normalized;
    const target = list[normalized]!;
    if (
      target.episodeId !== options.activeEpisodeId.value ||
      target.cardId !== options.activeCardId.value
    ) {
      await options.navigateToCard(target.episodeId, target.cardId);
    }
    emitScrollToMatch(target);
  }

  async function nextMatch() {
    if (!matches.value.length) return;
    await jumpToMatchIndex(clampedActiveIndex.value + 1);
  }

  async function prevMatch() {
    if (!matches.value.length) return;
    await jumpToMatchIndex(clampedActiveIndex.value - 1);
  }

  async function applySuspiciousChip(chip: SuspiciousMentionChip) {
    query.value = chip.token;
    replacement.value = chip.suggestedAsset ? `@${chip.suggestedAsset.name}` : "";
    const firstIdx = matches.value.findIndex(
      (m) =>
        m.episodeId === options.activeEpisodeId.value &&
        m.cardId === options.activeCardId.value,
    );
    await jumpToMatchIndex(firstIdx >= 0 ? firstIdx : 0);
  }

  function pickReplacementAsset(asset: PreviewAsset | null) {
    replacement.value = asset ? `@${asset.name}` : "";
  }

  function pickQueryFromTextClick(token: string, startOffset?: number) {
    if (!open.value || !token) return;
    if (query.value !== token) {
      preserveNextMatchIndex = true;
      query.value = token;
    }
    const epId = options.activeEpisodeId.value;
    const cardId = options.activeCardId.value;
    const exactIndex =
      startOffset !== undefined
        ? matches.value.findIndex(
            (m) => m.episodeId === epId && m.cardId === cardId && m.start === startOffset,
          )
        : -1;
    if (exactIndex >= 0) {
      activeMatchIndex.value = exactIndex;
      return;
    }
    const firstInCard = matches.value.findIndex(
      (m) => m.episodeId === epId && m.cardId === cardId,
    );
    activeMatchIndex.value = firstInCard >= 0 ? firstInCard : 0;
  }

  function buildContextForEpisode(episode: FindReplaceEpisodeInput) {
    return {
      stylePreset: options.stylePreset.value,
      cast: episode.production?.characters,
      production: episode.production,
      promptMode: options.promptMode.value,
      episodeAssetIds: episode.allowedAssetIds,
    };
  }

  async function replaceCurrent() {
    if (replacing.value) return;
    const target = activeMatch.value;
    if (!target || !query.value || query.value === replacement.value) return;

    const episode = options.episodes.value.find((ep) => ep.id === target.episodeId);
    const card = episode?.cards.find((c) => c.id === target.cardId);
    if (!episode || !card) return;

    replacing.value = true;
    try {
      const snapshot: FindReplaceCardSnapshot = {
        episodeId: episode.id,
        cardId: card.id,
        card: cloneCard(card),
      };
      const result = replaceCardPromptText({
        card,
        query: query.value,
        replacement: replacement.value,
        assets: options.assets.value,
        context: buildContextForEpisode(episode),
        mode: "single",
        occurrenceIndex: target.occurrenceIndex,
      });
      if (!result.replacedCount) {
        toast.info("当前命中未能替换，请检查提示词内容");
        return;
      }

      lastUndo.value = {
        label: `撤销替换「${query.value}」`,
        summary: `已恢复 1 处替换`,
        snapshots: [snapshot],
      };

      await options.applyCardUpdates([{ episodeId: episode.id, card: result.card }], {
        saveNow: false,
      });

      const assetSyncHint =
        result.addedAssetIds.length || result.removedAssetIds.length
          ? "，已同步本段参考素材"
          : "";
      toast.success(`已替换当前 1 处${assetSyncHint}`);

      if (matches.value.length > 0) {
        const nextIdx = Math.min(clampedActiveIndex.value, matches.value.length - 1);
        await jumpToMatchIndex(nextIdx);
      }
    } finally {
      replacing.value = false;
    }
  }

  async function replaceAll() {
    if (replacing.value) return;
    if (!query.value || query.value === replacement.value) return;
    if (!matches.value.length) return;

    replacing.value = true;
    try {
      const targetKeys = new Set(matches.value.map((m) => `${m.episodeId}\0${m.cardId}`));
      const snapshots: FindReplaceCardSnapshot[] = [];
      const updates: Array<{ episodeId: string; card: PreviewCard }> = [];
      let totalReplaced = 0;
      let syncedAssetCards = 0;

      for (const episode of options.episodes.value) {
        if (episode.loaded === false) continue;
        const context = buildContextForEpisode(episode);
        for (const card of episode.cards) {
          if (!targetKeys.has(`${episode.id}\0${card.id}`)) continue;
          const result = replaceCardPromptText({
            card,
            query: query.value,
            replacement: replacement.value,
            assets: options.assets.value,
            context,
            mode: "all",
          });
          if (!result.replacedCount) continue;
          snapshots.push({
            episodeId: episode.id,
            cardId: card.id,
            card: cloneCard(card),
          });
          updates.push({ episodeId: episode.id, card: result.card });
          totalReplaced += result.replacedCount;
          if (result.addedAssetIds.length || result.removedAssetIds.length) {
            syncedAssetCards += 1;
          }
        }
      }

      if (!updates.length) return;

      lastUndo.value = {
        label: `撤销 ${totalReplaced} 处替换`,
        summary: `已撤销 ${updates.length} 个片段的 ${totalReplaced} 处替换`,
        snapshots,
      };

      await options.applyCardUpdates(updates, { saveNow: true });

      const syncText = syncedAssetCards ? `，已同步 ${syncedAssetCards} 段参考素材` : "";
      toast.success(`已替换 ${totalReplaced} 处（涉及 ${updates.length} 个片段）${syncText}`);
    } finally {
      replacing.value = false;
    }
  }

  async function undoLastReplace() {
    if (replacing.value || !lastUndo.value) return;
    const undo = lastUndo.value;
    replacing.value = true;
    try {
      await options.applyCardUpdates(
        undo.snapshots.map((item) => ({
          episodeId: item.episodeId,
          card: cloneCard(item.card),
        })),
        { saveNow: true },
      );
      lastUndo.value = null;
      toast.success(undo.summary);
    } finally {
      replacing.value = false;
    }
  }

  return {
    open,
    query,
    replacement,
    scope,
    loadingAllEpisodes,
    unloadedEpisodeCount,
    replacing,
    matches,
    cardSummaries,
    activeMatchIndex: clampedActiveIndex,
    activeMatch,
    suspiciousChips,
    episodeSuspiciousCount,
    activeCardHighlights,
    lastUndo,
    focusQueryToken,
    scrollRequest,
    setScope,
    syncActiveCardDisplayText,
    openBar,
    closeBar,
    toggleBar,
    jumpToMatchIndex,
    nextMatch,
    prevMatch,
    applySuspiciousChip,
    pickReplacementAsset,
    pickQueryFromTextClick,
    replaceCurrent,
    replaceAll,
    undoLastReplace,
  };
}

export type ScriptVideoFindReplaceController = ReturnType<typeof useScriptVideoFindReplace>;
