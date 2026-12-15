import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { CALIBRATION_UNIVERSE as stocks } from "./calibration-universe.ts";
import { rankCalibration } from "./calibration-view.server.ts";
import { buildAdaptiveForecast } from "./forecast.ts";
import { CALIBRATED_FLOOR, CALIBRATION_VERSION, RAW_FLOOR, selectedSignal } from "./probability-calibration.ts";

const bars = Array.from({length: 640}, (_,t) => {
  const close = 20 + Math.sin(t/3) + 0.3 * Math.cos(t/7);
  const date = new Date(Date.UTC(2024,0,t+1)).toISOString().slice(0,10);
  return {date,close,open:close,high:close+1,low:close-1,volume:100+t};
});
const asOf = bars.at(-1)!.date;
const report = buildAdaptiveForecast(bars,bars);
const all = stocks.map(({symbol,added}) => ({symbol,added,report}));

test("calibration pauses below 80% of the original cohort even when all extension stocks have quotes", () => {
  const stale = all.map((s,i) => i < 9 ? {...s,report:{...report,asOf:bars.at(-2)!.date}} : s);
  const paused = rankCalibration(stale,asOf);
  assert.equal(paused.originals,32);
  assert.equal(paused.count,111);
  assert.ok(paused.horizons.every(h => h.rows.length === 0));
  const ready = rankCalibration(stale.map((s,i) => i === 0 ? all[0] : s),asOf);
  assert.equal(ready.originals,33);
  for (const {h,rows,through,samples} of ready.horizons) {
    const original = report.horizons.find(p => p.horizon === h)!;
    assert.equal(rows.length,112);
    assert.ok(through && through < asOf && samples >= 1000);
    assert.ok(rows.every(r => r.raw === original.upProbability && r.selected === selectedSignal(r.raw,r.calibrated)));
    assert.ok(rows.every(r => r.n > 0 && r.n <= 60 && r.accuracy != null && r.bullish <= r.n));
    assert.ok(rows.every(r => (r.precision == null) === !r.bullish));
  }
});

test("published report uses the live rule and partitions every replay by stock, horizon and time", () => {
  const snapshot = JSON.parse(readFileSync(new URL("./calibration-20261211.json",import.meta.url),"utf8"));
  assert.equal(snapshot.version,CALIBRATION_VERSION);
  assert.equal(snapshot.stocks,stocks.length);
  assert.equal(snapshot.added,stocks.filter(s => s.added).length);
  assert.deepEqual([snapshot.rawFloor,snapshot.calibratedFloor],[RAW_FLOOR,CALIBRATED_FLOOR]);
  assert.equal(snapshot.horizons.length,3);
  for (const horizon of snapshot.horizons) {
    assert.ok(horizon.fit.through < snapshot.asOf);
    for (const period of ["full","recent"]) {
      const total = horizon.all[period], a = horizon.original[period], b = horizon.added[period];
      assert.equal(total.n,a.n+b.n);
      if (period === "recent") assert.equal(total.from,horizon.cutoff);
      for (const report of [total,a,b]) {
        assert.ok(report.n && report.until < snapshot.asOf);
        assert.ok(report.picks.count <= report.raw55.count);
        for (const screen of [report.picks,report.raw55]) {
          assert.equal(screen.count,screen.trades+screen.skipped+screen.pending);
        }
      }
    }
  }
});
