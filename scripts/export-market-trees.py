#!/usr/bin/env python3
"""Train the frozen server-side comparison models; never use them for the historical report.

After creating market-training.jsonl with the frozen snapshot and installing the
versions in market-trees.py, run: python scripts/export-market-trees.py
Node 22.12+ is needed to compare the actual TS predictor with Python.
"""

import json
import os
import runpy
import subprocess
from pathlib import Path
from tempfile import NamedTemporaryFile

shared = runpy.run_path(str(Path(__file__).with_name("market-trees.py")))
np, xgb = shared["np"], shared["xgb"]
ROOT, AUDIT = shared["ROOT"], shared["AUDIT"]
AS_OF = "2026-12-11"
WIDTH = 12
OUT = ROOT / "src" / "lib" / "research" / "market-weights-20261211.json"


# Preorder tape: [feature, threshold, right offset, ...left, ...right] or [-1, value].
def branch(feature, threshold, left, right):
    if not 0 <= feature < WIDTH:
        raise ValueError("Unknown input feature")
    return [feature, threshold, len(left) + 3, *left, *right]


def light_tree(node):
    if "leaf_value" in node:
        return [-1, node["leaf_value"]]
    if node["decision_type"] != "<=" or node["missing_type"] != "None":
        raise ValueError("Only finite continuous LightGBM inputs are supported")
    return branch(node["split_feature"], node["threshold"],
                  light_tree(node["left_child"]), light_tree(node["right_child"]))


def boost_tree(tree, i=0):
    left, right = tree["left_children"][i], tree["right_children"][i]
    value = tree["split_conditions"][i]
    if left == right == -1:
        return [-1, value]
    if tree["split_type"][i] != 0 or min(left, right) < 0:
        raise ValueError("Only continuous XGBoost splits are supported")
    return branch(tree["split_indices"][i], value,
                  boost_tree(tree, left), boost_tree(tree, right))


def train(rows):
    if max(r["target"] for r in rows) != AS_OF:
        raise ValueError("Wrong snapshot date. Regenerate the designated archive first.")
    x = np.asarray([r["x"] for r in rows], dtype=np.float32)
    y = np.asarray([r["up"] for r in rows], dtype=np.float32)
    if x.shape[1] != WIDTH or not np.isfinite(x).all() or not np.all(x[:, 0] == 1):
        raise ValueError("Input layout differs from the market study")
    light, boost = shared["fit_trees"](x, y)
    dumped = json.loads(boost.save_raw(raw_format="json"))["learner"]
    if dumped["objective"]["name"] != "binary:logistic":
        raise ValueError("Only binary logistic models are supported")
    p = np.float32(json.loads(dumped["learner_model_param"]["base_score"])[0])
    model = {
        "n": len(rows),
        "light": [light_tree(t["tree_structure"]) for t in light.dump_model()["tree_info"]],
        "bias": float(-np.log(np.float32(1) / p - np.float32(1))),
        "boost": [boost_tree(t) for t in dumped["gradient_booster"]["model"]["trees"]],
    }
    # Parity test only. These are NOT out-of-time predictions or performance estimates.
    light_p = light.predict(x, num_threads=1)
    boost_p = boost.predict(xgb.DMatrix(x, nthread=1))
    fixtures = [[r["x"], float(a), float(b)] for r, a, b in zip(rows, light_p, boost_p)]
    return model, fixtures


def verify(fixtures):
    code = """
import {readFileSync} from 'node:fs';
import {treePredict} from './src/lib/research/tree-predict.server.ts';
const {asOf, inputs} = JSON.parse(readFileSync(0, 'utf8'));
for (const [h, pairs] of Object.entries(inputs)) {
  let maxLight = 0, maxBoost = 0;
  for (const [x, light, boost] of pairs) {
    const p = treePredict(Number(h), asOf, x);
    maxLight = Math.max(maxLight, Math.abs(p.light - light));
    maxBoost = Math.max(maxBoost, Math.abs(p.boost - boost));
  }
  console.log({h, checked: pairs.length, maxLight, maxBoost});
  if (!(maxLight < 1e-12 && maxBoost < 3e-7)) process.exitCode = 1;
}
"""
    subprocess.run(["node", "--experimental-strip-types", "--input-type=module", "-e", code],
                   cwd=ROOT, input=json.dumps({"asOf": AS_OF, "inputs": fixtures}, allow_nan=False),
                   text=True, check=True)


def main():
    groups = shared["read_rows"](AUDIT / "market-training.jsonl")
    models, fixtures = {}, {}
    for h, rows in groups.items():
        models[h], fixtures[h] = train(rows)
    with NamedTemporaryFile(mode="w", dir=OUT.parent, encoding="utf-8", delete=False) as temp:
        json.dump({"asOf": AS_OF, "width": WIDTH, "models": models}, temp,
                  allow_nan=False, separators=(",", ":"))
        temp.write("\n")
    os.replace(temp.name, OUT)
    verify(fixtures)


if __name__ == "__main__":
    main()
