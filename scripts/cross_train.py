"""C1. Six disjoint feature blocks, six separate estimators, one rolling clock."""
import argparse
import json
from pathlib import Path

import numpy as np
import lightgbm as lgb
import xgboost as xgb
import catboost as cb

from boost_train import parse, WARMUP, REFIT, THREADS, SEED


def ridge_logit(x, y, future, penalty, positive=False):
    # Small, bounded panels. Regularize slopes, never borrow another model's fit.
    X = np.column_stack((np.ones(len(x)), x)).astype(np.float64)
    w = np.zeros(X.shape[1])
    reg = np.eye(len(w)) * penalty
    reg[0, 0] = .01
    for _ in range(8):
        p = 1 / (1 + np.exp(-np.clip(X @ w, -25, 25)))
        hessian = X.T @ (X * (p * (1 - p))[:, None]) + reg
        step = np.linalg.solve(hessian, X.T @ (y - p) - reg @ w)
        w += step
        if positive:
            # All chart columns are signed composite signals. Allow a weak
            # block to lose its vote, never turn a headwind into a tailwind.
            w[1:] = np.maximum(0, w[1:])
        if np.max(np.abs(step)) < 1e-7:
            break
    return 1 / (1 + np.exp(-np.clip(w[0] + future @ w[1:], -25, 25)))


def relevance(excess, sizes):
    # Equal excess receives equal relevance, independently inside each issue day.
    chunks = []
    for values in np.split(excess, np.cumsum(sizes)[:-1]):
        sorted_values = np.sort(values)
        a = np.searchsorted(sorted_values, values, side="left")
        b = np.searchsorted(sorted_values, values, side="right")
        chunks.append(np.minimum(4, (a + b) * 5 // (2 * len(values))))
    return np.concatenate(chunks)


def fit_block(k, x, y, future, sizes, excess):
    params = dict(learning_rate=.05, max_depth=3, num_leaves=7, max_bin=31,
                  lambda_l2=30, min_data_in_leaf=80, verbosity=-1, num_threads=THREADS,
                  deterministic=True, force_col_wise=True, seed=SEED)
    if k == 0:
        data = lgb.Dataset(x, label=relevance(excess, sizes), group=sizes)
        model = lgb.train(dict(params, objective="lambdarank", lambdarank_truncation_level=15),
                          data, num_boost_round=32)
        return model.predict(future, num_threads=THREADS)
    if k == 1:
        model = xgb.train(dict(objective="binary:logistic", tree_method="hist", max_bin=32,
                               max_depth=3, eta=.05, min_child_weight=48, reg_lambda=35,
                               seed=SEED, nthread=THREADS), xgb.DMatrix(x, label=y, nthread=THREADS),
                          num_boost_round=32)
        return model.inplace_predict(future)
    if k == 2:
        return ridge_logit(x, y, future, 150)
    if k == 3:
        model = lgb.train(dict(params, objective="binary"), lgb.Dataset(x, label=y), num_boost_round=32)
        return model.predict(future, num_threads=THREADS)
    if k == 4:
        model = cb.CatBoostClassifier(depth=3, iterations=32, learning_rate=.05, l2_leaf_reg=35,
                                     border_count=32, bootstrap_type="No", random_seed=SEED, verbose=False,
                                     thread_count=THREADS, allow_writing_files=False)
        return model.fit(x, y).predict_proba(future, thread_count=THREADS)[:, 1]
    return ridge_logit(x, y, future, 450, positive=True)


def fit(period, widths):
    if not isinstance(period, dict) or type(period.get("h")) is not int or period["h"] not in (1, 3, 5):
        raise ValueError("Invalid horizon")
    rows = period.get("rows")
    if not isinstance(rows, list) or not rows or any(not isinstance(r, list) or len(r) < 4 for r in rows):
        raise ValueError("Missing cross section")
    excess = np.array([r[2] if r[2] is not None else np.nan for r in rows], dtype=np.float64)
    if any(r[2] is not None and (type(r[2]) not in (float, int) or not np.isfinite(r[2])) for r in rows):
        raise ValueError("Invalid excess")
    sessions, x, y = parse([[r[0], r[1], None if r[2] is None else int(r[2] > 0), *r[3:]] for r in rows])
    if len(widths) != 6 or any(type(n) is not int or n < 1 for n in widths) or sum(widths) != x.shape[1]:
        raise ValueError("Invalid independent feature widths")
    valid = np.isfinite(y)
    blocks = np.split(x, np.cumsum(widths)[:-1], axis=1)
    i = settled = 0
    scores = [None] * len(y)
    sizes, folds = [], []
    rank_scores = np.full(len(y), np.nan)
    while i < len(sessions):
        first = sessions[i]
        while settled < i and sessions[settled].target <= first.issue:
            previous = sessions[settled]
            count = int(valid[previous.start:previous.stop].sum())
            if count:
                sizes.append(count)
            settled += 1
        if len(sizes) < WARMUP:
            i += 1
            continue
        last = min(i + REFIT - 1, len(sessions) - 2) if i + 1 < len(sessions) else i
        start, stop = first.start, sessions[last].stop
        end = sessions[settled - 1].stop
        keep = valid[:end]
        labels = y[:end][keep]
        if np.min(labels) == np.max(labels):
            raise ValueError("Both outcome classes are required")
        preds = []
        for k, block in enumerate(blocks):
            past, future = block[:end][keep], block[start:stop]
            if not np.any(np.ptp(past, axis=0)):
                pred = np.full(stop - start, 0. if k == 0 else labels.mean())
            else:
                pred = fit_block(k, past, labels, future, sizes, excess[:end][keep])
            if k == 0:
                # Never report LambdaRank scores as probabilities. Fit a separate
                # map from *previous, out-of-fold* scores to resolved outcomes.
                if not np.isfinite(pred).all():
                    raise ValueError("Invalid rank scores")
                rank_scores[start:stop] = pred
                paired = np.flatnonzero(keep & np.isfinite(rank_scores[:end]))
                if len(paired) >= 600:
                    pred = ridge_logit(rank_scores[paired, None], y[paired], pred[:, None], 15)
                else:
                    # Positive monotone, deliberately conservative warm-up prior.
                    p = np.clip(labels.mean(), .01, .99)
                    pred = 1 / (1 + np.exp(-np.log(p / (1-p)) - .25 * pred))
            preds.append(pred)
        values = np.column_stack(preds)
        if values.shape != (stop - start, 6) or not np.all((values >= 0) & (values <= 1)):
            raise ValueError("Invalid C1 output")
        scores[start:stop] = values.tolist()
        folds.append(dict(h=period["h"], **{"from": first.issue, "to": sessions[last].issue},
                          through=sessions[settled - 1].target, dates=len(sizes), n=len(labels),
                          calibration=len(paired)))
        i = last + 1
    if not folds:
        raise ValueError("Insufficient history")
    return dict(h=period["h"], folds=folds, scores=scores)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    source = json.loads(args.source.read_text(encoding="utf-8"))
    if source.get("version") != "C1" or [p["h"] for p in source["periods"]] != [1, 3, 5]:
        parser.error("Invalid training input")
    result = dict(version="C1", periods=[fit(p, source["widths"]) for p in source["periods"]])
    with args.destination.open("x", encoding="utf-8") as f:
        json.dump(result, f, allow_nan=False, separators=(",", ":"))
