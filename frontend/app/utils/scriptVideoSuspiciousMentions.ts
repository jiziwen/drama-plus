import { splitScriptVideoPromptStyle } from "../../../backend/src/services/script-video-style";
import type { PreviewAsset, PreviewCard, PreviewProduction } from "./scriptVideoPreview";

export type FindReplaceScope = "card" | "episode" | "project";

export type FindReplaceEpisodeInput = {
  id: string;
  number: number;
  title?: string;
  loaded?: boolean;
  cards: readonly PreviewCard[];
  production?: PreviewProduction;
  allowedAssetIds?: readonly string[];
};

export type SuspiciousMentionChip = {
  token: string;
  count: number;
  cardCount: number;
  episodeCount: number;
  suggestedAsset?: PreviewAsset;
  reason: "dangling-suffix" | "unknown";
};

const MENTION_TOKEN_RE =
  /@(?:音色\[[^\]\r\n]+\]|[^\s@，。、；：！？“”‘’「」()（）\[\]【】=,.!?;:<>]+)/gu;
const BUILTIN_NUMBERED_TOKEN_RE = /^@(?:图片|音频|视频)\d+$/u;
const VOICE_TAG_RE = /^@音色\[(.+)\]$/u;
const CONTINUATION_CHAR_RE = /[A-Za-z0-9_\-]/u;

export function normalizeFindReplaceLineBreaks(text: string): string {
  return text.replace(/\r\n?/gu, "\n");
}

export function getScopedFindReplaceEpisodes(
  episodes: readonly FindReplaceEpisodeInput[],
  scope: FindReplaceScope,
  activeEpisodeId: string,
): FindReplaceEpisodeInput[] {
  if (scope === "project") {
    return episodes.filter((ep) => ep.loaded !== false);
  }
  const current = episodes.find((ep) => ep.id === activeEpisodeId);
  return current && current.loaded !== false ? [current] : [];
}

function getCardBodyForScan(
  card: PreviewCard,
  stylePreset?: PreviewProduction["stylePreset"],
): string {
  if (card.finalPromptEdit) {
    return normalizeFindReplaceLineBreaks(card.finalPromptEdit.text);
  }
  return splitScriptVideoPromptStyle(
    normalizeFindReplaceLineBreaks(card.prompt || ""),
    stylePreset,
  ).body;
}

