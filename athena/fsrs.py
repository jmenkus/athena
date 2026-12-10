"""FSRS-5 memory model, Fractional Implicit Repetition (FIRe), and offline weight optimizer."""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Dict, Iterable, List, Mapping, Sequence, Tuple

# Standard 19-parameter FSRS-5 default weights (w0 .. w18).
DEFAULT_FSRS5_WEIGHTS: Tuple[float, ...] = (
    0.40255,   # w0: initial stability Again (G=1)
    1.18385,   # w1: initial stability Hard  (G=2)
    3.17300,   # w2: initial stability Good  (G=3)
    15.69105,  # w3: initial stability Easy  (G=4)
    7.19490,   # w4: initial difficulty anchor
    0.53450,   # w5: initial difficulty grade exponent
    1.46040,   # w6: difficulty delta per grade step
    0.00460,   # w7: difficulty mean-reversion weight
    1.54575,   # w8: recall stability growth log-scale
    0.11920,   # w9: recall stability saturation power
    1.01925,   # w10: recall spacing effect exponent
    1.93950,   # w11: post-lapse stability scale
    0.11000,   # w12: post-lapse difficulty power
    0.29605,   # w13: post-lapse prior-stability power
    2.26980,   # w14: post-lapse retrievability exponent
    0.23150,   # w15: Hard recall penalty multiplier
    2.98980,   # w16: Easy recall bonus multiplier
    0.51655,   # w17: same-day short-term stability exponent
    0.66210,   # w18: same-day grade offset
)

FSRS_FACTOR = 19.0 / 81.0
FSRS_DECAY = -0.5


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


@dataclass(frozen=True)
class MemoryState:
    stability: float = 0.0
    difficulty: float = 5.0
    reps: int = 0
    lapses: int = 0
    explicit_stability_anchor: float = 0.0


def retrievability(elapsed_days: float, stability: float) -> float:
    """Probability of recall R(t) in [0, 1] after `elapsed_days` given `stability` S."""
    if stability <= 0.0:
        return 0.0
    if elapsed_days <= 0.0:
        return 1.0
    return (1.0 + FSRS_FACTOR * (elapsed_days / stability)) ** FSRS_DECAY


def next_interval_days(stability: float, desired_retention: float = 0.90) -> float:
    """Days until R(t) decays to `desired_retention`."""
    if stability <= 0.0:
        return 0.0
    r = clamp(desired_retention, 0.70, 0.99)
    interval = (81.0 / 19.0) * stability * ((r ** -2.0) - 1.0)
    return max(0.05, interval)


def forgetting_curve_points(
    stability: float,
    horizon_days: float = 60.0,
    steps: int = 25,
) -> List[Dict[str, float]]:
    """Sampled (day, retrievability) curve for the Nerd Mode HUD."""
    if stability <= 0.0 or steps < 2:
        return [{"day": 0.0, "r": 0.0}]
    span = max(1.0, horizon_days)
    return [
        {
            "day": round(span * i / (steps - 1), 2),
            "r": round(retrievability(span * i / (steps - 1), stability), 4),
        }
        for i in range(steps)
    ]


def _initial_difficulty(grade: int, w: Sequence[float]) -> float:
    raw = w[4] - math.exp(w[5] * (grade - 1)) + 1.0
    return clamp(raw, 1.0, 10.0)


def _update_difficulty(d: float, grade: int, w: Sequence[float]) -> float:
    delta = -w[6] * (grade - 3)
    damped = d + delta * ((10.0 - d) / 9.0)
    anchor = _initial_difficulty(4, w)
    reverted = w[7] * anchor + (1.0 - w[7]) * damped
    return clamp(reverted, 1.0, 10.0)


def _recall_stability(
    s: float,
    d: float,
    r: float,
    grade: int,
    w: Sequence[float],
) -> float:
    modifier = w[15] if grade == 2 else (w[16] if grade == 4 else 1.0)
    inc = (
        math.exp(w[8])
        * (11.0 - d)
        * (max(s, 0.05) ** (-w[9]))
        * (math.exp(w[10] * (1.0 - r)) - 1.0)
        * modifier
    )
    return max(0.1, s * (1.0 + max(0.0, inc)))


