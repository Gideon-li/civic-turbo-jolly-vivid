import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAnnouncementEvents } from "./announcement-events.ts";

const now = new Date("2026-01-10T10:00:00+08:00");
const base = {
  art_code: "AN2025123001", title: "关于首次回购公司A股股份的公告",
  codes: [{ stock_code: "600519", market_code: "1", ann_type: "A,SHA" }],
  eiTime: "2025-12-30 17:23:01:103", display_time: "2025-12-30 18:12:59:000",
  notice_date: "2025-12-30 00:00:00",
};
const parse = (rows: unknown, at = now) => parseAnnouncementEvents("sh600519", rows, at);

test("eligibility starts the next Beijing day after the latest known timestamp, including the notice-date floor", () => {
  const laterNotice = { ...base, notice_date: "2025-12-31" };
  assert.deepEqual(parse([laterNotice], new Date("2025-12-31T15:59:59Z")), []);
  assert.deepEqual(parse([laterNotice], new Date("2025-12-31T16:00:00Z")), [{
    date: "2026-01-01", publishedAt: "2025-12-31T00:00:00.000+08:00", kind: "support", title: base.title,
  }]);
  assert.equal(parse([base])[0].publishedAt, "2025-12-30T18:12:59.000+08:00");
  assert.equal(parse([{ ...base, display_time: null }])[0].publishedAt, "2025-12-30T17:23:01.103+08:00");
  assert.equal(parse([{ ...base, eiTime: "2026-01-02 00:00:02" }])[0].date, "2026-01-03");
});

test("missing, future, malformed or unverifiable publications and unrelated markets never supply features", () => {
  for (const fields of [
    { eiTime: "", display_time: null }, { eiTime: "2025-02-29 12:34:56" },
    { notice_date: "2026-02-12" }, { display_time: "2026-01-10 11:15:00" },
    { eiTime: "2025-12-30 24:00:00" }, { notice_date: null }, { title: "" }, { art_code: "" },
    { codes: [{ ...base.codes[0], market_code: "0" }] },
    { codes: [{ ...base.codes[0], stock_code: "600036" }] },
    { codes: [{ ...base.codes[0], ann_type: "INV" }] },
  ]) assert.deepEqual(parse([{ ...base, ...fields }]), []);
  for (const symbol of ["hk00700", "sz600519", "sh999999"]) {
    assert.deepEqual(parseAnnouncementEvents(symbol, [base], now), []);
  }
  assert.deepEqual(parse([null, {}, { ...base, codes: [null] }]), []);
  const shenzhen = { ...base, codes: [{ stock_code: "300750", market_code: "0", ann_type: "A,CYB" }] };
  assert.equal(parseAnnouncementEvents("sz300750", [shenzhen], now).length, 1);
});

test("deduplicate conservatively, drop conflicting versions, and sort by disclosure time", () => {
  const newer = { ...base, eiTime: "2026-01-02 09:00:00" };
  const old = { ...base, art_code: "AN2025123002" };
  for (const rows of [[base, newer, old], [newer, old, base]]) {
    assert.deepEqual(parse(rows).map((e) => e.date), ["2025-12-31", "2026-01-03"]);
  }
  assert.deepEqual(parse([base, { ...newer, title: "其他公告" }, base]), []);
});

test("only specific announcements qualify, ambiguous and conflicting titles are other", () => {
  for (const [title, kind] of [
    ["年度业绩预增公告", "support"], ["关于收到立案告知书的公告", "risk"],
    ["年度业绩预亏公告", "risk"], ["股东减持股份预披露公告", "risk"],
    ["年度业绩预告", "other"], ["回购股份进展公告", "other"], ["未收到立案告知书的澄清", "other"],
    ["业绩预增暨收到行政处罚决定书", "other"], ["关于终止增持公司股份计划实施完成的公告", "other"],
  ]) assert.equal(parse([{ ...base, title }])[0].kind, kind);
});
