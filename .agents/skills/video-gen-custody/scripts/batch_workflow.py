"""V3.1 Rolling Reservoir + Dynamic N×4-Slot Saturated Custody Workflow."""
from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import sys
import time
from pathlib import Path

WORKSPACE = WORKSPACES[0] if WORKSPACES else "/Users/jiwen/Documents/my/drama-plus"
SCRIPTS_DIR = Path(WORKSPACE) / ".agents/skills/video-gen-custody/scripts"


def _load_mod(name: str, file_path: Path):
    spec = importlib.util.spec_from_file_location(name, str(file_path))
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


wf_cli = _load_mod("wf_cli", SCRIPTS_DIR / "wf_cli.py")
wf_prompts = _load_mod("wf_prompts", SCRIPTS_DIR / "wf_prompts.py")
wf_state = _load_mod("wf_state", SCRIPTS_DIR / "wf_state.py")

PROJECT_ID = args.get("projectId", "project-50afac8e-2cd4-47e8-8191-1d8340e7a00d")
SCRATCH_ROOT = args.get(
    "scratchRoot",
    "/Users/jiwen/.gemini/antigravity/brain/60daeea5-2574-4a60-898e-1296615d6535/scratch",
)
EPISODE_NUMBERS: list[int] = list(args.get("episodeNumbers") or [])
MAX_EPISODES: int = int(args.get("maxEpisodes", 40))
ALLOWED_ACCOUNTS: list[str] = list(args.get("allowedAccounts") or [])
DISABLED_ACCOUNTS: list[str] = list(args.get("disabledAccounts") or [])
POLL_INTERVAL_SEC: int = int(args.get("pollIntervalSec", 10))
MAX_CARD_RETRIES: int = int(args.get("maxCardRetries", 1))
AUDIO_FALLBACK: bool = bool(args.get("audioFallback", False))

# Dynamic defaults (resolved after querying live enabled accounts at startup)
POLISH_CONCURRENCY: int = int(args["polishConcurrency"]) if args.get("polishConcurrency") else 4
AUDIT_CONCURRENCY: int = int(args["auditConcurrency"]) if args.get("auditConcurrency") else 2
QUEUE_TARGET_MIN: int = int(args["queueTargetMin"]) if args.get("queueTargetMin") else 16

cli = wf_cli.CliRunner(WORKSPACE)
state = wf_state.ReservoirState([])
polish_sem = asyncio.Semaphore(POLISH_CONCURRENCY)
audit_sem = asyncio.Semaphore(AUDIT_CONCURRENCY)
audit_tasks: set[asyncio.Task] = set()


async def run_agent_with_retry(make_coro, label: str, max_attempts: int = 4):
    for attempt in range(1, max_attempts + 1):
        try:
            return await make_coro()
        except Exception as exc:
            msg = str(exc)
            if attempt >= max_attempts:
                raise
            wait_s = 90 if ("429" in msg or "quota" in msg.lower() or "RESOURCE_EXHAUSTED" in msg) else 20 * attempt
            log(f"[WARN] {label} attempt {attempt} error: {msg[:180]} -> retry in {wait_s}s")
            await asyncio.sleep(wait_s)


