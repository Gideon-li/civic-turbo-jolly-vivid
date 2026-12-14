import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildAdaptiveForecast, buildForecast } from "./forecast.ts";
import { compareLive, type Experiment } from "./market-log.ts";
import { readExperiments, saveExperiments } from "./market-log.server.ts";
import { marketSessions, qualifies, snapshot, studyMarket, walkForward, type Input } from "./market-study.ts";
import type { Bar } from "./types.ts";

const date = (i: number) => new Date(Date.UTC(2025, 0, 6 + i + 2 * Math.floor(i / 5))).toISOString().slice(0, 10);
function series(n = 60, price = (_i: number) => 100): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const close = price(i);
    return { date: date(i), open: close, high: close, low: close, close, volume: 100 };
  });
}
function stock(symbol: string, bars = series(), industry = "行业甲"): Input {
  const report = buildForecast(bars);
  // A fixed direction estimate isolates session eligibility and peer arithmetic.
  Object.assign(report.horizons[0], { status: "ready", upProbability: 0.56 });
  return { symbol, bars, report, industry };
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, a + " vs " + b);

test("market regimes require 60 index closes and both trend and monthly change", () => {
  const stocks = [stock("a")];
  assert.equal(marketSessions(series(59), stocks, 1).size, 0);
  for (const [slope, expected] of [[1, "偏强"], [-1, "偏弱"], [0.01, "震荡"], [0, "震荡"]] as const) {
    const sessions = marketSessions(series(60, i => 100 + i * slope), stocks, 1);
    assert.equal(sessions.size, 1);
    assert.equal(sessions.get(date(59))?.regime, expected);
  }
  const jumpFromTrough = series(60, i => i === 39 ? 90 : i < 35 ? 110 : 100);
  assert.equal(marketSessions(jumpFromTrough, stocks, 1).get(date(59))?.regime, "震荡");
});

test("sessions require 80% aligned members and omit suspended or unobservable stocks without counting them as down", () => {
  const index = series();
  const rising = series(60, i => i === 59 ? 105 : 100);
  rising[59].volume = 200;
  const valid = [stock("a", rising), stock("b"), stock("c"), stock("d")];
  for (const missing of [59, 58, 54, 49]) {
    const stocks = [...valid, stock("absent", series().filter((_, i) => i !== missing))];
    const session = marketSessions(index, stocks, 5).get(date(59))!;
    assert.equal(session.members.length, 4);
    assert.equal(session.breadth, 0.25);
    assert.equal(session.expanding, 0.25);
    assert.equal(session.members[0].volume, 2);
    const partial = studyMarket(index, stocks, 5);
    assert.equal(partial.signals.length, 4);
    assert.ok(!partial.signals.some(s => s.symbol === "absent"));
  }
  const noVolume = series().map(b => ({ ...b, volume: 0 }));
  const insufficient = studyMarket(index, [...valid.slice(0, 3), stock("dry", noVolume)], 5);
  assert.equal(insufficient.current, null);
  assert.deepEqual(insufficient.signals, []);
  assert.equal(studyMarket([], valid, 4).current, null);
});

test("rotation uses the last two synchronized weeks, omits singletons and excludes the stock from its peer return", () => {
  const prices = (last: number) => series(60, i => i === 59 ? last : 100);
  const index = prices(101);
  const stocks = [stock("a", prices(109)), stock("b", prices(102)), stock("c", prices(104)),
    stock("d", prices(130), "行业乙")];
  const summary = snapshot(marketSessions(index, stocks, 4).get(date(59))!);
  assert.deepEqual(summary.singletons, ["行业乙"]);
  assert.equal(summary.industries.length, 1);
  const group = summary.industries[0];
  assert.equal(group.leader, "a");
  assert.equal(group.rising, 3);
  near(group.relative, 0.04);
  near(group.change, 0.04);
  const prior = series(60, i => i < 54 ? 100 : i < 59 ? 105 : 105 * 1.03);
  const overlap = marketSessions(index, [stock("a", prior), stock("b", prior)], 2);
  const declining = snapshot(overlap.get(date(59))!).industries[0];
  near(declining.relative, 0.02);
  near(declining.change, -0.03);
  const signals = studyMarket(index, stocks, 4).signals;
  near(signals.find(r => r.symbol === "a")!.peer!, 0.02);
  assert.equal(signals.find(r => r.symbol === "d")!.peer, null);
  const changed = studyMarket(index, [stock("a", prices(88)), ...stocks.slice(1)], 4).signals;
  near(changed.find(r => r.symbol === "a")!.peer!, 0.02);
  const pair = studyMarket(index, stocks.slice(0, 2), 2);
  assert.equal(pair.current?.industries.length, 1);
  assert.ok(pair.signals.every(r => r.peer === null && r.x.slice(8).every(n => n === 0)));
});

