"""Run with python -B scripts/boost_train_test.py in the B1 environment."""

from copy import deepcopy
from datetime import date, timedelta
import unittest
from unittest.mock import patch

import boost_train as b


def fixture(n=151, h=5, stocks=4):
    def day(i):
        return (date(2025, 1, 2) + timedelta(days=i)).isoformat()

    rows = [
        [day(i), day(i + h), (stock + i) % 2 if i + h < n else None,
         (stock + i) % 2, (i + 3 * stock) % 7, i]
        for i in range(n) for stock in range(stocks)
    ]
    return {"version": "B1", "periods": [{"h": h, "rows": rows}]}


class TestBoost(unittest.TestCase):
    def test_refit_uses_only_resolved_nonempty_dates(self):
        data = fixture()
        rows = data["periods"][0]["rows"]
        for row in rows[:5]:
            row[2] = None  # missing one date and one additional stock

        def fake(x, y, future):
            self.assertLessEqual(x[:, -1].max() + 5, future[:, -1].min())
            self.assertTrue(b.np.isfinite(y).all())
            self.assertEqual(len(x), len(y))
            return [[0.4, 0.5, 0.6] for _ in future]

        with patch.object(b, "predict", side_effect=fake):
            period = b.train(data)["periods"][0]
        self.assertEqual(len(period["scores"]), len(rows))
        self.assertEqual(period["scores"][:500], [None] * 500)
        self.assertNotIn(None, period["scores"][500:])
        self.assertEqual(period["folds"], [
            {"from": rows[start * 4][0], "to": rows[last * 4][0],
             "through": rows[(start - 5) * 4][1], "n": 4 * (start - 4) - 5,
             "dates": start - 5}
            for start, last in [(125, 144), (145, 149), (150, 150)]
        ])

    def test_last_day_warmup(self):
        before = b.train(fixture(120, 1))["periods"][0]
        self.assertFalse(before["folds"])
        self.assertEqual(before["scores"], [None] * 480)
        with patch.object(b, "predict", return_value=[[0.5] * 3] * 4):
            after = b.train(fixture(121, 1))["periods"][0]
        self.assertEqual(len(after["folds"]), 1)
        self.assertEqual(after["folds"][0]["dates"], 120)
        self.assertEqual(after["scores"][-1], [0.5] * 3)

    def test_native_models_ignore_unavailable_labels_and_future_features(self):
        first = 124
        data = fixture(n=146, stocks=8)
        expected = b.train(data)["periods"][0]["scores"]
        revised = deepcopy(data)
        rows = revised["periods"][0]["rows"]
        for i, row in enumerate(rows):
            if i // 8 + 5 > first and row[2] is not None:
                row[2] = 1 - row[2]
            if i // 8 > first:
                row[3] += 500
        actual = b.train(revised)["periods"][0]["scores"]
        stop = (first + 1) * 8
        self.assertEqual(actual[:stop], expected[:stop])
        self.assertNotEqual(actual[stop:], expected[stop:])
        for i, probs in enumerate(expected[first * 8:]):
            self.assertEqual(len(probs), 3)
            self.assertTrue(all(0 < p < 1 for p in probs))
            self.assertTrue(all((p >= 0.5) == bool((i + i // 8) % 2) for p in probs))

    def test_invalid_data_fails_before_training(self):
        for row, col, bad in [
            (0, 0, "2025-02-30"), (0, 1, "2025-01-02"), (1, 1, "2025-01-09"),
            (4, 0, "2025-01-01"), (1, 2, True), (2, 2, 2), (-1, 2, 1),
            (2, 4, float("nan")), (2, 4, float("inf")), (2, 4, "1"),
        ]:
            data = fixture()
            data["periods"][0]["rows"][row][col] = bad
            with self.subTest(row=row, col=col, value=bad), self.assertRaises(ValueError):
                b.train(data)
        data = fixture()
        data["periods"].append(data["periods"][0])
        with self.assertRaises(ValueError):
            b.train(data)
        data = fixture()
        data["periods"][0]["rows"][1].pop()
        with self.assertRaises(ValueError):
            b.train(data)


if __name__ == "__main__":
    unittest.main()