async def audit_and_enqueue_card(ep: wf_state.EpisodeRun, card: wf_state.CardItem) -> None:
    card.status = "auditing"
    sheets_dir = str(Path(ep.work_dir) / "sheets")
    Path(sheets_dir).mkdir(parents=True, exist_ok=True)
    try:
        tail_sheet_path, tail_manifest_json = None, None
        if card.needs_tail_from and card.needs_tail_from in ep.ready_card_ids:
            m = await cli.sheet(PROJECT_ID, ep.episode_id, card.needs_tail_from, sheets_dir, mode="tail")
            tail_sheet_path = m.get("sheetPath")
            tail_manifest_json = json.dumps(m, ensure_ascii=False, indent=2)

        style_sheet_path, style_manifest_json = None, None
        if card.needs_style_from and card.needs_style_from in ep.ready_card_ids:
            m = await cli.sheet(PROJECT_ID, ep.episode_id, card.needs_style_from, sheets_dir, mode="style")
            style_sheet_path = m.get("sheetPath")
            style_manifest_json = json.dumps(m, ensure_ascii=False, indent=2)

        if not tail_sheet_path and not style_sheet_path:
            state.enqueue_card(card, priority=1)
            return

        prompt = wf_prompts.build_frame_audit_prompt(
            ep_num=ep.episode_num,
            target_card_id=card.card_id,
            target_card_index=card.card_index,
            target_prompt=ep.prompts_by_card.get(card.card_id, ""),
            tail_sheet_path=tail_sheet_path,
            tail_manifest_json=tail_manifest_json,
            style_sheet_path=style_sheet_path,
            style_manifest_json=style_manifest_json,
        )
        async with audit_sem:
            decision = await run_agent_with_retry(
                lambda: agent(
                    prompt,
                    schema=wf_prompts.FRAME_AUDIT_SCHEMA,
                    role=f"Ep{ep.episode_num} FrameAudit C{card.card_index}",
                    model="inherit",
                ),
                f"Ep{ep.episode_num} FrameAudit C{card.card_index}",
            )

        await cli.lock_frame(
            PROJECT_ID, ep.episode_id, card.card_id,
            tail_off=bool(decision.get("tailOff", True)),
            tail_card=decision.get("tailSourceCardId") or card.needs_tail_from,
            tail_sec=decision.get("tailSec"),
            style_off=bool(decision.get("styleOff", True)),
            style_shot=decision.get("styleShot") or card.style_shot or 1,
            style_card=decision.get("styleSourceCardId") or card.needs_style_from,
            style_sec=decision.get("styleSec"),
        )
        card.locked_note = decision.get("reason", "")[:120]
        log(
            f"[Ep{ep.episode_num} C{card.card_index}] 审帧锁帧完成: "
            f"tail={'OFF' if decision.get('tailOff') else str(decision.get('tailSec')) + 's'}, "
            f"style={'OFF' if decision.get('styleOff') else str(decision.get('styleSec')) + 's'}"
        )
        state.enqueue_card(card, priority=1)
    except Exception as exc:
        log(f"[WARN] Ep{ep.episode_num} C{card.card_index} 审帧异常({str(exc)[:160]}), 保持默认并入队")
        state.enqueue_card(card, priority=1)


def check_unblock_dependents(ep: wf_state.EpisodeRun) -> None:
    """Unlock waiting cards when upstream deps are ready (or degrade cleanly if an upstream dep permanently failed)."""
    for card in ep.cards.values():
        if card.status != "waiting_deps":
            continue
        still_waiting = False
        for dep in card.depends_on:
            if dep in ep.ready_card_ids:
                continue
            dep_card = ep.cards.get(dep)
            if dep_card and dep_card.status != "failed_perm":
                still_waiting = True
                break
        if still_waiting:
            continue
        # Drop any failed_perm dep from tail/style lookup so audit won't fail
        if card.needs_tail_from and card.needs_tail_from not in ep.ready_card_ids:
            card.needs_tail_from = None
        if card.needs_style_from and card.needs_style_from not in ep.ready_card_ids:
            card.needs_style_from = None
        if card.needs_tail_from or card.needs_style_from:
            t = asyncio.create_task(audit_and_enqueue_card(ep, card))
            audit_tasks.add(t)
            t.add_done_callback(audit_tasks.discard)
        else:
            state.enqueue_card(card, priority=1 if card.wave > 1 else 2)


