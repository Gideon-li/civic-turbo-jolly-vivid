#!/usr/bin/env python3
"""Reproduce the offline, paired tree comparison (tested with Python 3.12).

From the project directory, after generating .local/wf-audit/market-training.jsonl:
    python -m pip install --target .local/ml-deps numpy==2.5.5 scipy==1.18.1 lightgbm==4.7.0 xgboost==3.4.1 narwhals==2.31.0
    python scripts/market-trees.py --self-test
    python scripts/market-trees.py

Rows contain h, date, target, symbol, p, context, x and up. Supply only features
known by the origin close. No live requests, parameter tuning or model export.
Scores pool out-of-time predictions from all four validation blocks. The report
is descriptive. Multiple symbols may share a date and a market move.
"""

import argparse
import json
import math
import os
import sys
from datetime import date, timedelta
from pathlib import Path
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parents[1]
AUDIT = ROOT / ".local" / "wf-audit"
sys.path.insert(0, str(ROOT / ".local" / "ml-deps"))
sys.path.insert(0, str(ROOT / ".local" / "ml-deps-alt"))
os.environ["OMP_NUM_THREADS"] = "1"

import lightgbm as lgb
import numpy as np
import xgboost as xgb


def valid_number(value):
    return type(value) in (float, int) and math.isfinite(value)


def read_rows(path):
    rows = {1: [], 3: [], 5: []}
    seen = set()
    width = {}
    with path.open(encoding="utf-8-sig") as stream:
        for line_no, line in enumerate(stream, start=1):
            try:
                row = json.loads(line)
                h, symbol, x = row["h"], row["symbol"], row["x"]
                day, target = row["date"], row["target"]
                key = h, day, symbol
                if (type(h) is not int or h not in rows or key in seen
                        or not isinstance(symbol, str) or not symbol.strip()
                        or date.fromisoformat(day).isoformat() != day
                        or date.fromisoformat(target).isoformat() != target or target <= day
                        or type(row["up"]) is not bool
                        or any(not valid_number(row[k]) or not 0 <= row[k] <= 1 for k in ("p", "context"))
                        or not isinstance(x, list) or not x or not all(map(valid_number, x))
                        or width.setdefault(h, len(x)) != len(x)):
                    raise ValueError("invalid or duplicate observation")
                seen.add(key)
                rows[h].append(row)
            except (KeyError, TypeError, ValueError) as error:
                raise ValueError(f"{path.name}:{line_no}: {error}") from error
    for group in rows.values():
        group.sort(key=lambda r: (r["date"], r["symbol"]))
    return rows


