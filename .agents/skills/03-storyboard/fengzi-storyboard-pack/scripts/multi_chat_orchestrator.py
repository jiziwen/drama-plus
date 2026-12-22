#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Generic Multi-Chat Rolling Concurrency Storyboard Orchestrator (5 eps/chat).
Spawns clean independent sidebar conversations via ConversationService/CreateConversation
with explicit model locking (default: gemini-4-neon-high) and transcript model auditing.

Usage:
  python multi_chat_orchestrator.py --drama-name "剧名" --out-dir "D:/out" --status
  python multi_chat_orchestrator.py --drama-name "剧名" --out-dir "D:/out" --tick --max-concurrent 5
  python multi_chat_orchestrator.py --drama-name "剧名" --out-dir "D:/out" --launch v1-01 --force
  python multi_chat_orchestrator.py --drama-name "剧名" --out-dir "D:/out" --verify-all-models
"""

import argparse
import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request

SKILL_ROOT = pathlib.Path(__file__).resolve().parent.parent
SPEC_PATH = SKILL_ROOT / "references" / "storyboard-director-spec.md"
EXEMPLAR_PATH = SKILL_ROOT / "references" / "gold-segment-exemplar.md"
QC_SCRIPT = SKILL_ROOT / "scripts" / "qc_and_pack.py"

DEFAULT_MODEL = "gemini-4-neon-high"


def api_call(method: str, payload: dict) -> dict:
    ls = os.environ.get("ANTIGRAVITY_LS_ADDRESS")
    tok = os.environ.get("ANTIGRAVITY_CSRF_TOKEN")
    if not ls or not tok:
        sys.exit("[FATAL] Missing ANTIGRAVITY_LS_ADDRESS or ANTIGRAVITY_CSRF_TOKEN in env.")
    url = f"http://{ls}/product.v1.ConversationService/{method}"
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": tok,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code} calling {method}: {body}")


def load_index(pipe_dir: pathlib.Path) -> dict:
    idx_path = pipe_dir / "series_index.json"
    if not idx_path.exists():
        sys.exit(f"[FATAL] Missing series_index.json at {idx_path}. Run split_and_index_series.py first.")
    return json.loads(idx_path.read_text(encoding="utf-8"))


def load_registry(reg_path: pathlib.Path, target_model: str) -> dict:
    if reg_path.exists():
        return json.loads(reg_path.read_text(encoding="utf-8"))
    return {"model": target_model, "batches": {}}


def save_registry(reg_path: pathlib.Path, reg: dict):
    reg_path.write_text(json.dumps(reg, ensure_ascii=False, indent=2), encoding="utf-8")


def check_ep_done(out_dir: pathlib.Path, ep_num: int) -> bool:
    return bool(list(out_dir.glob(f"ep{ep_num:03d}_*_分镜导入包.json"))) and bool(
        list(out_dir.glob(f"ep{ep_num:03d}_*_分镜.txt"))
    )


def get_run_state(cid: str) -> str:
    try:
        gc = api_call("GetConversation", {"conversationId": cid})
        return gc.get("state", {}).get("runState", "UNKNOWN")
    except Exception as ex:
        return f"ERR({ex})"


def build_batch_prompt(index_data: dict, batch: dict, out_dir: pathlib.Path, drama_name: str, only_missing: bool = False) -> str:
    ep_by_num = {e["episode"]: e for e in index_data["episodes"]}
    chunk = [ep_by_num[n] for n in batch["episodes"]]
    if only_missing:
        chunk = [ep for ep in chunk if not check_ep_done(out_dir, ep["episode"])]

    e_start, e_end = chunk[0]["episode"], chunk[-1]["episode"]
    vol_label = batch["vol_label"]
    bnum = batch["batch_num"]
    anchor_path = index_data["anchor_path"]

    if e_start == batch["episodes"][0]:
        prev_hook = batch["prev_hook"]
    else:
        prev_ep = ep_by_num.get(e_start - 1)
        prev_hook = prev_ep["ending_hook"] if prev_ep else batch["prev_hook"]

    ep_lines = []
    for ep in chunk:
        n = ep["episode"]
        ep_lines.append(
            f"  - 第{n:03d}集《{ep['title']}》 | 剧本：`{ep['file']}` | 场次：{ep['scene_count']}场 | 约{ep['total_spoken_chars']}字 | 集尾衔接：{ep['ending_hook']}"
        )
    ep_list_str = "\n".join(ep_lines)
    work_dir = out_dir / "_work"
    src_dir = out_dir / "_episodes_src"

    prompt = f"""你是《{drama_name}》{vol_label}分镜流水线【{vol_label}批次 {bnum:02d}（第 {e_start:03d}–{e_end:03d} 集）】专属分镜导演。