async def polish_episode(ep_num: int) -> None:
    ep = wf_state.EpisodeRun(episode_num=ep_num, work_dir=str(Path(SCRATCH_ROOT) / f"ep{ep_num}"), state="polishing")
    state.episodes_by_num[ep_num] = ep
    Path(ep.work_dir).mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    try:
        patch_path = Path(ep.work_dir) / "director-patch.json"
        raw_path = Path(ep.work_dir) / "raw-episode.json"
        critic_file = str(Path(ep.work_dir) / "critic-review.json")
        wave_file = Path(ep.work_dir) / "wave-plan.json"
        reused_patch = False
        dir_res: dict = {}

        if patch_path.exists() and raw_path.exists():
            try:
                cfile = critic_file if os.path.exists(critic_file) else None
                g_check = await cli.gate(ep.work_dir, critic_file=cfile)
                if g_check.get("passed"):
                    raw_obj = json.loads(raw_path.read_text(encoding="utf-8"))
                    ep.episode_id = raw_obj["episode"]["id"]
                    reused_patch = True
                    if wave_file.exists():
                        dir_res = {"wavePlan": json.loads(wave_file.read_text(encoding="utf-8"))}
                    log(f"[Ep{ep_num}] 命中本地已过检精修补丁，0-Token 秒级复用")
            except Exception:
                reused_patch = False

        if not reused_patch:
            pull_res = await cli.pull(PROJECT_ID, ep_num, ep.work_dir)
            ep.episode_id = pull_res["episodeId"]
            ep.dialogue_total = int(pull_res.get("dialogueCount", 0))

        st = await cli.status(PROJECT_ID, ep.episode_id)
        ep.total_cards = st["total"]
        pending_cards = [c for c in st["cards"] if not c["ready"] and not c["active"] and not c["queued"]]
        ready_cards = [c for c in st["cards"] if c["ready"]]
        active_cards = [c for c in st["cards"] if c["active"] or c["queued"]]
        ep.ready_card_ids = {c["cardId"] for c in ready_cards}

        if not pending_cards and not active_cards:
            ep.state = "completed"
            log(f"[Ep{ep_num}] 线上已 100% 完成 ({len(ready_cards)}/{ep.total_cards})，自动跳过")
            return

        pending_ids = [c["cardId"] for c in pending_cards]
        ready_ids = [c["cardId"] for c in ready_cards]
        idx_map = {c["cardId"]: c["index"] for c in st["cards"]}
        valid_dep_ids = set(pending_ids) | ep.ready_card_ids

        if pending_ids:
            if not reused_patch:
                director_prompt = wf_prompts.build_director_prompt(ep_num, ep.work_dir, pending_ids, ready_ids)
                director = agent(
                    f"你是《族谱》第 {ep_num} 集全权导演精修专家，严格遵守 SKILL.md V3.0。",
                    role=f"Ep{ep_num} Director",
                    model="inherit",
                )
                try:
                    dir_res = await run_agent_with_retry(
                        lambda: director(director_prompt, wf_prompts.DIRECTOR_SCHEMA),
                        f"Ep{ep_num} Director P1",
                    )
                    gate_res = await cli.gate(ep.work_dir)
                    if not gate_res.get("passed"):
                        err_lines = [
                            f"[{i.get('gate')}] C{i.get('cardIndex')}: {i.get('message')}"
                            for i in gate_res.get("issues", [])
                            if i.get("severity") == "error"
                        ]
                        fix_p = wf_prompts.build_director_fix_prompt(ep_num, ep.work_dir, err_lines or ["硬门禁未通过，请检查 gate-report.json"])
                        dir_res = await run_agent_with_retry(
                            lambda: director(fix_p, wf_prompts.DIRECTOR_SCHEMA),
                            f"Ep{ep_num} Director GateFix",
                        )

                    for c_round in range(1, 4):
                        critic_prompt = wf_prompts.build_critic_prompt(ep_num, ep.work_dir, pending_ids)
                        crit_res = await run_agent_with_retry(
                            lambda: agent(
                                critic_prompt,
                                schema=wf_prompts.CRITIC_SCHEMA,
                                role=f"Ep{ep_num} BlindCritic R{c_round}",
                                model="inherit",
                            ),
                            f"Ep{ep_num} BlindCritic R{c_round}",
                        )
                        if crit_res.get("passed") or not crit_res.get("blockers") or c_round >= 3:
                            break
                        log(f"[Ep{ep_num}] 盲听挑刺 R{c_round} 拦下 {len(crit_res['blockers'])} 处，退回精修")
                        fix_p = wf_prompts.build_director_fix_prompt(ep_num, ep.work_dir, crit_res["blockers"])
                        dir_res = await run_agent_with_retry(
                            lambda: director(fix_p, wf_prompts.DIRECTOR_SCHEMA),
                            f"Ep{ep_num} Director CriticFix R{c_round}",
                        )
                        await cli.gate(ep.work_dir)
                finally:
                    del director

                if dir_res.get("wavePlan"):
                    wave_file.write_text(json.dumps(dir_res["wavePlan"], ensure_ascii=False, indent=2), encoding="utf-8")

            ep.dialogue_rewrites = int(dir_res.get("dialogueRewrites", 0))
            cfile = critic_file if os.path.exists(critic_file) else None
            final_gate = await cli.gate(ep.work_dir, critic_file=cfile)
            if not final_gate.get("passed"):
                raise RuntimeError(f"终检硬门禁未通过: {final_gate.get('errorCount')} errors")
            apply_res = await cli.apply(ep.work_dir, critic_file=cfile, force_revision=reused_patch)
            log(f"[Ep{ep_num}] 精修+盲听+6重门禁全绿，写回 {apply_res.get('appliedChanges', 0)} 段 (耗时 {wf_cli.fmt_duration(time.time() - t0)})")

            patch_data = json.loads(patch_path.read_text(encoding="utf-8"))
            for item in patch_data.get("cards", []):
                ep.prompts_by_card[item["cardId"]] = item["prompt"]

            wave_map = {w["cardId"]: w for w in dir_res.get("wavePlan", []) if isinstance(w, dict) and w.get("cardId")}
            active_id_set = {ac["cardId"] for ac in active_cards}
            all_valid_deps = valid_dep_ids | active_id_set
            for cid in pending_ids:
                w = wave_map.get(cid, {})
                deps = wf_state.sanitize_dag_deps(cid, w.get("dependsOnCardIds"), idx_map, all_valid_deps)
                tail_src = w.get("needsTailAuditFrom")
                style_src = w.get("needsStyleAuditFrom")
                if tail_src and tail_src not in all_valid_deps:
                    tail_src = None
                if style_src and style_src not in all_valid_deps:
                    style_src = None
                # If resumed without wave-plan.json and previous card is currently active/ready, wait on previous card for safe visual audit
                if reused_patch and not wave_map and idx_map.get(cid, 1) > 1:
                    prev_cid = next((c["cardId"] for c in st["cards"] if c["index"] == idx_map[cid] - 1), None)
                    if prev_cid and prev_cid in all_valid_deps:
                        deps = [prev_cid]
                        tail_src = prev_cid
                        style_src = prev_cid
                ep.cards[cid] = wf_state.CardItem(
                    episode_num=ep_num, episode_id=ep.episode_id, card_id=cid, card_index=idx_map.get(cid, 0),
                    wave=int(w.get("wave") or (2 if deps else 1)), depends_on=deps,
                    needs_tail_from=tail_src, needs_style_from=style_src, style_shot=w.get("styleShot"),
                )

        for ac in active_cards:
            ep.cards[ac["cardId"]] = wf_state.CardItem(
                episode_num=ep_num, episode_id=ep.episode_id, card_id=ac["cardId"], card_index=ac["index"], status="running",
            )

        ep.polish_sec = time.time() - t0
        ep.render_started_at = time.time()
        ep.state = "dispatching"
        check_unblock_dependents(ep)
    except Exception as exc:
        ep.state = "failed"
        ep.error = str(exc)
        log(f"[ERROR] Ep{ep_num} 精修阶段失败: {str(exc)[:260]}")