test("current signals require an aligned close, a ready estimate and valid probability; both thresholds are inclusive", () => {
  const stocks = ["a", "b", "c", "d", "e", "f"].map(name => stock(name));
  stocks[0].report.horizons[0].asOf = date(58);
  stocks[1].report.horizons[0].status = "insufficient";
  stocks[2].report.horizons[0].upProbability = NaN;
  stocks[3].report.horizons[0].upProbability = 1.01;
  stocks[4].report.horizons[0].upProbability = null;
  const { signals } = studyMarket(series(), stocks, 6);
  assert.deepEqual(signals.map(s => s.symbol), ["f"]);
  assert.ok(qualifies(0.55, 0.5));
  assert.equal(qualifies(0.55 - 1e-9, 1), false);
  assert.equal(qualifies(1, 0.5 - 1e-9), false);
});

type Row = Parameters<typeof walkForward>[0][number];
function row(t: number, overrides: Partial<Row> = {}): Row {
  return { symbol: "a", h: 3, date: date(t), target: date(t + 3), t, p: 0.5, regime: "偏强", up: true,
    x: [1, ...Array<number>(11).fill(0)], peer: null, ...overrides };
}

test("training labels enter at their own close, independent of input order and latest rows' placeholder labels", () => {
  const latest = [1, 2, 3, 4].map(t => row(t, { target: "" }));
  const forecasts = (up: boolean) => walkForward([row(0, { up })], [...latest].reverse(), 3);
  const positive = forecasts(true), negative = forecasts(false);
  assert.deepEqual(positive.map(r => r.date), [0, 1, 2, 3, 4].map(date));
  for (const name of ["calibrated", "market", "mood", "context"] as const) {
    assert.ok(positive.slice(0, 3).every(r => r[name] === 0.5));
    assert.ok(negative.slice(0, 3).every(r => r[name] === 0.5));
    assert.ok(positive[3][name] > 0.5 && negative[3][name] < 0.5);
    assert.equal(positive[3][name], positive[4][name]);
  }
  assert.throws(() => walkForward([row(0, { target: date(0) })], [], 3));
  assert.throws(() => walkForward([row(0, { h: 1 })], [], 3));
});

test("later-issued labels can mature first when an earlier symbol is suspended", () => {
  const slow = row(0, { target: date(8), up: false });
  const fast = row(1, { symbol: "b", target: date(4), up: true });
  const current = row(4, { target: "" });
  const result = walkForward([slow, fast], [current], 3);
  assert.equal(result[1].context, 0.5);
  assert.equal(result[2].context, walkForward([fast], [current], 3).at(-1)!.context);
  assert.ok(result[2].context > 0.5);
});

test("same-date outcomes share one update, opposite labels cancel and regime weights are isolated", () => {
  const latest = [row(3, { target: "" }), row(3, { symbol: "b", target: "", regime: "偏弱" })];
  const one = walkForward([row(0)], latest, 3).slice(-2);
  const two = walkForward([row(0), row(0, { symbol: "b" })], latest, 3).slice(-2);
  assert.deepEqual(one, two);
  assert.ok(one[0].context > 0.5 && one[1].calibrated > 0.5);
  assert.deepEqual([one[1].market, one[1].mood, one[1].context], [0.5, 0.5, 0.5]);
  const opposite = walkForward([row(0), row(0, { symbol: "b", up: false })], latest, 3);
  assert.ok(opposite.every(r => r.context === 0.5));
});

test("prefix signals match later historical rows at 1, 3 and 5 days without future closes or outcomes", () => {
  const make = (n: number) => {
    const index = series(n, i => 125 + i / 30 + Math.cos(i / 5));
    const stocks = ["a", "b", "c"].map((symbol, j) => {
      const bars = series(n, i => 110 + Math.sin(i + j) * 3 + (i > 189 ? 10 : 0));
      return { symbol, bars, industry: "行业甲", report: buildAdaptiveForecast(bars, index) };
    });
    return studyMarket(index, stocks, 3);
  };
  // Origin 189 is a non-overlapping evaluation point in all three horizons.
  const prefix = make(190), longer = make(202);
  assert.equal(prefix.signals.length, 9);
  for (const { h, history } of longer.results) {
    const shorter = prefix.results.find(r => r.h === h)!;
    assert.deepEqual(history.filter(r => r.target <= date(189)), shorter.history);
    for (const signal of prefix.signals.filter(r => r.h === h)) {
      const backtest = history.find(r => r.symbol === signal.symbol && r.date === signal.date)!;
      assert.ok(backtest);
      assert.equal(backtest.p, signal.p);
      assert.equal(backtest.context, signal.context);
      assert.deepEqual(backtest.x, signal.x);
      assert.equal(backtest.selected, signal.selected);
    }
  }
});

test("malformed training cutoffs, settlement dates and horizon spans cannot enter the study", () => {
  const bars = series(180, i => 100 + Math.sin(i));
  const input = stock("a", bars);
  for (const change of [{ targetDate: date(179) }, { trainedThroughIndex: 179 }, { originIndex: 154, trainedThroughIndex: 154 }]) {
    const copy = structuredClone(input);
    Object.assign(copy.report.horizons[0].history[0], change);
    assert.throws(() => studyMarket(bars, [copy], 1));
  }
});