def _lapse_stability(s: float, d: float, r: float, w: Sequence[float]) -> float:
    dropped = (
        w[11]
        * (clamp(d, 1.0, 10.0) ** (-w[12]))
        * (((max(s, 0.05) + 1.0) ** w[13]) - 1.0)
        * math.exp(w[14] * (1.0 - r))
    )
    return clamp(dropped, 0.1, max(0.1, s))


def step_fsrs(
    state: MemoryState,
    grade: int,
    elapsed_days: float = 0.0,
    weights: Sequence[float] = DEFAULT_FSRS5_WEIGHTS,
    initial_stability_scale: float = 1.0,
) -> MemoryState:
    """Advance FSRS-5 state for an explicit review with `grade` in {1, 2, 3, 4}."""
    if grade not in (1, 2, 3, 4):
        raise ValueError(f"FSRS grade must be in 1..4, got {grade}")
    w = tuple(weights) if len(weights) == 19 else DEFAULT_FSRS5_WEIGHTS
    scale = clamp(initial_stability_scale, 0.25, 6.0)

    if state.reps == 0 or state.stability <= 0.0:
        s0 = max(0.1, w[grade - 1] * scale)
        d0 = _initial_difficulty(grade, w)
        lapses = 1 if grade == 1 else 0
        return MemoryState(
            stability=s0,
            difficulty=d0,
            reps=1,
            lapses=lapses,
            explicit_stability_anchor=s0,
        )

    d_next = _update_difficulty(state.difficulty, grade, w)
    t = max(0.0, elapsed_days)

    if grade == 1:
        r_now = retrievability(t, state.stability)
        s_next = _lapse_stability(state.stability, state.difficulty, r_now, w)
        return MemoryState(
            stability=s_next,
            difficulty=d_next,
            reps=state.reps + 1,
            lapses=state.lapses + 1,
            explicit_stability_anchor=s_next,
        )

    if t < 1.0:
        # FSRS-5 same-day short-term stability update (prevents intra-day spam inflation).
        s_next = max(state.stability, state.stability * math.exp(w[17] * (grade - 3 + w[18])))
    else:
        r_now = retrievability(t, state.stability)
        s_next = _recall_stability(state.stability, state.difficulty, r_now, grade, w)

    return MemoryState(
        stability=s_next,
        difficulty=d_next,
        reps=state.reps + 1,
        lapses=state.lapses,
        explicit_stability_anchor=s_next,
    )


def compute_encompassing_paths(
    direct_edges: Mapping[str, Sequence[Tuple[str, float]]],
    max_hops: int = 3,
    min_weight: float = 0.25,
) -> Dict[str, Dict[str, float]]:
    """Compute max-product encompassing weights e(source ~> ancestor) up to `max_hops`."""
    result: Dict[str, Dict[str, float]] = {}
    for start in direct_edges:
        best: Dict[str, float] = {}
        frontier: List[Tuple[str, float, int]] = [(start, 1.0, 0)]
        while frontier:
            node, weight, hops = frontier.pop()
            if hops >= max_hops:
                continue
            for prereq, edge_w in direct_edges.get(node, ()):
                if prereq == start or edge_w <= 0.0:
                    continue
                cand = weight * clamp(edge_w, 0.0, 1.0)
                if cand >= min_weight and cand > best.get(prereq, 0.0):
                    best[prereq] = round(cand, 4)
                    frontier.append((prereq, cand, hops + 1))
        if best:
            result[start] = best
    return result