async def polish_producer_loop(target_episodes: list[int]) -> None:
    queue_iter = list(target_episodes)
    active_polish: set[asyncio.Task] = set()

    async def _run_one(ep_num: int):
        async with polish_sem:
            await polish_episode(ep_num)

    while queue_iter or active_polish:
        active_polish = {t for t in active_polish if not t.done()}
        while queue_iter and len(active_polish) < POLISH_CONCURRENCY:
            ready_q = state.count_ready_queue()
            # Keep polishing aggressively until at least QUEUE_TARGET_MIN (20) ready-to-fire cards are queued!
            if ready_q >= QUEUE_TARGET_MIN and len(active_polish) >= 2:
                break
            if ready_q >= QUEUE_TARGET_MIN + 12:
                break
            next_ep = queue_iter.pop(0)
            log(f"[蓄水池] 触发第 {next_ep} 集精修 (本地待发排队={ready_q}/{QUEUE_TARGET_MIN} 段, 精修中={len(active_polish) + 1}/{POLISH_CONCURRENCY})")
            active_polish.add(asyncio.create_task(_run_one(next_ep)))
        if not queue_iter and not active_polish:
            break
        await asyncio.sleep(2)


async def dispatch_and_poll_loop(producer_done: asyncio.Event) -> None:
    last_summary_log = 0.0
    while True:
        dispatching_eps = [ep for ep in state.episodes_by_num.values() if ep.state == "dispatching"]
        if dispatching_eps:
            statuses = await asyncio.gather(
                *[cli.status(PROJECT_ID, ep.episode_id) for ep in dispatching_eps],
                return_exceptions=True,
            )
            for ep, st in zip(dispatching_eps, statuses):
                if isinstance(st, Exception):
                    log(f"[WARN] Ep{ep.episode_num} status 轮询异常: {str(st)[:140]}")
                    continue
                live_by_id = {c["cardId"]: c for c in st.get("cards", [])}
                for card in ep.cards.values():
                    lc = live_by_id.get(card.card_id)
                    if not lc:
                        continue
                    if lc["ready"]:
                        if card.status != "ready":
                            state.free_slot(card)
                            card.status = "ready"
                            ep.ready_card_ids.add(card.card_id)
                            log(f"[成片] Ep{ep.episode_num} C{card.card_index} READY ({len(ep.ready_card_ids)}/{ep.total_cards})")
                    elif card.status == "running" and not lc["active"] and not lc["queued"]:
                        state.free_slot(card)
                        err_msg = lc.get("lastError") or "上游渲染失败"
                        card.last_error = err_msg
                        card.retries += 1
                        if card.retries <= MAX_CARD_RETRIES and wf_cli.is_transient_error(err_msg):
                            log(f"[自动重提] Ep{ep.episode_num} C{card.card_index} 瞬时错({err_msg[:80]}), 第 {card.retries}/{MAX_CARD_RETRIES} 次换号重排")
                            state.enqueue_card(card, priority=0)
                        else:
                            card.status = "failed_perm"
                            log(f"[FAIL] Ep{ep.episode_num} C{card.card_index} 永久失败(重试 {card.retries} 次): {err_msg[:140]}")

                check_unblock_dependents(ep)
                if all(c.status in ("ready", "failed_perm") for c in ep.cards.values()):
                    failed_cnt = sum(1 for c in ep.cards.values() if c.status == "failed_perm")
                    ep.state = "completed" if failed_cnt == 0 else "failed"
                    render_sec = time.time() - ep.render_started_at if ep.render_started_at else 0.0
                    total_sec = time.time() - ep.started_at
                    note = "全段通关" if failed_cnt == 0 else f"{failed_cnt} 段需人工复核"
                    wf_cli.append_episode_record(SCRATCH_ROOT, {
                        "episodeNumber": ep.episode_num, "episodeId": ep.episode_id, "status": ep.state,
                        "readyCount": len(ep.ready_card_ids), "totalCards": ep.total_cards,
                        "dialogueRewrites": ep.dialogue_rewrites, "dialogueTotal": ep.dialogue_total,
                        "polishSec": round(ep.polish_sec, 1), "renderSec": round(render_sec, 1),
                        "totalSec": round(total_sec, 1), "finishedAt": wf_cli.now_cn_str(), "note": note,
                    })
                    log(
                        f"[通关] 第 {ep.episode_num} 集 {len(ep.ready_card_ids)}/{ep.total_cards} ({note}) | "
                        f"精修 {wf_cli.fmt_duration(ep.polish_sec)} | 生片+审帧 {wf_cli.fmt_duration(render_sec)} | 总计 {wf_cli.fmt_duration(total_sec)}"
                    )

        while state.dispatch_queue:
            peek = state.dispatch_queue[0]
            ep = state.episodes_by_num[peek[1]]
            card = ep.cards[peek[3]]
            free_cfg = state.pick_free_account(avoid_config_id=card.last_failed_config_id)
            if free_cfg is None:
                break
            state.pop_next()
            try:
                res = await cli.submit_one(
                    PROJECT_ID, ep.episode_id, card.card_id,
                    config_id=free_cfg, audio_fallback=AUDIO_FALLBACK,
                    allowed=ALLOWED_ACCOUNTS or None, disabled=DISABLED_ACCOUNTS or None,
                )
                item = (res.get("results") or [{}])[0]
                st_label = item.get("status")
                if st_label == "submitted":
                    used_cfg = int(item.get("configId") or free_cfg)
                    tot_active = state.occupy_slot(card, used_cfg)
                    log(f"[发片 {tot_active}/{state.total_max_slots}] Ep{ep.episode_num} C{card.card_index} -> {item.get('account')} (#{used_cfg})")
                elif st_label == "skipped":
                    if "已完成" in str(item.get("reason") or ""):
                        card.status = "ready"
                        ep.ready_card_ids.add(card.card_id)
                    else:
                        card.status = "running"
                else:
                    err = str(item.get("error") or "submit failed")
                    if "并发已满" in err or "VOICE_CHANNEL_BUSY" in err:
                        state.mark_account_busy(free_cfg, 15.0)
                        state.enqueue_card(card, priority=0)
                        continue
                    card.retries += 1
                    if card.retries <= MAX_CARD_RETRIES and wf_cli.is_transient_error(err):
                        card.last_failed_config_id = free_cfg
                        state.enqueue_card(card, priority=0)
                    else:
                        card.status = "failed_perm"
                        card.last_error = err
                        log(f"[FAIL] Ep{ep.episode_num} C{card.card_index} 提交拦截: {err[:160]}")
            except Exception as exc:
                err = str(exc)
                if "并发已满" in err or "VOICE_CHANNEL_BUSY" in err:
                    state.mark_account_busy(free_cfg, 15.0)
                    state.enqueue_card(card, priority=0)
                    continue
                card.retries += 1
                if card.retries <= MAX_CARD_RETRIES:
                    state.enqueue_card(card, priority=0)
                else:
                    card.status = "failed_perm"
                    card.last_error = err
                    log(f"[FAIL] Ep{ep.episode_num} C{card.card_index} 提交异常: {err[:160]}")

        now_t = time.time()
        if now_t - last_summary_log >= 120:
            last_summary_log = now_t
            done_cnt = sum(1 for e in state.episodes_by_num.values() if e.state == "completed")
            log(f"[心跳] 槽位 [{state.slot_summary()}] | 本地排队={len(state.dispatch_queue)} | 审帧中={len(audit_tasks)} | 本批已通关={done_cnt}")

        still_active = any(ep.state in ("polishing", "dispatching") for ep in state.episodes_by_num.values())
        if producer_done.is_set() and not still_active and not state.dispatch_queue and not audit_tasks:
            break
        await asyncio.sleep(POLL_INTERVAL_SEC)


