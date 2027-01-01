import assert from "node:assert/strict";
import test from "node:test";
import { calibrateProfit, calibrationAudit, type CalibrationRow } from "./exit-calibration.ts";

const date = (i: number) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10);
const trade = (i: number, raw: number, net: number): CalibrationRow =>
  ({ date: date(i), exit: date(i + 3), raw, net });
const near = (actual: number | null, expected: number) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-12, String(actual) + " vs " + expected);

test("C4 calibrates only realized trades at the decision close, not unresolved or deferred sales", () => {
  const known = [trade(5, .6, -.02), trade(1, .51, .07)];
  const later = [trade(6, .2, .03), { ...trade(1, .9, .2), exit: date(12) },
    { ...trade(1, NaN, NaN), exit: "" }, trade(25, NaN, NaN)];
  const fit = (rows: CalibrationRow[]) => calibrateProfit(rows, date(8), .6);
  assert.deepEqual(fit(later), { p: .6, n: 0, days: 0, through: null });
  assert.deepEqual(fit([...known, ...later]), fit(known));
  assert.equal(fit(known).through, date(8));
  assert.equal(fit(known).n, 2);
});

test("C4 sparse history stays close to raw and copying a basket does not multiply its training weight", () => {
  const first = trade(1, .55, .005), other = trade(2, .53, -.003);
  const fit = (rows: CalibrationRow[]) => calibrateProfit(rows, date(8), .55);
  const one = fit([first]);
  assert.ok(one.p > .55 && one.p < .57);
  const many = fit([...Array(100).fill(first), other]);
  assert.equal(many.n, 101);
  assert.equal(many.days, 2);
  near(many.p, fit([first, other]).p);
  near(fit([trade(0, .5, 0), trade(1, .5, .02)]).p, .55);
});

test("C4 shrinks overprediction on a held-out sequence with 40% profitable trades", () => {
  const history = Array.from({ length: 120 }, (_, i) => trade(i, i % 2 ? .54 : .56, i % 5 < 2 ? .04 : -.025));
  const out = history.slice(70).map(t => ({ ...t, p: calibrateProfit(history, t.date, t.raw).p }));
  const audit = calibrationAudit(out);
  near(audit.rate, .4);
  assert.ok(audit.average! < .5 && audit.average! > .4);
  assert.ok(audit.calibrated! < audit.raw!);
});

test("C4 calibration cannot reverse rankings, amplify score differences or exceed probability bounds", () => {
  const reversed = Array.from({ length: 40 }, (_, i) => trade(i, i % 2 ? .8 : .2, i % 2 ? -.04 : .04));
  const strong = reversed.map(s => ({ ...s, net: -s.net }));
  for (const rows of [reversed, strong]) {
    const fit = (p: number) => calibrateProfit(rows, date(50), p).p;
    const values = [0, .25, .5, .75, 1].map(fit);
    assert.ok(values.every((v, i) => v >= 0 && v <= 1 &&
      (!i || v >= values[i - 1] && v - values[i - 1] <= .25 + 1e-12)));
  }
  near(calibrateProfit(reversed, date(50), .8).p, .5);
});

test("C4 audit scores paired trades with exact probability boundaries and omits unknown exits", () => {
  const rows = [0, .5, .52, 1].map((p, i) => ({ ...trade(i % 2, .6, i < 2 ? 0 : .05), p }));
  const report = calibrationAudit([...rows, { ...rows[0], exit: "", net: NaN }]);
  assert.equal(report.days, 2);
  assert.equal(report.n, 4);
  near(report.raw, .26);
  near(report.calibrated, (.5 ** 2 + .48 ** 2) / 4);
  near(report.rate, .5);
  near(report.average, .505);
  assert.equal(report.bins.reduce((n, b) => n + b.n, 0), 4);
  assert.deepEqual(report.bins.filter(b => b.n).map(b => b.from), [0, .5, .52, .6]);
  assert.equal(report.bins.at(-1)!.average, 1);
  assert.equal(report.bins.at(-1)!.raw, .6);
  assert.equal(report.bins.at(-1)!.rate, 1);
  const empty = calibrationAudit([]);
  assert.deepEqual([empty.rate, empty.calibrated, empty.raw, empty.average], [null, null, null, null]);
  assert.ok(empty.bins.every(b => b.average === null && b.raw === null && b.rate === null));
});

test("C4 rejects invalid probabilities, returns and malformed resolved dates", () => {
  const sample = trade(0, .51, .05);
  const fit = (r: CalibrationRow) => calibrateProfit([r], date(100), .55);
  assert.throws(() => fit({ ...sample, exit: "2026-02-30" }), /样本/);
  assert.throws(() => fit({ ...sample, exit: sample.date }), /样本/);
  assert.throws(() => fit({ ...sample, raw: Infinity }), /样本/);
  assert.throws(() => fit({ ...sample, net: NaN }), /样本/);
  assert.throws(() => calibrateProfit([], "", .55), /参数/);
  assert.throws(() => calibrateProfit([], date(8), -1), /参数/);
  assert.throws(() => calibrationAudit([{ ...sample, p: 1.01 }]), /概率/);
});