function buildKnownAssetNames(assets: readonly PreviewAsset[]) {
  const entries: Array<{ spelling: string; asset: PreviewAsset }> = [];
  const seen = new Set<string>();
  for (const asset of assets) {
    for (const raw of [asset.name, ...(asset.aliases ?? [])]) {
      const spelling = raw?.trim();
      if (!spelling) continue;
      const key = `${spelling}\0${asset.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({ spelling, asset });
    }
  }
  entries.sort((a, b) => b.spelling.length - a.spelling.length);
  return entries;
}

function extractPrimaryName(name: string): string {
  const clean = name.trim();
  const part = clean.split(/[_\-·・（(\[【]/u)[0]?.trim();
  return part || clean;
}

export function extractMentionTokenAtOffset(
  text: string,
  offset: number,
  knownRanges?: ReadonlyArray<{ start: number; end: number }>,
): { token: string; start: number; end: number } | null {
  if (!text || offset < 0 || offset > text.length) return null;

  let best: { start: number; end: number } | null = null;

  if (knownRanges?.length) {
    for (const range of knownRanges) {
      if (range.start < 0 || range.end <= range.start || range.end > text.length) continue;
      if (text[range.start] !== "@") continue;
      if (offset >= range.start && offset <= range.end) {
        if (!best || range.end - range.start > best.end - best.start) {
          best = { start: range.start, end: range.end };
        }
      }
    }
  }

  for (const match of text.matchAll(MENTION_TOKEN_RE)) {
    const start = match.index ?? -1;
    if (start < 0) continue;
    const end = start + match[0].length;
    if (offset >= start && offset <= end) {
      if (!best || end - start > best.end - best.start) {
        best = { start, end };
      }
    }
  }

  if (!best) return null;
  const token = text.slice(best.start, best.end);
  if (token.length <= 1 || !token.startsWith("@")) return null;
  return { token, start: best.start, end: best.end };
}

export function scanSuspiciousMentions(params: {
  episodes: readonly FindReplaceEpisodeInput[];
  scope: FindReplaceScope;
  activeEpisodeId: string;
  activeCardId: string;
  assets: readonly PreviewAsset[];
  stylePreset?: PreviewProduction["stylePreset"];
  limit?: number;
}): SuspiciousMentionChip[] {
  const {
    episodes,
    scope,
    activeEpisodeId,
    activeCardId,
    assets,
    stylePreset,
    limit = 8,
  } = params;
  if (!assets.length) return [];

  const known = buildKnownAssetNames(assets);
  const exactSet = new Set(known.map((entry) => entry.spelling));
  const scopedEpisodes = getScopedFindReplaceEpisodes(episodes, scope, activeEpisodeId);

  const buckets = new Map<
    string,
    {
      count: number;
      cards: Set<string>;
      episodes: Set<string>;
      reason: "dangling-suffix" | "unknown";
      suggestedAsset?: PreviewAsset;
    }
  >();

  for (const episode of scopedEpisodes) {
    for (const card of episode.cards || []) {
      if (scope === "card" && (episode.id !== activeEpisodeId || card.id !== activeCardId)) {
        continue;
      }
      const text = getCardBodyForScan(card, stylePreset);
      if (!text.includes("@")) continue;

      const capturedTags = new Set(
        (card.finalPromptEdit?.references ?? []).map((ref) => ref.tag),
      );

      for (const match of text.matchAll(MENTION_TOKEN_RE)) {
        const fullToken = match[0];
        const bodyName = fullToken.slice(1);
        if (capturedTags.has(fullToken)) continue;
        if (BUILTIN_NUMBERED_TOKEN_RE.test(fullToken)) continue;

        const voiceMatch = fullToken.match(VOICE_TAG_RE);
        if (voiceMatch) {
          const voiceTarget = voiceMatch[1]?.trim();
          if (voiceTarget && exactSet.has(voiceTarget)) continue;
        }

        if (exactSet.has(bodyName)) continue;

        const prefixHit = known.find((entry) => {
          if (entry.spelling.length >= bodyName.length) return false;
          if (!bodyName.startsWith(entry.spelling)) return false;
          const nextChar = bodyName[entry.spelling.length] || "";
          return (
            nextChar === "_" ||
            nextChar === "-" ||
            nextChar === "·" ||
            CONTINUATION_CHAR_RE.test(nextChar)
          );
        });

        let reason: "dangling-suffix" | "unknown" = "unknown";
        let suggestedAsset: PreviewAsset | undefined;

        if (prefixHit) {
          reason = "dangling-suffix";
          suggestedAsset = prefixHit.asset;
        } else {
          const primary = extractPrimaryName(bodyName);
          if (primary.length >= 2) {
            const samePrimary = assets.filter(
              (asset) =>
                asset.kind !== "audio" &&
                (asset.name === primary || extractPrimaryName(asset.name) === primary),
            );
            if (samePrimary.length === 1) {
              suggestedAsset = samePrimary[0];
            }
          }
        }

        const bucket = buckets.get(fullToken) ?? {
          count: 0,
          cards: new Set<string>(),
          episodes: new Set<string>(),
          reason,
          suggestedAsset,
        };
        bucket.count += 1;
        bucket.cards.add(`${episode.id}:${card.id}`);
        bucket.episodes.add(episode.id);
        if (reason === "dangling-suffix" && bucket.reason !== "dangling-suffix") {
          bucket.reason = "dangling-suffix";
          bucket.suggestedAsset = suggestedAsset;
        }
        buckets.set(fullToken, bucket);
      }
    }
  }

  return [...buckets.entries()]
    .map(([token, info]) => ({
      token,
      count: info.count,
      cardCount: info.cards.size,
      episodeCount: info.episodes.size,
      suggestedAsset: info.suggestedAsset,
      reason: info.reason,
    }))
    .sort((a, b) => {
      if (a.reason !== b.reason) {
        return a.reason === "dangling-suffix" ? -1 : 1;
      }
      if (b.count !== a.count) return b.count - a.count;
      return a.token.localeCompare(b.token, "zh-CN");
    })
    .slice(0, limit);
}
