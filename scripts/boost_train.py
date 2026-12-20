"""Fit the B1 CPU challengers. Run with an input JSON and an output JSON."""

from argparse import ArgumentParser
from dataclasses import dataclass
from datetime import date
import json
import math
from pathlib import Path

import catboost as cb
import lightgbm as lgb
import numpy as np
import xgboost as xgb


WARMUP = 120
REFIT = 20
THREADS = 3
SEED = 2026


@dataclass
class Session:
    issue: str
    target: str
    start: int
    stop: int


def parse(rows):
    if not isinstance(rows, list) or not rows or not isinstance(rows[0], list) or len(rows[0]) < 4:
        raise ValueError("Expected a non-empty feature matrix")
    width = len(rows[0])
    x = np.empty((len(rows), width - 3), dtype=np.float32)
    y = np.empty(len(rows), dtype=np.float32)
    sessions = []
    for i, row in enumerate(rows):
        if not isinstance(row, list) or len(row) != width:
            raise ValueError(f"Invalid feature count on row {i}")
        issue, target, up = row[:3]
        if not sessions or issue != sessions[-1].issue:
            for d in (issue, target):
                if not isinstance(d, str) or date.fromisoformat(d).isoformat() != d:
                    raise ValueError(f"Invalid date on row {i}")
            if target <= issue or (sessions and (
                issue <= sessions[-1].issue or target <= sessions[-1].target
            )):
                raise ValueError(f"Dates out of order on row {i}")
            sessions.append(Session(issue, target, i, i + 1))
        elif target != sessions[-1].target:
            raise ValueError(f"Mixed targets on row {i}")
        sessions[-1].stop = i + 1
        if up is not None and (type(up) is not int or up not in (0, 1)):
            raise ValueError(f"Invalid direction on row {i}")
        y[i] = np.nan if up is None else up
        if any(type(v) not in (int, float) or not math.isfinite(v) or abs(v) > 3.4e38 for v in row[3:]):
            raise ValueError(f"Invalid feature on row {i}")
        x[i] = row[3:]
    for s in sessions:
        if s.target > sessions[-1].issue and np.isfinite(y[s.start:s.stop]).any():
            raise ValueError("Unsettled target has a label")
    return sessions, x, y


def predict(x, y, future):
    # All cuts, priors and tree parameters derive from this training prefix.
    # Never expose an evaluation set to early stopping or bin construction.
    if np.min(y) == np.max(y):
        raise ValueError("A training fold needs both directions")
    booster = xgb.train({
        "objective": "binary:logistic", "tree_method": "hist", "max_bin": 32,
        "max_depth": 3, "learning_rate": 0.055, "min_child_weight": 32,
        "reg_lambda": 25, "seed": SEED, "nthread": THREADS, "device": "cpu",
    }, xgb.DMatrix(x, label=y, nthread=THREADS), num_boost_round=32)
    light = lgb.train({
        "objective": "binary", "max_bin": 31, "max_depth": 4, "num_leaves": 7,
        "learning_rate": 0.05, "min_data_in_leaf": 100, "lambda_l2": 30,
        "seed": SEED, "deterministic": True, "force_col_wise": True,
        "num_threads": THREADS, "verbosity": -1, "device_type": "cpu",
    }, lgb.Dataset(x, label=y), num_boost_round=36)
    cat = cb.CatBoostClassifier(
        loss_function="Logloss", depth=4, learning_rate=0.05, l2_leaf_reg=35,
        iterations=36, border_count=32, bootstrap_type="No", random_seed=SEED,
        thread_count=THREADS, task_type="CPU", verbose=False, allow_writing_files=False,
    ).fit(x, y)
    p = np.column_stack((
        booster.inplace_predict(future),
        light.predict(future, num_threads=THREADS),
        cat.predict_proba(future, thread_count=THREADS)[:, 1],
    ))
    if p.shape != (len(future), 3) or not np.all((p >= 0) & (p <= 1)):
        raise ValueError("Invalid model probabilities")
    return p.tolist()


def train_period(period):
    sessions, x, y = parse(period["rows"])
    valid = np.isfinite(y)
    scores = [None] * len(y)
    folds = []
    i = settled = dates = 0
    through = None
    while i < len(sessions):
        first = sessions[i]
        # Target dates can be several trading days later than issue dates.
        # Advance only when a close is observable, excluding suspended stocks.
        while settled < i and sessions[settled].target <= first.issue:
            past = sessions[settled]
            if valid[past.start:past.stop].any():
                dates += 1
                through = past.target
            settled += 1
        if dates < WARMUP:
            i += 1
            continue
        # The latest call always consumes the newest resolved data.
        last = min(i + REFIT - 1, len(sessions) - 2) if i + 1 < len(sessions) else i
        stop = sessions[last].stop
        end = sessions[settled - 1].stop
        keep = valid[:end]
        scores[first.start:stop] = predict(x[:end][keep], y[:end][keep], x[first.start:stop])
        folds.append({
            "from": first.issue, "to": sessions[last].issue, "through": through,
            "n": int(keep.sum()), "dates": dates,
        })
        i = last + 1
    return {"h": period["h"], "folds": folds, "scores": scores}


def train(data):
    if not isinstance(data, dict) or data.get("version") != "B1":
        raise ValueError("Expected B1 input")
    periods = data.get("periods")
    if not isinstance(periods, list) or not periods:
        raise ValueError("Missing periods")
    seen = set()
    for period in periods:
        if not isinstance(period, dict) or "rows" not in period:
            raise ValueError("Expected rows for each period")
        h = period.get("h")
        if type(h) is not int or h not in (1, 3, 5) or h in seen:
            raise ValueError("Invalid or duplicate horizon")
        seen.add(h)
    return {"version": "B1", "periods": [train_period(p) for p in periods]}


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.source.resolve() == args.destination.resolve():
        parser.error("Use a separate output path")
    result = train(json.loads(args.source.read_text(encoding="utf-8")))
    args.destination.write_text(json.dumps(result, allow_nan=False, separators=(",", ":")), encoding="utf-8")
