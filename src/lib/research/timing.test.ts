import assert from "node:assert/strict";
import { test } from "node:test";
import { limitAlert, marketFilter, timingSessions, type FlowPanel, type StockBars } from "./timing.ts";
import type { TimingIntel } from "./timing-intel.ts";
import type { Bar } from "./types.ts";

const date = (t: number) => new Date(Date.UTC(2025, 0, 6 + t + 2 * Math.floor(t/5))).toISOString().slice(0, 10);
const bars = (n = 60, price = (_t: number) => 100): Bar[] => Array.from({ length:n }, (_, t) => {
  const close = price(t);
  return { date:date(t), close, open:close, high:close, low:close, volume:100 };
});
const stock = (i: number, data = bars(), industry = "银行"): StockBars => ({
  symbol:"sh" + (600000 + i), industry, bars:data,
});
const flowRows = (prev: number, recent: number) =>
  Array.from({length:6}, (_,i) => ({ date:date(54+i), share:i < 3 ? prev : recent }));
const signal = (stocks: StockBars[], panel: FlowPanel = new Map(), index = bars()) =>
  timingSessions(index, stocks, stocks.length, panel).get(date(59))!.signals[0];
const near = (v: number | null, expected: number) => assert.ok(v !== null && Math.abs(v-expected)<1e-10);

test("historical decisions survive truncation and match the latest-only scan at every close", () => {
  const index = bars(89, t => 100 + t/5 + Math.sin(t));
  const stocks = Array.from({length:5}, (_,i) => stock(i, bars(index.length, t => 90 + Math.cos(t+i))));
  const flows: FlowPanel = new Map(stocks.map(({symbol},i) =>
    [symbol, index.map(({date}, t) => ({date,share:Math.sin(t-i)/10}))]));
  const full = timingSessions(index, stocks, stocks.length, flows);
  assert.equal(full.size, index.length - 59);
  for (const [day, session] of full) {
    const priorIndex = index.filter(b => b.date <= day);
    const priorStocks = stocks.map(s => ({ ...s, bars:s.bars.filter(b => b.date <= day) }));
    const priorFlows: FlowPanel = new Map([...flows].map(([id,rows]) => [id, rows.filter(r => r.date <= day)]));
    const latest = timingSessions(priorIndex, priorStocks, stocks.length, priorFlows, true);
    assert.deepEqual([...latest], [[day, session]]);
    assert.deepEqual(timingSessions(priorIndex, stocks, stocks.length, flows).get(day), session);
  }
});

test("price and flow factors exclude the stock itself and all other industries", () => {
  const peers = [stock(1, bars(60, t=>t===59?104:100)), stock(2, bars(60, t=>t===59?102:100))];
  const stocks = [stock(0), ...peers, stock(3, bars(60, t=>t===59?90:100), "煤炭")];
  const index = bars(60, t=>t===59?101:100);
  const flows = new Map(stocks.map(({symbol},i) => [symbol, flowRows(0.01*i, i*0.02)]));
  const result = signal(stocks, flows, index);
  assert.deepEqual([result.peers, result.flowPeers, result.sector, result.flow], [2,2,true,true]);
  near(result.relative, 0.02);
  near(result.change, 0.02);
  near(result.share, 0.03);
  near(result.flowChange, 0.015);
  for (const i of [0,3]) {
    stocks[i].bars = bars(60, t => t === 59 ? 80 : 100);
    flows.set(stocks[i].symbol, flowRows(1,-1));
  }
  assert.deepEqual(signal(stocks, flows, index), result);
});

test("sector admits relative strength or improvement, flow needs both positive share and improvement", () => {
  function check(previous: number, latest: number, before: number, after: number) {
    const prices = bars(60, t => t===59 ? latest : t>=54 ? previous : 100);
    const stocks = [stock(0),stock(1,prices),stock(2,prices)];
    const signalNow = signal(stocks, new Map(stocks.map(s=>[s.symbol,flowRows(before,after)])));
    return [signalNow.sector, signalNow.flow];
  }
  assert.deepEqual(check(95,94,-0.02,-0.01), [true,false]);
  assert.deepEqual(check(105,106,0.05,0.01), [true,false]);
  assert.deepEqual(check(100,100,-0.02,0), [false,false]);
  assert.deepEqual(check(99,95,0.02,0.02), [false,false]);
  assert.deepEqual(check(100,101,0.02,0.03), [true,true]);
});

