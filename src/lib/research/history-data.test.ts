import test from "node:test";
import assert from "node:assert/strict";
import { closeWindow, marketClock, parseHistory } from "./history-data.ts";

test("a market cache window changes at 17:15 Shanghai, not at midnight", () => {
  const start = closeWindow(new Date("2026-12-15T17:15:00+08:00"));
  assert.equal(closeWindow(new Date("2026-12-16T17:14:59.999+08:00")),start);
  assert.equal(closeWindow(new Date("2026-12-16T17:15:00+08:00")),start+1);
});

const row = (date: string) => [date, "10", "11", "12", "9", "100"];
test("uses UTC+8 and excludes unfinished bars until 17:15 local", () => {
  const now = new Date("2026-10-09T08:00:00Z");
  assert.deepEqual(marketClock(now), { date: "2026-10-09", minutes: 960 });
  assert.deepEqual(parseHistory([row("2026-10-08"), row("2026-10-09"), row("2026-10-10")], now).bars.map(b => b.date), ["2026-10-08"]);
  assert.equal(parseHistory([row("2026-10-09")], new Date("2026-10-09T09:15:00Z")).bars.length, 1);
});
test("rejects empty, invalid, missing and duplicate provider data", () => {
  for (const rows of [[], [row("2026-02-30")], [["2026-01-01", "", 1, 2, 1, 100]], [row("2026-01-01"), row("2026-01-01")], [["2026-01-01", 10, 11, 9, 8, 100]]]) {
    assert.throws(() => parseHistory(rows, new Date("2026-10-09T10:00:00Z")));
  }
});
test("sorts records, excludes suspended sessions and flags stale history", () => {
  const suspended = row("2026-01-03"); suspended[5] = "0";
  const result = parseHistory([row("2026-01-02"), row("2026-01-01"), suspended], new Date("2026-10-09T10:00:00Z"));
  assert.equal(result.bars.length, 2);
  assert.equal(result.bars[0].date, "2026-01-01");
  assert.equal(result.stale, true);
  assert.equal(result.warnings.length, 2);
});