def folds(rows):
    days = sorted({r["date"] for r in rows})
    if len(days) < 8:
        raise ValueError("Need at least eight distinct origin dates per horizon")
    start = len(days) // 2
    boundaries = [start + (len(days) - start) * i // 4 for i in range(5)]
    for lo, hi in zip(boundaries, boundaries[1:]):
        first, last = days[lo], days[hi - 1]
        # The entire target must predate the first origin of this block.
        train = [i for i, r in enumerate(rows) if r["target"] < first]
        test = [i for i, r in enumerate(rows) if first <= r["date"] <= last]
        if len({rows[i]["up"] for i in train}) < 2:
            raise ValueError(f"Insufficient training labels at {first}")
        yield train, test


def fit_trees(train_x, train_y):
    # Fixed before evaluation. No validation labels passed to the learners.
    light = lgb.train(
        {"objective": "binary", "learning_rate": 0.04, "max_depth": 3,
         "num_leaves": 8, "min_data_in_leaf": 40, "lambda_l2": 5.0,
         "deterministic": True, "force_col_wise": True, "seed": 17,
         "num_threads": 1, "verbosity": -1},
        lgb.Dataset(train_x, label=train_y), num_boost_round=48,
    )
    boost = xgb.train(
        {"objective": "binary:logistic", "learning_rate": 0.04, "max_depth": 3,
         "tree_method": "hist", "min_child_weight": 10, "reg_lambda": 5.0,
         "seed": 17, "nthread": 1, "verbosity": 0},
        xgb.DMatrix(train_x, label=train_y, nthread=1), num_boost_round=48,
    )
    return light, boost


def predict_trees(train_x, train_y, test_x):
    light, boost = fit_trees(train_x, train_y)
    return light.predict(test_x, num_threads=1), boost.predict(xgb.DMatrix(test_x, nthread=1))


def metrics(name, predictions, labels):
    p = np.asarray(predictions, dtype=np.float64)
    y = np.asarray(labels, dtype=np.float64)
    if p.shape != y.shape or not np.all((p >= 0) & (p <= 1)):
        raise ValueError(f"Unpaired or invalid probabilities from {name}")
    bullish = p >= 0.5
    return dict(name=name, accuracy=float(np.mean(bullish == y)),
                brier=float(np.mean((p - y) ** 2)), bullish=int(bullish.sum()),
                precision=float(y[bullish].mean()) if bullish.any() else None)


def evaluate(h, rows):
    x = np.asarray([r["x"] for r in rows], dtype=np.float32)
    y = np.asarray([r["up"] for r in rows], dtype=np.float32)
    if not np.isfinite(x).all():
        raise ValueError(f"Non-finite features for horizon {h}")
    validated, light, boost = [], [], []
    for train, test in folds(rows):
        lgb_p, xgb_p = predict_trees(x[train], y[train], x[test])
        validated.extend(test)
        light.extend(lgb_p)
        boost.extend(xgb_p)
    paired = [rows[i] for i in validated]
    models = {"WF2": [r["p"] for r in paired], "Context": [r["context"] for r in paired],
              "LightGBM": light, "XGBoost": boost}
    return {"h": h, "n": len(paired), "from": min(r["date"] for r in paired),
            "until": max(r["target"] for r in paired),
            "models": [metrics(name, p, y[validated]) for name, p in models.items()]}


def self_test():
    # Deliberately use multi-day labels and multiple symbols per origin.
    start = date(2024, 1, 1)
    rows = [{"date": (start + timedelta(days=i)).isoformat(),
             "target": (start + timedelta(days=i + 5)).isoformat(),
             "symbol": str(j), "up": (i + j) % 3 == 0, "p": 0.5, "context": 0.4,
             "x": [i % 7, j, 0.5]} for i in range(41) for j in range(10)]
    blocks = list(folds(rows))
    assert len(blocks) == 4 and len(blocks[0][0]) == 150
    assert [i for _, block in blocks for i in block] == list(range(200, 410))
    for train, test in blocks:
        assert max(rows[i]["target"] for i in train) < min(rows[i]["date"] for i in test)
    result = evaluate(5, rows)
    assert result == evaluate(5, rows)
    wf, ctx, *_ = result["models"]
    assert result["n"] == 210 and wf["bullish"] == 210 and wf["brier"] == 0.25
    assert wf["precision"] == 1 / 3 and ctx["precision"] is None and ctx["bullish"] == 0
    assert ctx["accuracy"] == 2 / 3
    print("Passed: date blocks, embargo, paired metrics and deterministic training.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true", help="Run a local fixture without writing output")
    if parser.parse_args().self_test:
        self_test()
        return
    rows = read_rows(AUDIT / "market-training.jsonl")
    results = [evaluate(h, group) for h, group in rows.items()]
    report = {"asOf": max(item["until"] for item in results), "results": results}
    output = AUDIT / "market-trees.json"
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=AUDIT, delete=False) as temp:
        json.dump(report, temp, ensure_ascii=False, indent=2, allow_nan=False)
        temp.write("\n")
    os.replace(temp.name, output)
    print(f"LightGBM {lgb.__version__}, XGBoost {xgb.__version__}, NumPy {np.__version__}. Wrote {output.name}")


if __name__ == "__main__":
    main()
