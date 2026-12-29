"""C1 walk-forward checks on synthetic panels. No archive files are read or written."""

from copy import deepcopy
from datetime import date, timedelta
import os
import unittest
from unittest.mock import patch

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"

import cross_train as c


WIDTHS = [2, 1, 3, 2, 1, 3]


def day(i):
    return (date(2025, 1, 6) + timedelta(days=i + 2 * (i // 5))).isoformat()


def panel(n=125, h=5, stocks=8):
    rows = []
    for i in range(n):
        for j in range(stocks):
            signal = (2 * ((j + i) % stocks) + 1 - stocks) / stocks
            excess = signal / 25 if i + h < n else None
            # Every block has predictive variation so isolation can be tested
            # by breaking exactly one candidate's feature/label relationship.
            features = [signal if k == 0 else (j + i * k) % 3
                        for width in WIDTHS for k in range(width)]
            rows.append([day(i), day(i + h), excess, *features])
    return {"h": h, "rows": rows}


class TestCross(unittest.TestCase):
    def test_relevance_is_local_to_each_issue_day_and_preserves_ties(self):
        values = c.np.array([.2, .1, .5, .2, .6, -3., -3., -3., -3., -3.])
        ranks = c.relevance(values, [5, 5])
        self.assertEqual(ranks.tolist(), [2, 0, 3, 2, 4, 2, 2, 2, 2, 2])

    def test_training_prefix_and_refits_for_each_horizon(self):
        for h in (1, 3, 5):
            with self.subTest(h=h):
                data = panel(n=148, h=h, stocks=4)
                for row in data["rows"][:5]:
                    row[2] = None  # an entire date and one more stock are missing
                for j, row in enumerate(data["rows"]):
                    row[3:] = [j // 4] * sum(WIDTHS)

                def inspect(k, x, y, future, sizes, excess):
                    self.assertEqual(x.shape, (len(y), WIDTHS[k]))
                    self.assertEqual(future.shape[1], WIDTHS[k])
                    self.assertEqual(sum(sizes), len(y))
                    self.assertEqual(sizes[0], 3)
                    self.assertEqual(x[:, 0].max() + h, future[:, 0].min())
                    self.assertTrue(c.np.isfinite(excess).all())
                    c.np.testing.assert_array_equal(y, excess > 0)
                    return c.np.full(len(future), .5)

                with patch.object(c, "fit_block", side_effect=inspect) as fit:
                    output = c.fit(data, WIDTHS)
                start = 120 + h
                self.assertEqual(fit.call_count, 18)
                self.assertEqual(output["h"], h)
                self.assertEqual(len(output["scores"]), len(data["rows"]))
                self.assertEqual(output["scores"][:start * 4], [None] * (start * 4))
                self.assertNotIn(None, output["scores"][start * 4:])
                self.assertEqual(output["folds"], [
                    {"h": h, "from": day(a), "to": day(b), "through": day(a),
                     "dates": a - h, "n": (a - h + 1) * 4 - 5,
                     "calibration": max(0, a - h + 1 - start) * 4}
                    for a, b in ((start, start + 19), (start + 20, 146), (147, 147))
                ])

    def test_native_models_ignore_later_features_and_still_unavailable_labels(self):
        data = panel(n=147)
        first = 124
        before = c.fit(data, WIDTHS)
        changed = deepcopy(data)
        for row in changed["rows"]:
            if row[1] > day(first) and row[2] is not None:
                row[2] *= -1
            if row[0] > day(first):
                row[3:] = [-v for v in row[3:]]
        after = c.fit(changed, WIDTHS)
        end = (first + 1) * 8
        self.assertEqual(before["scores"][:end], after["scores"][:end])
        self.assertNotEqual(before["scores"][end:], after["scores"][end:])
        self.assertEqual(before["folds"][0]["from"], day(first))
        for scores in before["scores"][first * 8:]:
            self.assertEqual(len(scores), 6)
            self.assertTrue(all(0 < p < 1 for p in scores))

    def test_perturbing_any_one_input_block_changes_only_its_own_native_estimator(self):
        data = panel()
        expected = c.np.asarray(c.fit(data, WIDTHS)["scores"][-8:])
        self.assertTrue((c.np.ptp(expected, axis=0) > 0).all())
        for k, width in enumerate(WIDTHS):
            with self.subTest(k=k):
                start = 3 + sum(WIDTHS[:k])
                changed = deepcopy(data)
                for row in changed["rows"]:
                    # Removing a block from training gives that block a neutral
                    # prior, even though its live feature values still vary.
                    if row[2] is not None:
                        row[start:start + width] = [0] * width
                actual = c.np.asarray(c.fit(changed, WIDTHS)["scores"][-8:])
                others = [j for j in range(6) if j != k]
                c.np.testing.assert_array_equal(actual[:, others], expected[:, others])
                c.np.testing.assert_allclose(actual[:, k], .5)
                # With all six real estimators active, disturb only the live
                # cross section of the same block and repeat the isolation check.
                changed = deepcopy(data)
                for row in changed["rows"][-8:]:
                    row[start] *= -1
                live = c.np.asarray(c.fit(changed, WIDTHS)["scores"][-8:])
                c.np.testing.assert_array_equal(live[:, others], expected[:, others])
                self.assertFalse(c.np.array_equal(live[:, k], expected[:, k]))

    def test_rank_calibration_uses_only_resolved_out_of_fold_observations(self):
        data = panel(n=146, stocks=38)
        for i, row in enumerate(data["rows"]):
            row[3] = i // 38
        for row in data["rows"][124 * 38:124 * 38 + 9]:
            row[2] = None

        def raw(k, x, y, future, sizes, excess):
            return future[:, 0] - 138 if k == 0 else c.np.full(len(future), .4)

        with patch.object(c, "fit_block", side_effect=raw), patch.object(
                c, "ridge_logit", return_value=c.np.full(38, .7)) as calibrate:
            result = c.fit(data, WIDTHS)
        # At issue 144, only forecasts made on dates 124..139 have resolved.
        # The current score and the pending 4 dates cannot train the map.
        self.assertEqual([f["calibration"] for f in result["folds"]], [0, 599, 637])
        calibrate.assert_called_once()
        x, labels, future, _ = calibrate.call_args.args
        known = [r for r in data["rows"] if r[0] >= day(124) and r[1] <= day(145) and r[2] is not None]
        c.np.testing.assert_array_equal(x[:, 0], [r[3] - 138 for r in known])
        c.np.testing.assert_array_equal(labels, [r[2] > 0 for r in known])
        c.np.testing.assert_array_equal(future[:, 0], [7] * 38)
        self.assertEqual(result["scores"][-1][0], .7)
        self.assertTrue(all(0 < p[0] < 1 for p in result["scores"][124 * 38:-38]))

    def test_missing_history_invalid_shapes_and_unsettled_outcomes_are_rejected(self):
        data = panel()
        with patch.object(c, "fit_block") as train:
            for widths in ([1] * 5, [1] * 6, [2, 0, 4, 2, 1, 3], [2, True, 3, 2, 1, 3]):
                with self.subTest(widths=widths), self.assertRaises(ValueError):
                    c.fit(data, widths)
            for i, k, bad in [
                (0, 0, "2025-02-30"), (0, 1, day(0)), (1, 1, day(6)), (8, 0, day(0)),
                (0, 2, True), (0, 2, "0.1"), (0, 2, float("nan")), (0, 2, float("inf")),
                (0, 3, float("inf")), (0, 4, float("nan")), (0, 3, True), (-1, 2, .01),
            ]:
                changed = deepcopy(data)
                changed["rows"][i][k] = bad
                with self.subTest(i=i, k=k, bad=bad), self.assertRaises(ValueError):
                    c.fit(changed, WIDTHS)
            for h in (1, 3, 5):
                with self.subTest(h=h), self.assertRaisesRegex(ValueError, "Insufficient history"):
                    c.fit(panel(n=119 + h, h=h), WIDTHS)
            for h in (0, 2, 4, 6, 1., True, "1", None):
                with self.subTest(h=h), self.assertRaisesRegex(ValueError, "Invalid horizon"):
                    c.fit({**data, "h": h}, WIDTHS)
            for rows in (None, [], [None], [[]], [[day(0), day(1)]], [[day(0), day(1), None]]):
                with self.subTest(rows=rows), self.assertRaisesRegex(ValueError, "Missing cross section"):
                    c.fit({"h": 1, "rows": rows}, WIDTHS)
            changed = deepcopy(data)
            changed["rows"][2].pop()
            with self.assertRaises(ValueError):
                c.fit(changed, WIDTHS)
            for row in data["rows"]:
                if row[2] is not None:
                    row[2] = 0.
            with self.assertRaisesRegex(ValueError, "Both outcome classes"):
                c.fit(data, WIDTHS)
            train.assert_not_called()

    def test_invalid_model_scores_cannot_escape_as_probabilities(self):
        for bad in (float("nan"), float("inf"), 1.1, -.1):
            with self.subTest(bad=bad), patch.object(
                    c, "fit_block", return_value=c.np.full(8, bad)), self.assertRaises(ValueError):
                c.fit(panel(), WIDTHS)


if __name__ == "__main__":
    unittest.main()
