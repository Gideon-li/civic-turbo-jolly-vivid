import assert from "node:assert/strict";
import test from "node:test";
import { accountStats, profitEstimate, type ProfitSample } from "./profit-fit.ts";

const date = (day: number) => new Date(Date.UTC(2026, 0, day + 1)).toISOString().slice(0, 10);
const sample = (day: number, net: number, p = .52, key = "bull"): ProfitSample => ({
  date: date(day), exit: date(day + 2), net, p, key,
});
const near = (got: number | null, want: number) =>
  assert.ok(got !== null && Math.abs(got - want) < 1e-12, String(got) + " vs " + want);

test("C3 only resolved exits train forecasts, including exits exactly at the decision close", () => {
  const now = date(5);
  const resolved = [sample(3, .04), sample(1, -.02)];
  const later = [sample(4, .85), { ...sample(0, .90), exit: date(9) }, { ...sample(0, NaN), exit: "" }];
  const fit = (rows: ProfitSample[]) => profitEstimate(rows, now, "bull", .52);
  assert.deepEqual(fit(later), { n: 0, days: 0, probability: null, expected: null, downside: null });
  const actual = fit([...resolved, ...later]);
  assert.deepEqual(actual, fit(resolved));
  assert.equal(actual.n, 2);
  near(actual.probability, .5);
  near(actual.downside, .01);
  assert.ok(actual.expected! > 0 && actual.expected! < .01);
});

test("C3 does not mistake a large basket for many independent signal days", () => {
  const many = [...Array.from({ length: 60 }, () => sample(0, .05)), sample(1, -.05)];
  const got = profitEstimate(many, date(3), "bull", .52);
  assert.equal(got.days, 2);
  assert.equal(got.n, 61);
  near(got.probability, .5);
  near(got.expected, 0);
  near(got.downside, .025);
  const flat = profitEstimate([sample(0, 0)], date(3), "bull", .52);
  assert.ok(flat.probability! < .5 && flat.probability! > 0);
  near(flat.expected, 0);
});

test("C3 score and same-regime samples each affect all three estimates", () => {
  const data = Array.from({ length: 120 }, (_, i) =>
    i % 2 ? sample(i, .03, .56, "bull") : sample(i, -.03, .46, "bear"));
  const score = (p: number, key: string) => profitEstimate(data, date(122), key, p);
  const high = score(.56, "range"), low = score(.46, "range");
  const same = score(.51, "bull"), other = score(.51, "bear");
  for (const [a, b] of [[high, low], [same, other]]) {
    assert.ok(a.probability! > .5 && b.probability! < .5);
    assert.ok(a.expected! > 0 && b.expected! < 0);
    assert.ok(a.downside! < b.downside!);
  }
  // Even scores extremely far from any observation have a bounded estimate.
  const remote = score(1, "range");
  assert.ok(Math.abs(remote.probability! - .5) < Math.abs(high.probability! - .5));
});

test("C3 window rebases NAV before the first date, counts cash closes, and ignores future trades", () => {
  const marks = [2, 1.2, .9, 1.35, 1.08, .01].map((nav, i) => ({
    date: date(i), nav, exposure: i === 3 ? 0 : .6, open: i === 3 ? 0 : 2,
  }));
  const fills = [.99, .08, .04, 0, -.03, .99].map((net, i) => ({
    exit: date([1, 2, 2, 3, 4, 5][i]), net,
  }));
  const result = accountStats(marks, fills, date(2), date(4));
  assert.deepEqual(result, accountStats(marks.slice(0, 5), fills.slice(0, 5), date(2), date(4)));
  near(result.net, -.10);
  near(result.drawdown, .25);
  near(result.payoff, 2);
  near(result.mean, .0225);
  near(result.rate, .5);
  near(result.exposure, .4);
  assert.deepEqual([result.days, result.flat, result.trades, result.wins], [3, 1, 4, 2]);
});

test("C3 empty windows and unclosed positions have no invented exit rates or payoff ratios", () => {
  const marks = [{ date: date(1), nav: .95, exposure: 1, open: 2 }];
  assert.deepEqual(accountStats(marks, [], date(0), date(0)), {
    net: 0, drawdown: 0, trades: 0, wins: 0, rate: null, payoff: null, mean: null, exposure: 0, flat: 0, days: 0,
  });
  const result = accountStats(marks, [], date(0), date(1));
  near(result.net, -.05);
  near(result.drawdown, .05);
  assert.equal(result.rate, null);
  assert.equal(accountStats(marks, [sample(0, .05)], date(0), date(2)).payoff, null);
});

test("C3 invalid training inputs and malformed account paths fail closed", () => {
  const fit = (s: ProfitSample) => profitEstimate([s], date(5), "bear", .5);
  assert.throws(() => fit(sample(1, NaN)), /训练样本/);
  assert.throws(() => fit(sample(1, .01, 1.1)), /训练样本/);
  assert.throws(() => fit({ ...sample(1, .01), exit: date(1) }), /训练样本/);
  const mark = { date: date(1), nav: 1, exposure: .1, open: 1 };
  assert.throws(() => accountStats([mark, mark], [], date(0), date(2)), /净值/);
  assert.throws(() => accountStats([{ ...mark, nav: 0 }], [], date(0), date(2)), /净值/);
  assert.throws(() => accountStats([mark], [sample(0, -2)], date(0), date(2)), /成交/);
});