# ---- Main Workflow Entrypoint ----
phase("Scan & Plan")
acc_res = await cli.accounts(allowed=ALLOWED_ACCOUNTS or None, disabled=DISABLED_ACCOUNTS or None)
live_pool = acc_res.get("pool") or []
if not live_pool:
    raise RuntimeError("未探测到任何可用的已启用即梦视频账号，请先在 AI 服务配置中启用账号")
state.set_accounts(live_pool)
total_slots = state.total_max_slots
POLISH_CONCURRENCY, AUDIT_CONCURRENCY, QUEUE_TARGET_MIN = state.recommended_concurrency(args)
polish_sem = asyncio.Semaphore(POLISH_CONCURRENCY)
audit_sem = asyncio.Semaphore(AUDIT_CONCURRENCY)

scan_res = await cli.scan(PROJECT_ID)
unfinished = [r["episodeNumber"] for r in scan_res.get("episodes", []) if r.get("status") in ("active", "pending", "recent_edit_risk")]
target_list = [n for n in EPISODE_NUMBERS if n in set(unfinished)] if EPISODE_NUMBERS else unfinished[:MAX_EPISODES]

acc_names = ", ".join(f"{a['name']}(#{a['configId']}:{a['maxSlots']}槽)" for a in live_pool)
log(
    f"动态探测可用即梦账号 {len(live_pool)} 个、总槽位 {total_slots}: [{acc_names}] | "
    f"已完成 {scan_res['counts']['completed']} / 进行中 {scan_res['counts']['active']} / 待处理 {scan_res['counts']['pending']} | "
    f"本批 {len(target_list)} 集 (精修={POLISH_CONCURRENCY}, 审帧={AUDIT_CONCURRENCY}, 排队水位≥{QUEUE_TARGET_MIN}): {target_list}"
)

if not target_list:
    print(json.dumps({"ok": True, "completed": [], "message": "无待处理分集"}, ensure_ascii=False))
else:
    phase(f"Rolling {total_slots}-Slot Batch ({target_list[0]}..{target_list[-1]})")
    producer_done = asyncio.Event()

    async def _run_producer():
        try:
            await polish_producer_loop(target_list)
        finally:
            producer_done.set()

    await asyncio.gather(_run_producer(), dispatch_and_poll_loop(producer_done))

    summary = state.build_summary(len(target_list), scan_res["counts"]["pending"])
    log("本批执行汇总:", json.dumps(summary, ensure_ascii=False))
    print(json.dumps(summary, ensure_ascii=False))