const symbol = "sh600519";
function experiment(patch: Partial<Experiment> = {}): Experiment {
  return { symbol, horizon: 3, version: "test", asOf: "2026-10-09", recordedAt: "2026-10-09T18:00:00+08:00",
    source: "initial", upProbability: 0.55, baseline: 0.6, light: null, boost: 0.45, selected: true,
    expectedReturn: null, regime: "偏强", peer: 0.02, ...patch };
}

test("live comparison counts days and coverage, scores flat as non-up and omits missing, late and pending estimates", () => {
  const outcome = { actualReturn: 0.02, late: false, source: "settlement",
    date: "2026-10-15", confirmedAt: "2026-10-15T17:20:00+08:00" };
  const live = compareLive([
    experiment({ outcome }),
    experiment({ symbol: "sz000858", light: 0.4, boost: null, outcome: { ...outcome, actualReturn: 0 } }),
    experiment({ asOf: "2026-10-12", selected: false, baseline: 0.55, upProbability: 0.4, boost: null,
      outcome: { ...outcome, actualReturn: -0.1 } }),
    experiment({ symbol: "sz000001", outcome: { ...outcome, late: true } }),
    experiment({ symbol: "sh600809" }),
  ]);
  assert.deepEqual([live.n, live.days, live.count, live.hits, live.pending, live.late], [3, 2, 2, 1, 1, 1]);
  assert.equal(live.baseline.accuracy, 1 / 3);
  assert.equal(live.context.accuracy, 2 / 3);
  assert.equal(live.context.precision, 0.5);
  assert.equal(live.context.count, 3);
  assert.deepEqual([live.light.count, live.light.hits, live.boost.count, live.boost.hits], [1, 1, 1, 0]);
  assert.equal(compareLive([experiment()]).context.accuracy, null);
});

test("managed market archive freezes initial selection, tree probabilities and the first valid settlement", t => {
  const original = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "market-journal-"));
  const local = join(dir, ".local"), folder = join(local, "market-model"), file = join(folder, symbol + ".json");
  const { LOCAL_SERVER_TOKEN, NITRO_HOST } = process.env;
  t.after(() => {
    process.chdir(original);
    for (const [key, value] of Object.entries({ LOCAL_SERVER_TOKEN, NITRO_HOST })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(file, { force: true });
    if (existsSync(folder)) rmdirSync(folder);
    if (existsSync(local)) rmdirSync(local);
    rmdirSync(dir);
  });
  process.chdir(dir);
  process.env.NITRO_HOST = "127.0.0.1";
  delete process.env.LOCAL_SERVER_TOKEN;
  const now = new Date("2026-10-16T18:00:00+08:00");
  const sessions = ["2026-10-09", "2026-10-12", "2026-10-14", "2026-10-15"];
  const bars = series(4, i => 80 + i).map((b, i) => ({ ...b, date: sessions[i] }));
  const first = experiment({ basePrice: 90 });
  const late = experiment({ version: "comparison", recordedAt: "2026-10-12T09:00:00+08:00" });
  saveExperiments(symbol, [first], bars, "fixture", now);
  assert.equal(existsSync(file), false);
  process.env.LOCAL_SERVER_TOKEN = "test-only";
  assert.throws(() => saveExperiments(symbol, [experiment({ symbol: "sz000001" })], bars, "fixture", now));
  assert.throws(() => saveExperiments("hk00700", [], bars, "fixture", now));
  saveExperiments(symbol, [first, late], bars.slice(0, 3), "fixture", now);
  const overwrite = experiment({ upProbability: 0.2, selected: false, light: 0.4, boost: null, regime: "偏弱" });
  saveExperiments(symbol, [overwrite], bars.slice(1), "incomplete", now);
  assert.deepEqual(readExperiments(), [first, late]);
  saveExperiments(symbol, [], bars, "settled", now);
  const settled = readExperiments();
  assert.deepEqual(settled[0], { ...first, outcome: {
    date: sessions[3], confirmedAt: now.toISOString(), source: "settled", actualReturn: 83 / 80 - 1, late: false,
  } });
  assert.equal(settled[1].outcome?.late, true);
  assert.equal(compareLive(settled).n, 1);
  saveExperiments(symbol, [overwrite], bars.map(b => ({ ...b, close: 88 })), "revised", new Date());
  assert.deepEqual(readExperiments(), settled);
  process.env.NITRO_HOST = "0.0.0.0";
  assert.deepEqual(readExperiments(), []);
  process.env.NITRO_HOST = "127.0.0.1";
  const corrupt = JSON.stringify([experiment({ boost: 1.2 })]);
  writeFileSync(file, corrupt);
  assert.throws(() => saveExperiments(symbol, [first], bars, "fixture", now));
  assert.equal(readFileSync(file, "utf8"), corrupt);
});