def apply_fire_implicit_credit(
    ancestor: MemoryState,
    encompassing_weight: float,
    elapsed_days: float,
    desired_retention: float = 0.90,
    fire_multiplier: float = 1.0,
    weights: Sequence[float] = DEFAULT_FSRS5_WEIGHTS,
) -> Tuple[MemoryState, float]:
    """Apply discounted upward FIRe stability credit to a mastered ancestor KP.

    Returns (updated_state, delta_stability).
    """
    if ancestor.reps == 0 or ancestor.stability <= 0.0 or encompassing_weight <= 0.0:
        return ancestor, 0.0

    target_i = max(0.5, next_interval_days(ancestor.stability, desired_retention))
    timing_discount = clamp(max(0.15, elapsed_days / target_i), 0.15, 1.0)
    gamma = clamp(encompassing_weight * fire_multiplier * timing_discount, 0.0, 0.85)

    r_eff = retrievability(max(0.25, elapsed_days), ancestor.stability)
    hypothetical = _recall_stability(ancestor.stability, ancestor.difficulty, r_eff, 3, weights)
    raw_delta = max(0.0, gamma * (hypothetical - ancestor.stability))

    # Cap pure implicit inflation at 2.5x the last explicit review stability so
    # long-unseen foundations still receive an eventual direct verification rep.
    anchor = ancestor.explicit_stability_anchor if ancestor.explicit_stability_anchor > 0.0 else ancestor.stability
    cap = anchor * 2.5
    s_new = min(cap, ancestor.stability + raw_delta) if ancestor.stability < cap else ancestor.stability
    delta = max(0.0, s_new - ancestor.stability)

    return (
        MemoryState(
            stability=s_new,
            difficulty=ancestor.difficulty,
            reps=ancestor.reps,
            lapses=ancestor.lapses,
            explicit_stability_anchor=ancestor.explicit_stability_anchor or ancestor.stability,
        ),
        delta,
    )


def apply_fire_downward_blame(ancestor: MemoryState, encompassing_weight: float) -> MemoryState:
    """Shrink ancestor stability when a downstream lapse implicates that prerequisite."""
    if ancestor.reps == 0 or ancestor.stability <= 0.0:
        return ancestor
    penalty = clamp(1.0 - 0.45 * clamp(encompassing_weight, 0.2, 1.0), 0.40, 0.90)
    s_new = max(0.25, ancestor.stability * penalty)
    return MemoryState(
        stability=s_new,
        difficulty=clamp(ancestor.difficulty + 0.35, 1.0, 10.0),
        reps=ancestor.reps,
        lapses=ancestor.lapses,
        explicit_stability_anchor=min(ancestor.explicit_stability_anchor or s_new, s_new),
    )


def select_compressed_reviews(
    due_kps: Sequence[str],
    mastered_kps: Iterable[str],
    encompassing_map: Mapping[str, Mapping[str, float]],
    limit: int = 5,
) -> List[Dict[str, object]]:
    """Greedy weighted set-cover selecting reviews that compress multiple due prerequisites."""
    uncovered = set(due_kps)
    mastered = set(mastered_kps)
    selected: List[Dict[str, object]] = []

    while uncovered and len(selected) < limit:
        best_kp = None
        best_score = -1.0
        best_covered: List[str] = []

        candidates = uncovered | {
            cand for cand in mastered if any(anc in uncovered for anc in encompassing_map.get(cand, ()))
        }
        for cand in sorted(candidates):
            direct = 1.0 if cand in uncovered else 0.0
            covered = [cand] if cand in uncovered else []
            implicit_gain = 0.0
            for anc, weight in encompassing_map.get(cand, {}).items():
                if anc in uncovered and weight >= 0.40:
                    implicit_gain += weight
                    covered.append(anc)
            # Slight penalty when cand itself isn't due so we only pick a higher node
            # when it genuinely knocks out >= 2 due items worth of weight.
            score = direct + implicit_gain - (0.35 if direct == 0.0 else 0.0)
            if score > best_score and covered:
                best_score = score
                best_kp = cand
                best_covered = covered

        if best_kp is None:
            break
        selected.append({"kp_id": best_kp, "covers": best_covered, "compression_score": round(best_score, 3)})
        for item in best_covered:
            uncovered.discard(item)

    return selected