test("peer minima and six exact index sessions prevent filling sparse flow histories", () => {
  const stocks = Array.from({length:6}, (_,i) => stock(i));
  const flows = new Map(stocks.map(s => [s.symbol,flowRows(0.01,0.02)]));
  const lonely = signal(stocks.slice(0,2), flows);
  assert.deepEqual([lonely.peers, lonely.relative, lonely.change, lonely.sector, lonely.flow], [1,null,null,false,null]);
  flows.delete(stocks[5].symbol);
  const four = signal(stocks, flows);
  assert.deepEqual([four.peers, four.flowPeers, four.flow], [5,4,true]);
  for (const missing of [54,56,57,59]) {
    // Extra observations on either side cannot replace one missing session.
    const rows = flowRows(0.01,0.02).filter(r=>r.date!==date(missing));
    flows.set(stocks[4].symbol, [{ date:date(53),share:0.02 }, ...rows, { date:date(60),share:0.02 }]);
    const three = signal(stocks, flows);
    assert.deepEqual([three.flowPeers, three.share, three.flowChange, three.flow], [3,null,null,null]);
    assert.equal(three.relative, four.relative);
  }
  for (const share of [NaN, Infinity, 1.01, -1.01]) {
    flows.set(stocks[4].symbol, flowRows(share,0.02));
    assert.equal(signal(stocks,flows).flow, null);
  }
  flows.set(stocks[4].symbol, flowRows(0,0));
  assert.equal(signal(stocks,flows).flowPeers, 4);
});

test("market filters use strict breadth and volume tests, inclusive sell pressure and independent reasons", () => {
  assert.deepEqual(marketFilter("震荡",0.40,0.14,0,2,100), []);
  assert.deepEqual(marketFilter("偏强",0.39,0.15,3,3,100), []);
  assert.equal(marketFilter("偏强",0.39,0.14,0,0,100).length,1);
  assert.equal(marketFilter("震荡",0.40,0.15,2,3,100).length,1);
  assert.equal(marketFilter("偏弱",0.39,0.14,2,3,100).length,3);
  const stocks = [
    ["sh600000",109.9],["sz000001",90.1],["sh688001",119.9],["sz300001",80.1],
    ["sh688002",110],["sz301001",90],["sh600001",109.89],["sz000002",90.11],
  ] as const;
  const panel = stocks.map(([symbol,price]) => ({symbol,industry:"银行",bars:bars(60,t=>t===59 ? price : 100)}));
  const today = timingSessions(bars(),panel,panel.length,new Map()).get(date(59))!;
  assert.deepEqual([today.nearUp,today.nearDown,today.breadth,today.expanding,today.market],[2,2,0.5,0,true]);
});

test("missing market coverage suspends the calculation and never reuses an earlier market day", () => {
  const index = bars(61);
  const stocks = [stock(0,index),stock(1,index),stock(2,index),stock(3,bars())];
  const flows = new Map();
  assert.deepEqual([...timingSessions(index,stocks,5,flows).keys()], [date(59)]);
  assert.equal(timingSessions(index,stocks,5,flows,true).size,0);
  assert.equal(timingSessions(index.slice(0,59),stocks,5,flows).size,0);
  assert.throws(() => timingSessions(index,stocks,0,flows));
  assert.throws(() => timingSessions(index,stocks,3,flows));
  assert.throws(() => timingSessions(index,[...stocks,stocks[0]],5,flows));
});

test("market-wide alert distinguishes no alarm from incomplete observations", () => {
  const intel: TimingIntel = {
    up:5, down:5, broken:4, breakRate:4/9, policyCount:null, policyComplete:false,
    events:[], fundingDate:null, netBuying:null,
  };
  assert.equal(limitAlert(intel), false);
  assert.equal(limitAlert({...intel,down:6}), true);
  assert.equal(limitAlert({...intel,down:0,broken:5,breakRate:0.5}), true);
  assert.equal(limitAlert({...intel,up:null,breakRate:null}), null);
  assert.equal(limitAlert({...intel,down:null}), null);
  assert.equal(limitAlert({...intel,broken:null,breakRate:null}), null);
});