你的任务是高质量、零误差完成本批次全部 {len(chunk)} 集剧本的电影级 3D CG 分镜脚本编写，并通过自动化 8 重硬质检脚本打包导出小李短剧（drama-plus）兼容的双产物（`_分镜.txt` + `_分镜导入包.json`）。

### 第一步：必读母本规范与标杆示范（严禁跳过）
先使用 `read_file` 完整阅读以下三份文件，彻底吃透《疯子导演手艺》、009 防幻觉物理工程、小李短剧 `@资产名` 白名单、纯文本零 Markdown 格式以及满分单段示范：
1. 导演母本规范：`{SPEC_PATH}`
2. 8 重质检满分单段标杆示范：`{EXEMPLAR_PATH}`
3. 本剧高频场景轴线总锚点（仅读前 45 行即可）：`{anchor_path}`

### 本批次分配任务（共 {len(chunk)} 集）
- 承接上一集（第 {e_start - 1} 集）集尾钩子：{prev_hook}
{ep_list_str}

### 第二步：严格逐集流水线执行（绝对禁止一次盲写多集！）
必须按从第 {e_start} 集到第 {e_end} 集的顺序，**严格每完成并 100% 质检通过 1 集后，再开始下一集**：

对每一集 `N`（例如 `N = {e_start}`，`NNN = {e_start:03d}`）：
1. 用 `read_file` 完整读取本集剧本 `{src_dir}\\epNNN.txt`；
2. 动笔前先列出本集所有场头声明的正式 `@资产名` 白名单（仅限场景/人物/道具/生物；群众与普通陈设绝不加 `@`），并为本集每个场景锁死唯一 180° 机位侧向与角色左右站位（同场景沿用全剧固定轴线），用 `write_file` 写入纯文本轴线表 `{work_dir}\\epNNN_axis.txt`（零 Markdown 符号！）；
3. 按 `18.0–25.0s` 黄金段落（弹性不超 `30.0s`，常规每段 6–10 镜、绝不少于 5 镜，单镜语速绝对红线 `≤ 5.30 字/秒`，原稿所有 `△` 台词/OS 与 `【信息音频】` 文本 100% 一字不差顺次保留）编写整集干净纯文本分镜（零 Markdown！零 `化作/化为/变成`！零音色！零外貌服饰！零相对方向词！非战斗镜严禁漫画冲击帧，正式战斗碰撞才触发完整三级碰撞参数！），用 `write_file` 写入 `{work_dir}\\epNNN_draft.txt`；
4. 立即用 `run_command` 运行 8 重硬质检与打包脚本：
   ```powershell
   python "{QC_SCRIPT}" --drama-name "{drama_name}" --out-dir "{out_dir}" --ep N --draft "{work_dir}\\epNNN_draft.txt" --axis "{work_dir}\\epNNN_axis.txt"
   ```
