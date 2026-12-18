"""In-memory state, DAG dependency validation, and 3-account 12-slot tracker."""
from __future__ import annotations

import time
from dataclasses import dataclass, field


@dataclass
class CardItem:
    episode_num: int
    episode_id: str
    card_id: str
    card_index: int
    wave: int = 1
    depends_on: list[str] = field(default_factory=list)
    needs_tail_from: str | None = None
    needs_style_from: str | None = None
    style_shot: int | None = None
    status: str = "waiting_deps"  # waiting_deps | auditing | queued | running | ready | failed_perm
    assigned_config_id: int | None = None
    last_failed_config_id: int | None = None
    retries: int = 0
    last_error: str = ""
    submitted_at: float = 0.0
    locked_note: str = ""


@dataclass
class EpisodeRun:
    episode_num: int
    episode_id: str = ""
    work_dir: str = ""
    total_cards: int = 0
    started_at: float = field(default_factory=time.time)
    polish_sec: float = 0.0
    render_started_at: float = 0.0
    dialogue_rewrites: int = 0
    dialogue_total: int = 0
    cards: dict[str, CardItem] = field(default_factory=dict)
    prompts_by_card: dict[str, str] = field(default_factory=dict)
    ready_card_ids: set[str] = field(default_factory=set)
    state: str = "queued"  # queued | polishing | dispatching | completed | failed
    error: str = ""


class ReservoirState:
    def __init__(self, accounts: list[dict] | None = None):
        self.accounts: list[dict] = list(accounts or [])
        self.episodes_by_num: dict[int, EpisodeRun] = {}
        self.account_inflight: dict[int, set[str]] = {a["configId"]: set() for a in self.accounts}
        self.account_cooldown: dict[int, float] = {}
        self.dispatch_queue: list[tuple[int, int, int, str]] = []
        self.in_dispatch_set: set[str] = set()

    def set_accounts(self, accounts: list[dict]) -> None:
        self.accounts = list(accounts)
        for a in self.accounts:
            self.account_inflight.setdefault(a["configId"], set())

    @property
    def total_max_slots(self) -> int:
        return sum(int(a.get("maxSlots", 4)) for a in self.accounts)

    def recommended_concurrency(self, user_args: dict) -> tuple[int, int, int]:
        """Scale polish, audit, and local standby queue dynamically from total_max_slots (N*4)."""
        slots = max(4, self.total_max_slots)
        polish = int(user_args["polishConcurrency"]) if user_args.get("polishConcurrency") else min(8, max(2, round(slots / 2)))
        audit = int(user_args["auditConcurrency"]) if user_args.get("auditConcurrency") else min(4, max(2, round(slots / 4)))
        queue_min = int(user_args["queueTargetMin"]) if user_args.get("queueTargetMin") else max(8, round(slots * 1.67))
        return polish, audit, queue_min

    def count_ready_queue(self) -> int:
        """Strictly count ready-to-fire cards sitting in the local standby queue."""
        return len(self.dispatch_queue)

    def count_reservoir_cards(self) -> int:
        waiting = len(self.dispatch_queue)
        for ep in self.episodes_by_num.values():
            if ep.state == "dispatching":
                for c in ep.cards.values():
                    if c.status in ("waiting_deps", "auditing"):
                        waiting += 1
        return waiting

    def enqueue_card(self, card: CardItem, priority: int) -> None:
        if card.card_id in self.in_dispatch_set or card.status in ("running", "ready", "failed_perm"):
            return
        card.status = "queued"
        self.in_dispatch_set.add(card.card_id)
        self.dispatch_queue.append((priority, card.episode_num, card.card_index, card.card_id))
        self.dispatch_queue.sort(key=lambda x: (x[0], x[1], x[2]))

    def pop_next(self) -> tuple[int, EpisodeRun, CardItem] | None:
        if not self.dispatch_queue:
            return None
        prio, ep_num, _idx, cid = self.dispatch_queue.pop(0)
        self.in_dispatch_set.discard(cid)
        ep = self.episodes_by_num[ep_num]
        return prio, ep, ep.cards[cid]

    def mark_account_busy(self, config_id: int, seconds: float = 15.0) -> None:
        self.account_cooldown[config_id] = time.time() + seconds

    def pick_free_account(self, avoid_config_id: int | None = None) -> int | None:
        now = time.time()
        cands = []
        for acc in self.accounts:
            cid = acc["configId"]
            if self.account_cooldown.get(cid, 0.0) > now:
                continue
            used = len(self.account_inflight[cid])
            if used < acc["maxSlots"]:
                penalty = 1 if (avoid_config_id is not None and cid == avoid_config_id) else 0
                cands.append((penalty, used, cid))
        if not cands:
            return None
        cands.sort()
        return cands[0][2]

    def occupy_slot(self, card: CardItem, config_id: int) -> int:
        card.status = "running"
        card.assigned_config_id = config_id
        card.last_failed_config_id = config_id
        card.submitted_at = time.time()
        self.account_inflight[config_id].add(card.card_id)
        return sum(len(s) for s in self.account_inflight.values())

    def free_slot(self, card: CardItem) -> None:
        if card.assigned_config_id is not None:
            self.account_inflight.get(card.assigned_config_id, set()).discard(card.card_id)
            card.assigned_config_id = None

    def slot_summary(self) -> str:
        return " / ".join(
            f"{a['name']}:{len(self.account_inflight[a['configId']])}/{a.get('maxSlots', 4)}"
            for a in self.accounts
        )

    def build_summary(self, batch_count: int, initial_pending: int) -> dict:
        failed_cards = [
            {
                "episode": e.episode_num,
                "cardIndex": c.card_index,
                "cardId": c.card_id,
                "attempts": c.retries + 1,
                "lastError": c.last_error,
            }
            for e in self.episodes_by_num.values()
            for c in e.cards.values()
            if c.status == "failed_perm"
        ]
        completed = [e.episode_num for e in self.episodes_by_num.values() if e.state == "completed"]
        return {
            "ok": True,
            "batchCount": batch_count,
            "completedEpisodes": completed,
            "failedEpisodes": [
                {"episode": e.episode_num, "error": e.error}
                for e in self.episodes_by_num.values()
                if e.state == "failed"
            ],
            "failedCards": failed_cards,
            "remainingAfterBatch": max(0, initial_pending - len(completed)),
        }


def sanitize_dag_deps(
    cid: str,
    raw_deps: list[str] | None,
    idx_map: dict[str, int],
    valid_ids: set[str],
) -> list[str]:
    """Keep only valid strictly-earlier card IDs to guarantee an acyclic deadlock-free DAG."""
    my_idx = idx_map.get(cid, 999)
    out: list[str] = []
    for d in raw_deps or []:
        if d != cid and d in valid_ids and idx_map.get(d, 999) < my_idx and d not in out:
            out.append(d)
    return out