def calibration_buckets(records: Sequence[Tuple[float, int]], bins: int = 5) -> List[Dict[str, float]]:
    """Group (predicted_r, recalled_0_or_1) pairs into empirical calibration buckets."""
    if not records:
        return []
    buckets: List[List[Tuple[float, int]]] = [[] for _ in range(bins)]
    for pred_r, outcome in records:
        idx = min(bins - 1, max(0, int(clamp(pred_r, 0.0, 0.9999) * bins)))
        buckets[idx].append((pred_r, 1 if outcome else 0))
    summary = []
    for idx, items in enumerate(buckets):
        if not items:
            continue
        avg_pred = sum(p for p, _ in items) / len(items)
        avg_emp = sum(o for _, o in items) / len(items)
        summary.append(
            {
                "bucket": idx + 1,
                "count": len(items),
                "predicted_r": round(avg_pred, 4),
                "empirical_r": round(avg_emp, 4),
            }
        )
    return summary


def optimize_fsrs_weights(
    histories: Sequence[Sequence[Tuple[float, int]]],
    base_weights: Sequence[float] = DEFAULT_FSRS5_WEIGHTS,
    iterations: int = 24,
) -> Dict[str, object]:
    """Offline coordinate-search log-loss optimizer over personal SQLite review sequences.

    Each element of `histories` is a chronological list of `(elapsed_days, grade)` for one KP.
    """
    w = list(base_weights if len(base_weights) == 19 else DEFAULT_FSRS5_WEIGHTS)
    bounds = [
        (0.05, 5.0), (0.1, 8.0), (0.5, 15.0), (2.0, 45.0),
        (2.0, 9.5), (0.1, 2.0), (0.2, 3.5), (0.0, 0.25),
        (0.3, 3.0), (0.01, 0.6), (0.2, 2.5), (0.2, 4.0),
        (0.01, 0.8), (0.05, 0.9), (0.2, 4.0), (0.05, 0.9),
        (1.1, 5.0), (0.05, 1.5), (0.05, 1.5),
    ]

    def loss(candidate: Sequence[float]) -> Tuple[float, int]:
        total_nll = 0.0
        n_obs = 0
        for seq in histories:
            st = MemoryState()
            for idx, (elapsed, grade) in enumerate(seq):
                if idx > 0 and st.stability > 0.0 and elapsed >= 0.05:
                    r = clamp(retrievability(elapsed, st.stability), 1e-4, 1.0 - 1e-4)
                    y = 0.0 if grade == 1 else 1.0
                    total_nll += -(y * math.log(r) + (1.0 - y) * math.log(1.0 - r))
                    n_obs += 1
                st = step_fsrs(st, grade, elapsed_days=elapsed, weights=candidate)
        if n_obs == 0:
            return 0.0, 0
        # Mild L2 prior toward population defaults prevents overfitting on small logs.
        reg = 0.002 * sum(
            ((candidate[i] - DEFAULT_FSRS5_WEIGHTS[i]) / max(0.2, DEFAULT_FSRS5_WEIGHTS[i])) ** 2
            for i in range(19)
        )
        return (total_nll / n_obs) + reg, n_obs

    initial_loss, count = loss(w)
    if count < 10:
        return {
            "updated": False,
            "observations": count,
            "initial_loss": round(initial_loss, 5),
            "final_loss": round(initial_loss, 5),
            "weights": [round(x, 5) for x in w],
        }

    best_loss = initial_loss
    step_scale = 0.12
    # Tune the highest-sensitivity parameters (initial stabilities, growth scale, spacing, lapse).
    tunable_indices = (0, 1, 2, 3, 4, 8, 9, 10, 11, 15, 16)
    for _ in range(iterations):
        improved = False
        for idx in tunable_indices:
            low, high = bounds[idx]
            delta = max(0.01, abs(w[idx]) * step_scale)
            for direction in (-1.0, 1.0):
                trial = list(w)
                trial[idx] = clamp(w[idx] + direction * delta, low, high)
                cand_loss, _ = loss(trial)
                if cand_loss + 1e-6 < best_loss:
                    w = trial
                    best_loss = cand_loss
                    improved = True
                    break
        if not improved:
            step_scale *= 0.55
            if step_scale < 0.01:
                break

    return {
        "updated": best_loss < initial_loss,
        "observations": count,
        "initial_loss": round(initial_loss, 5),
        "final_loss": round(best_loss, 5),
        "weights": [round(x, 5) for x in w],
    }
