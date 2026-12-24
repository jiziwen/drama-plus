import type { PreviewAsset } from "./scriptVideoPreview";

/** Match the complete imported name first: names may contain spaces, slashes or punctuation. */
export function findPreviewAssetMentions(text: string, assets: PreviewAsset[]) {
  const known: Array<{ asset: PreviewAsset; matchText: string; isPrimary: boolean }> = [];
  for (const asset of assets) {
    if (asset.name) {
      known.push({ asset, matchText: asset.name, isPrimary: true });
    }
    for (const alias of asset.aliases ?? []) {
      const trimmed = alias?.trim();
      if (trimmed && trimmed !== asset.name) {
        known.push({ asset, matchText: trimmed, isPrimary: false });
      }
    }
  }
  known.sort((a, b) => b.matchText.length - a.matchText.length || Number(b.isPrimary) - Number(a.isPrimary));
  const mentions: { asset: PreviewAsset; start: number; end: number }[] = [];
  const unknown = new Set<string>();
  for (let cursor = 0; cursor < text.length; cursor++) {
    if (text[cursor] !== "@") continue;
    const candidate = known.find((item) =>
      text.startsWith(item.matchText, cursor + 1),
    );
    // Reject an unknown suffix before considering shorter prefixes.
    const after = candidate
      ? text[cursor + candidate.matchText.length + 1] || ""
      : "";
    const matched =
      candidate && !/[A-Za-z0-9_\-]/u.test(after) ? candidate : undefined;
    if (matched) {
      const end = cursor + matched.matchText.length + 1;
      mentions.push({ asset: matched.asset, start: cursor, end });
      cursor = end - 1;
    } else {
      const name = text
        .slice(cursor + 1)
        .match(/^[^\s@，。、；：！？“”‘’「」()（）\[\]【】=,.!?;:]+/u)?.[0];
      if (name) unknown.add(name);
    }
  }
  return {
    mentions,
    assetIds: [...new Set(mentions.map(({ asset }) => asset.id))],
    unknown: [...unknown],
  };
}

export { annotateScriptVideoAssets } from '../../../backend/src/services/script-video-mentions'
export { scriptVideoPromptStylePrefix } from '../../../backend/src/services/script-video-style'