5. **铁律门禁**：
   - 必须看到终端打印 `=== ALL 8 QC GATES PASSED (100% ZERO-DEFECT) ===` 且退出码为 `0`，才算第 N 集正式完稿并已自动落盘到 `{out_dir}`！
   - 若脚本报出任何 1 条错误，必须用 `edit_file` 精准修复 `_work\\epNNN_draft.txt`（或 `_axis.txt`）后重跑脚本，直到 0 报错通过！
   - 第 N 集通过后，记清第 N 集末段 `→承下` 状态，再启动第 N+1 集。

### 第三步：本批次验收汇报
当本批次全部 {len(chunk)} 集均拿到 `ALL 8 QC GATES PASSED` 并成功落盘 `_分镜.txt` 与 `_分镜导入包.json` 后，输出一份简洁的批次验收汇总表（集号、段数、镜数、总时长、无声镜占比、已产出文件路径），结束任务。现在立即开始阅读规范并处理第 {e_start} 集！"""
    return prompt


def launch_batch(index_data: dict, batch: dict, reg: dict, reg_path: pathlib.Path, out_dir: pathlib.Path, drama_name: str, target_model: str, force: bool = False):
    key = batch["key"]
    prev_rec = reg["batches"].get(key)
    if prev_rec and not force:
        print(f"[SKIP] Batch {key} already launched: cid={prev_rec['conversationId']}")
        return prev_rec

    eps_to_run = batch["episodes"]
    if force:
        eps_to_run = [n for n in eps_to_run if not check_ep_done(out_dir, n)]
        if not eps_to_run:
            print(f"[DONE] Batch {key} already has all episodes on disk.")
            return prev_rec

    e_start, e_end = eps_to_run[0], eps_to_run[-1]
    vol_label = batch["vol_label"]
    bnum = batch["batch_num"]
    suffix = "·续跑" if (force and prev_rec) else ""
    title = f"{drama_name}{vol_label}分镜·批{bnum:02d}（第{e_start:03d}-{e_end:03d}集）{suffix}"
    prompt_text = build_batch_prompt(index_data, batch, out_dir, drama_name, only_missing=force)

    payload = {
        "title": title,
        "model": target_model,
        "tags": ["storyboard", f"vol{batch['vol']}", key],
        "prompt": [{"text": prompt_text}],
    }
    proj_id = os.environ.get("ANTIGRAVITY_PROJECT_ID")
    if proj_id:
        payload["projectId"] = proj_id

    resp = api_call("CreateConversation", payload)
    conv = resp.get("conversation", resp)
    cid = conv.get("id", "")

    history = list(prev_rec.get("history", [])) if prev_rec else []
    if prev_rec and prev_rec.get("conversationId"):
        history.append({
            "conversationId": prev_rec["conversationId"],
            "episodes": prev_rec.get("episodes", []),
            "launchedAt": prev_rec.get("launchedAt", ""),
        })

    info = {
        "key": key,
        "vol": batch["vol"],
        "batch": bnum,
        "episodes": eps_to_run,
        "title": title,
        "model_requested": target_model,
        "conversationId": cid,
        "launchedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "launchedEpoch": int(time.time()),
        "retries": (prev_rec.get("retries", 0) + 1) if prev_rec else 0,
        "history": history,
    }
    reg["batches"][key] = info
    save_registry(reg_path, reg)
    print(f"[LAUNCHED] Batch {key} (Ep {e_start:03d}-{e_end:03d}) -> cid={cid} | title={title} | model={target_model}")
    return info


def show_status(index_data: dict, reg: dict, out_dir: pathlib.Path, drama_name: str, target_model: str):
    all_eps = [e["episode"] for e in index_data["episodes"]]
    total_done = sum(1 for n in all_eps if check_ep_done(out_dir, n))
    print(f"=== 《{drama_name}》全 {len(index_data['batches'])} 批分镜进度看板 (目标模型: {target_model}) ===")
    for b in index_data["batches"]:
        key = b["key"]
        eps = b["episodes"]
        done_eps = [e for e in eps if check_ep_done(out_dir, e)]
        rec = reg["batches"].get(key)
        if not rec:
            state, cid = "NOT_LAUNCHED", "-"
        else:
            cid = rec["conversationId"]
            state = "DONE_DISK" if len(done_eps) == len(eps) else get_run_state(cid)
        print(f"  {key:6s} [Ep {eps[0]:03d}-{eps[-1]:03d}] | Disk: {len(done_eps)}/{len(eps)} | State: {state:18s} | cid={cid}")
    print(f"--- 总计完成: {total_done} / {len(all_eps)} 集 ---")


def tick_waves(index_data: dict, reg: dict, reg_path: pathlib.Path, out_dir: pathlib.Path, drama_name: str, target_model: str, max_concurrent: int, delay: float, auto_recover_idle: bool = False):
    running, done_batches, incomplete_idle, not_launched = [], [], [], []
    batches = index_data["batches"]

    for b in batches:
        key = b["key"]
        eps = b["episodes"]
        done_eps = [e for e in eps if check_ep_done(out_dir, e)]
        if len(done_eps) == len(eps):
            done_batches.append(key)
            continue
        rec = reg["batches"].get(key)
        if not rec:
            not_launched.append(b)
            continue
        state = get_run_state(rec["conversationId"])
        if state == "RUN_STATE_RUNNING":
            running.append((key, len(done_eps), len(eps), rec["conversationId"]))
        else:
            missing = [e for e in eps if e not in done_eps]
            age = int(time.time()) - int(rec.get("launchedEpoch", 0))
            incomplete_idle.append((b, missing, state, rec["conversationId"], age, rec.get("retries", 0)))

    slots = max(0, max_concurrent - len(running))
    launched_now = []

    still_idle = []
    for item in incomplete_idle:
        b, missing, st, cid, age, retries = item
        if auto_recover_idle and slots > 0 and age > 90 and retries < 2:
            print(f"[RECOVER] Batch {b['key']} stopped ({st}) with missing {missing}, auto-relaunching (retry #{retries + 1})...")
            info = launch_batch(index_data, b, reg, reg_path, out_dir, drama_name, target_model, force=True)
            launched_now.append((b["key"] + "(retry)", info["conversationId"]))
            slots -= 1
            if delay > 0:
                time.sleep(delay)
        else:
            still_idle.append(item)

    for b in not_launched[:slots]:
        info = launch_batch(index_data, b, reg, reg_path, out_dir, drama_name, target_model, force=False)
        launched_now.append((b["key"], info["conversationId"]))
        if delay > 0:
            time.sleep(delay)

    all_eps = [e["episode"] for e in index_data["episodes"]]
    total_done = sum(1 for n in all_eps if check_ep_done(out_dir, n))
    print(f"=== WAVE TICK SUMMARY ({time.strftime('%Y-%m-%d %H:%M:%S')}) ===")
    for vs in index_data.get("volumes", []):
        vd = sum(1 for n in range(vs["start_ep"], vs["end_ep"] + 1) if check_ep_done(out_dir, n))
        print(f"  {vs['vol_label']} Completed : {vd} / {vs['count']} eps")
    print(f"  Total Completed    : {total_done} / {len(all_eps)} eps ({len(done_batches)} / {len(batches)} batches 100% done)")
    print(f"  Active Running     : {len(running)} + {len(launched_now)} newly launched = {len(running) + len(launched_now)} (cap={max_concurrent})")
    for k, d, t, cid in running:
        print(f"    [RUN] {k}: {d}/{t} eps on disk | cid={cid}")
    for k, cid in launched_now:
        print(f"    [NEW] {k}: launched | cid={cid}")
    if still_idle:
        print(f"  [WARN] Incomplete IDLE batches ({len(still_idle)}):")
        for b, missing, st, cid, age, retries in still_idle:
            print(f"    ! {b['key']} ({st}, age={age}s, retries={retries}): missing eps {missing} | cid={cid}")
    rem_unlaunched = max(0, len(not_launched) - sum(1 for x in launched_now if "(retry)" not in x[0]))
    print(f"  Remaining unlaunched: {rem_unlaunched} batches")


def verify_all_models(reg: dict, target_model: str):
    brain_root = pathlib.Path(
        os.environ.get("ANTIGRAVITY_APP_DATA_DIR", os.path.expanduser("~/.gemini/antigravity"))
    ) / "brain"
    model_counts, non_target, missing_logs = {}, [], []

    all_cids = []
    for key, rec in sorted(reg.get("batches", {}).items()):
        all_cids.append((key, rec["conversationId"]))
        for idx, h in enumerate(rec.get("history", []), 1):
            all_cids.append((f"{key}#h{idx}", h["conversationId"]))

    for label, cid in all_cids:
        tpath = brain_root / cid / ".system_generated" / "logs" / "transcript.jsonl"
        if not tpath.exists():
            missing_logs.append((label, cid))
            continue
        models = set()
        for ln in tpath.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            try:
                obj = json.loads(ln)
            except Exception:
                continue
            if obj.get("model"):
                models.add(obj["model"])
        for m in models:
            model_counts[m] = model_counts.get(m, 0) + 1
        if models != {target_model}:
            non_target.append((label, cid, sorted(models)))

    print(f"=== MODEL AUDIT ({len(all_cids)} conversations checked, expected={target_model}) ===")
    print(f"  Model counts : {model_counts}")
    print(f"  Missing logs : {missing_logs}")
    print(f"  Mismatched   : {non_target}")
    if non_target or missing_logs:
        sys.exit(1)


def main():
    ap = argparse.ArgumentParser(description="Generic Multi-Chat Rolling Storyboard Orchestrator")
    ap.add_argument("--drama-name", default="", help="Drama title (defaults to series_index.json)")
    ap.add_argument("--out-dir", required=True, help="Storyboard output root directory")
    ap.add_argument("--model", default=DEFAULT_MODEL, help=f"Target API model ID (default: {DEFAULT_MODEL})")
    ap.add_argument("--tick", action="store_true", help="Top up running waves up to --max-concurrent")
    ap.add_argument("--auto-recover-idle", action="store_true", help="Auto-relaunch genuinely stopped incomplete batches (max 2 retries)")
    ap.add_argument("--max-concurrent", type=int, default=5)
    ap.add_argument("--delay", type=float, default=1.5)
    ap.add_argument("--launch", nargs="+", help="Launch specific batch keys, e.g. v1-01 v1-02")
    ap.add_argument("--force", action="store_true", help="Force relaunch missing episodes in batch")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--verify-all-models", action="store_true")
    args = ap.parse_args()

    out_dir = pathlib.Path(args.out_dir)
    pipe_dir = out_dir / "_pipeline"
    (out_dir / "_work").mkdir(parents=True, exist_ok=True)
    reg_path = pipe_dir / "batch_registry.json"

    index_data = load_index(pipe_dir)
    drama_name = args.drama_name or index_data.get("drama_name", "短剧")
    reg = load_registry(reg_path, args.model)
    by_key = {b["key"]: b for b in index_data["batches"]}

    if args.verify_all_models:
        verify_all_models(reg, args.model)
        return

    if args.tick:
        tick_waves(index_data, reg, reg_path, out_dir, drama_name, args.model, args.max_concurrent, args.delay, auto_recover_idle=args.auto_recover_idle)
        return

    if args.launch:
        for i, k in enumerate(args.launch):
            if k not in by_key:
                sys.exit(f"[ERR] Unknown batch key: {k}. Available: {sorted(by_key.keys())[:10]}...")
            launch_batch(index_data, by_key[k], reg, reg_path, out_dir, drama_name, args.model, force=args.force)
            if i + 1 < len(args.launch) and args.delay > 0:
                time.sleep(args.delay)
        return

    show_status(index_data, reg, out_dir, drama_name, args.model)


if __name__ == "__main__":
    main()
