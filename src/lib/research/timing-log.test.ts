import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTiming, updateTiming, type TimingDay } from "./timing-log.server.ts";
import { timingIntel } from "./timing-intel.ts";

const dates = ["2026-12-11","2026-12-14","2026-12-15","2026-12-16","2026-12-17","2026-12-18","2026-12-21"];
const at = (i: number, time = "17:15:00") => new Date(dates[i] + "T" + time + "+08:00");
const symbol = "sh600519";
const bars = dates.map((date,i) => ({
  date, open:100, close:100+i, high:110, low:100, volume:i === 2 ? 0 : 100,
}));
const series = (rows = bars) => new Map([[symbol,{ bars:rows, source:"核对来源" }]]);
const day = (i = 0): TimingDay => {
  const entry = { asOf:dates[i], recordedAt:at(i).toISOString(), version:"test" };
  return { ...entry, intel:timingIntel(null,entry.asOf,at(i)), calls:([1,3,5] as const).map(horizon => ({
    ...entry, symbol, horizon, source:"首批来源", expectedReturn:null, upProbability:0.52,
    market:true, sector:false, flow:null, alert:null,
  })) };
};

function archive(t: TestContext) {
  const saved = process.cwd();
  const { LOCAL_SERVER_TOKEN, NITRO_HOST } = process.env;
  const root = mkdtempSync(join(tmpdir(),"timing-"));
  const local = join(root,".local");
  const dir = join(local,"timing");
  t.after(() => {
    process.chdir(saved);
    for (const [key,value] of Object.entries({ LOCAL_SERVER_TOKEN,NITRO_HOST })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (existsSync(dir)) {
      for (const file of readdirSync(dir)) rmSync(join(dir,file));
      rmdirSync(dir);
    }
    if (existsSync(local)) rmdirSync(local);
    rmdirSync(root);
  });
  process.chdir(root);
  process.env.LOCAL_SERVER_TOKEN = "test-only";
  process.env.NITRO_HOST = "127.0.0.1";
  return join(dir, dates[0] + ".json");
}

test("local only, capture only the same completed session, never backfill a prior day", t => {
  const file = archive(t);
  process.env.NITRO_HOST = "0.0.0.0";
  updateTiming(day(),series(),at(0));
  process.env.NITRO_HOST = "127.0.0.1";
  updateTiming(day(),series(),at(0,"17:14:59"));
  updateTiming(day(),series(),at(1));
  assert.equal(existsSync(file),false);
  assert.throws(() => updateTiming(day(),new Map(),at(0)));
  updateTiming(day(),series(),at(0));
  assert.deepEqual(readTiming(),[day()]);
  delete process.env.LOCAL_SERVER_TOKEN;
  assert.deepEqual(readTiming(),[]);
  updateTiming(null,series(),at(6));
  assert.deepEqual(JSON.parse(readFileSync(file,"utf8")),day());
});

test("first snapshot wins as a whole, pending rows settle across suspensions with no price revision", t => {
  const file = archive(t);
  updateTiming(day(),series(),at(0));
  const first = readFileSync(file,"utf8");
  const replacement = day();
  replacement.calls[0].upProbability = 0.2;
  replacement.calls.pop();
  replacement.intel.netBuying = 1;
  replacement.intel.fundingDate = dates[0];
  updateTiming(replacement,series(),at(0,"23:59:00"));
  updateTiming(null,series(),at(1,"17:14:59"));
  assert.equal(readFileSync(file,"utf8"),first);
  updateTiming(day(1),series(),at(1));
  const [latest,old] = readTiming();
  assert.deepEqual(latest,day(1));
  assert.equal(old.calls[0].outcome?.date,dates[1]);
  assert.equal(old.calls[0].outcome?.source,"核对来源");
  assert.equal(old.calls[0].outcome?.late,false);
  assert.equal(old.calls[1].outcome,undefined);
  updateTiming(null,series(bars.map((b,i) => i === 1 ? {...b,close:105} : b)),at(6));
  const settled = readTiming()[1];
  assert.deepEqual(settled.calls[0],old.calls[0]);
  assert.deepEqual(settled.calls.map(r => r.outcome?.date),[dates[1],dates[4],dates[6]]);
  assert.deepEqual(settled.intel,day().intel);
});

test("reject unknown stocks, bad probabilities, duplicated calls, invalid session names and malformed prices", t => {
  const file = archive(t);
  const d = day();
  for (const patch of [{symbol:"sh000300"},{symbol:"../outside"},{upProbability:1.1},
    {horizon:2},{recordedAt:at(1).toISOString()},{alert:0},{sector:null},{flow:"yes"}]) {
    const broken = { ...d,calls:[{ ...d.calls[0],...patch }] } as TimingDay;
    assert.throws(() => updateTiming(broken,series(),at(0)));
  }
  assert.throws(() => updateTiming({ ...d,calls:[...d.calls,d.calls[0]] },series(),at(0)));
  assert.throws(() => updateTiming({ ...d,asOf:"../outside" },series(),at(0)));
  assert.equal(existsSync(file),false);
  updateTiming(d,series(),at(0));
  for (const patch of [{close:NaN},{volume:-1},{date:"2026-02-30"},{date:dates[0]}]) {
    assert.throws(() => updateTiming(null,series(bars.map((b,i) => i === 1 ? {...b,...patch} : b)),at(1)));
  }
  assert.deepEqual(readTiming(),[d]);
});

test("reject edited external links, unknown future observations and damaged archives without overwriting them", t => {
  const file = archive(t);
  const d = day();
  const event = { title:"货币政策报告", source:"中国政府网", firstSeen:d.recordedAt, date:d.asOf,
    url:"https://www.gov.cn/zhengce/202612/content_1234567.htm" };
  d.intel = { ...d.intel,policyComplete:true,policyCount:1,events:[event] };
  updateTiming(d,series(),at(0));
  assert.deepEqual(readTiming(),[d]);
  const corrupt = [
    {policyCount:0},{policyCount:NaN},{policyCount:1000},{events:[]},{up:-1},{breakRate:1},
    {events:[{ ...event, url:"javascript:alert(1)" }]},
    {events:[{ ...event, url:event.url.replace("gov.cn","gov.cn.example.org") }]},
    {events:[{ ...event,source:"中国证监会" }]},
    {events:[{ ...event,firstSeen:at(1).toISOString() }]},
    {fundingDate:dates[1],netBuying:100},
  ];
  for (const content of ["{","null","[]",...corrupt.map(patch => JSON.stringify({ ...d,intel:{ ...d.intel,...patch } }))]) {
    writeFileSync(file,content);
    assert.throws(() => readTiming());
    assert.throws(() => updateTiming(null,series(),at(6)));
    assert.equal(readFileSync(file,"utf8"),content);
  }
});
