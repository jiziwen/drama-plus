"""Frame audit for the rolling custody workflow: candidate-only tail/style locking.

The auditor picks frames from a 2x3 contact sheet. Its answer is only trusted
after it is mapped back to a real candidate on that sheet; anything else (an
invented second, the 0.00s opening frame, an unknown source segment) degrades
to "no reference" instead of being written to the project.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Awaitable, Callable

MATCH_TOLERANCE_SEC = 0.05
MIN_STYLE_SEC = 0.5
MAX_STYLE_SOURCES = 3


def _raw_episode(work_dir: str) -> dict[str, Any]:
    path = Path(work_dir) / "raw-episode.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def style_source_ids(work_dir: str, target_card_id: str, base_source: str | None, ready_card_ids: set[str]) -> list[str]:
    """The director's style source first, then other finished segments sharing a scene asset with the target."""
    if not base_source:
        return []
    raw = _raw_episode(work_dir)
    scene_ids = {a.get("id") for a in raw.get("assets", []) if a.get("kind") == "scene"}
    cards = (raw.get("episode") or {}).get("cards") or []
    scenes_by_card = {c.get("id"): set(c.get("assetIds") or []) & scene_ids for c in cards}
    target_scenes = scenes_by_card.get(target_card_id, set())
    extras = [
        c.get("id") for c in cards
        if c.get("id") not in (base_source, target_card_id)
        and c.get("id") in ready_card_ids
        and target_scenes & scenes_by_card.get(c.get("id"), set())
    ]
    return [base_source, *extras][:MAX_STYLE_SOURCES]


def resolve_choice(decision: dict[str, Any], kind: str, manifest: dict[str, Any] | None) -> tuple[str, float] | None:
    """Map the auditor's answer to a sheet candidate; returns (sourceCardId, seconds) or None."""
    if not manifest or decision.get(f"{kind}Off", True):
        return None
    candidates = manifest.get("candidates") or []
    default_source = manifest.get("sourceCardId")
    index = decision.get(f"{kind}Index")
    match = None
    if isinstance(index, int) and not isinstance(index, bool):
        match = next((c for c in candidates if c.get("index") == index), None)
    else:
        seconds = decision.get(f"{kind}Sec")
        wanted_source = decision.get(f"{kind}SourceCardId")
        if isinstance(seconds, (int, float)) and not isinstance(seconds, bool):
            match = next((
                c for c in candidates
                if abs(float(c.get("seconds", -1)) - float(seconds)) <= MATCH_TOLERANCE_SEC
                and (not wanted_source or (c.get("sourceCardId") or default_source) == wanted_source)
            ), None)
    if not match:
        return None
    source = match.get("sourceCardId") or default_source
    seconds = float(match["seconds"])
    if not source or (kind == "style" and seconds < MIN_STYLE_SEC):
        return None
    return source, seconds


async def audit_and_lock(
    ep: Any,
    card: Any,
    *,
    cli: Any,
    project_id: str,
    prompts: Any,
    run_audit_agent: Callable[[str, str], Awaitable[dict[str, Any]]],
    log: Callable[[str], None],
) -> bool:
    """Build sheets, ask the auditor, lock only validated candidates. Returns False when no sheet was needed."""
    sheets_dir = str(Path(ep.work_dir) / "sheets")
    Path(sheets_dir).mkdir(parents=True, exist_ok=True)

    tail_manifest = None
    if card.needs_tail_from and card.needs_tail_from in ep.ready_card_ids:
        tail_manifest = await cli.sheet(project_id, ep.episode_id, card.needs_tail_from, sheets_dir, mode="tail")

    style_manifest = None
    sources = style_source_ids(ep.work_dir, card.card_id, card.needs_style_from, ep.ready_card_ids)
    if len(sources) > 1:
        style_manifest = await cli.sheet(project_id, ep.episode_id, None, sheets_dir, mode="style",
                                         card_ids=sources, for_card=card.card_id)
    elif sources:
        style_manifest = await cli.sheet(project_id, ep.episode_id, sources[0], sheets_dir, mode="style")

    if not tail_manifest and not style_manifest:
        return False

    prompt = prompts.build_frame_audit_prompt(
        ep_num=ep.episode_num,
        target_card_id=card.card_id,
        target_card_index=card.card_index,
        target_prompt=ep.prompts_by_card.get(card.card_id, ""),
        tail_sheet_path=tail_manifest and tail_manifest.get("sheetPath"),
        tail_manifest_json=tail_manifest and json.dumps(_for_prompt(tail_manifest), ensure_ascii=False, indent=2),
        style_sheet_path=style_manifest and style_manifest.get("sheetPath"),
        style_manifest_json=style_manifest and json.dumps(_for_prompt(style_manifest), ensure_ascii=False, indent=2),
    )
    decision = await run_audit_agent(prompt, f"Ep{ep.episode_num} FrameAudit C{card.card_index}")

    tail = resolve_choice(decision, "tail", tail_manifest)
    style = resolve_choice(decision, "style", style_manifest)
    tag = f"[Ep{ep.episode_num} C{card.card_index}]"
    for kind, chosen, manifest in (("tail", tail, tail_manifest), ("style", style, style_manifest)):
        if manifest and not decision.get(f"{kind}Off", True) and not chosen:
            log(f"[WARN] {tag} 审帧给出的 {kind} 选择不在接触表候选内（index={decision.get(f'{kind}Index')}, "
                f"sec={decision.get(f'{kind}Sec')}），按不垫处理")

    await cli.lock_frame(
        project_id, ep.episode_id, card.card_id,
        tail_off=tail is None,
        tail_card=tail and tail[0], tail_sec=tail and tail[1],
        tail_manifest=tail_manifest and tail_manifest.get("manifestPath"),
        style_off=style is None,
        style_shot=decision.get("styleShot") or card.style_shot or 1,
        style_card=style and style[0], style_sec=style and style[1],
        style_manifest=style_manifest and style_manifest.get("manifestPath"),
    )
    card.locked_note = str(decision.get("reason", ""))[:120]
    log(f"{tag} 审帧锁帧完成: tail={'OFF' if not tail else f'{tail[0]}@{tail[1]}s'}, "
        f"style={'OFF' if not style else f'{style[0]}@{style[1]}s'}")
    return True


def _for_prompt(manifest: dict[str, Any]) -> dict[str, Any]:
    """Only what the auditor needs: numbered candidates and their source segment."""
    return {
        "mode": manifest.get("mode"),
        "candidates": [
            {"index": c.get("index"), "seconds": c.get("seconds"), "source": c.get("sourceLabel") or "源段",
             "sourceCardId": c.get("sourceCardId") or manifest.get("sourceCardId")}
            for c in manifest.get("candidates") or []
        ],
    }
