import assert from "node:assert/strict";
import test from "node:test";
import { crossFeatures, crossColumns, crossNames } from "./cross-features.ts";
import { chartLayers } from "./chart-layers.ts";
import type { Bar } from "./types.ts";
import type { Point, Calendar } from "./contest.ts";

const date=(i:number)=>new Date(Date.UTC(2026,0,5+i)).toISOString().slice(0,10);
const bank="sh601398",chip="sh688981",car="sz002594",index="sh000300";
const symbols=[bank,chip,car];
function bar(i:number,close:number):Bar{
  return {date:date(i),open:close,high:close+1,low:close-1,close,volume:100};
}
function fixture(){
  const issue=date(20),target=date(23);
  const bars=new Map<string,Bar[]>();
  for(const s of [...symbols,index]){
    const close=s===index?95:s===bank?98:s===chip?95:92;
    bars.set(s,Array.from({length:24},(_,i)=>bar(i,i===23?close:100)));
  }
  const batch:Point[]=symbols.map(symbol=>({symbol,t:20,board:"沪市主板",date:issue,ref:target,
    target,regime:"震荡",baseline:.9,up:false,x:[]}));
  const capital=new Map<string,number[][]>(),intel=new Map<string,number[][]>();
  for(const {symbol} of batch){
    capital.set(issue+"/"+symbol,Array.from({length:4},()=>Array(12).fill(0)));
    intel.set(issue+"/"+symbol,[12,15,6,5].map(n=>Array(n).fill(0)));
  }
  const calendar:Calendar={[target]:{market:.2,hours:[],
    companies:{[bank]:[.3,.1],[chip]:[.3,0],[car]:[-.8,0]}}};
  return {bars,batch,capital,intel,calendar,key:issue+"/"+bank,
    run:()=>crossFeatures([batch],bars,capital,intel,calendar)[0]};
}

test("C1 compares the stock and CSI 300 over identical closes, separately from outright gains",()=>{
  const f=fixture(),rows=f.run();
  assert.deepEqual(rows.map(r=>r.symbol),symbols);
  assert.ok(Math.abs(rows[0].excess!-.03)<1e-12);
  assert.equal(rows[1].excess,0);
  assert.ok(Math.abs(rows[2].excess!+.03)<1e-12);
  f.bars.get(bank)![21].volume=0;
  f.bars.get(chip)!.splice(22,1);
  const later=f.run();
  assert.deepEqual(later.map(r=>r.excess),[null,null,rows[2].excess]);
  assert.deepEqual(later.map(r=>r.groups),rows.map(r=>r.groups));
  f.bars.get(index)!.pop();
  assert.deepEqual(f.run().map(r=>r.excess),[null,null,null]);
});

test("C1 holds all inputs fixed when future stock or market outcomes change",()=>{
  const f=fixture(),before=f.run();
  f.bars.get(chip)![23]=bar(23,152);
  f.bars.get(index)![23]=bar(23,118);
  const after=f.run();
  assert.notDeepEqual(before.map(r=>r.excess),after.map(r=>r.excess));
  assert.deepEqual(before.map(r=>r.groups),after.map(r=>r.groups));
  assert.deepEqual(before.map(r=>r.momentum),after.map(r=>r.momentum));
  f.batch.reverse();
  assert.deepEqual(f.run().reverse(),after);
});

test("C1 ranks same-day ties at the midrank and leaves shared market information available",()=>{
  const f=fixture();
  f.bars.get(bank)![0]=bar(0,80);
  const rows=f.run();
  assert.deepEqual(rows.map(r=>r.momentum),[.25,0,0]);
  assert.deepEqual(rows.map(r=>r.groups[0][0]),[1,-.5,-.5]);
  assert.deepEqual(rows.map(r=>r.groups[1][0]),[0,0,0]);
  for(const row of rows){
    assert.equal(row.groups.length,crossNames.length);
    assert.deepEqual(row.groups.map(g=>g.length),crossColumns.map(g=>g.length));
    const {b,z,annual,base,q,combined}=chartLayers(f.calendar[date(23)],row.symbol);
    assert.deepEqual(row.groups[5],[combined,...[base,annual,b,z,q].map(v=>combined*Math.abs(v))]);
    assert.ok(row.groups.flat().every(v=>Math.abs(v)<=1));
  }
});

test("C1 uses Qimen only through each company's conditioned composite",()=>{
  const f=fixture(),day=f.calendar[date(23)];
  day.companies[bank]=[0,0,-1,-1,.7,-.1,-1,-1,-1,-1];
  day.companies[chip]=[0,0,1,1,-.7,.1,1,1,1,1];
  day.companies[car]=[0,0];
  day.market=1;
  const up=f.run().map(r=>r.groups[5]);
  day.market=-1;
  const down=f.run().map(r=>r.groups[5]);
  assert.ok(down[0][0]>0&&up[1][0]<0&&down[2][0]<0&&up[2][0]>0);
  for(const i of [0,1,2])assert.ok(down[i][0]<up[i][0]);
  // No interaction can expand a small joint score by ranking it cross-sectionally.
  for(const group of [down[0],up[1]]){
    assert.ok(Math.abs(group[0])<=.08);
    assert.ok(group.every(v=>v*group[0]>=0&&Math.abs(v)<=Math.abs(group[0])));
  }
  day.market=.125;
  day.companies[car]=[-.0625,-.0625];
  assert.ok(f.run()[2].groups[5].every(v=>v===0));
  assert.equal(crossColumns[5].includes("奇门"),false);
});

test("C1 rejects the shared technical baseline and mixed price-news or price-flow interactions as inputs",()=>{
  const f=fixture(),before=f.run();
  Object.assign(f.batch[0],{up:true,x:[1,2,3],baseline:.1,regime:"偏强"});
  const c=f.capital.get(f.key)!,n=f.intel.get(f.key)!;
  c[0].fill(42,6);c[1].fill(99);c[3].fill(99,0,6);
  n[2].fill(73,4);
  assert.deepEqual(f.run(),before);
  const changed=(source:typeof before)=>f.run()[0].groups.flatMap((g,i)=>
    g.some((v,j)=>source[0].groups[i][j]!==v)?[i]:[]);
  c[0][1]=.1;
  assert.deepEqual(changed(before),[3]);
  const funds=f.run();
  n[3][0]=3;
  assert.deepEqual(changed(funds),[4]);
  const news=f.run();
  f.calendar[date(23)].market=-.4;
  assert.deepEqual(changed(news),[5]);
});

test("C1 refuses duplicate issues, bad target alignment, bad stock offsets or missing input groups",()=>{
  const f=fixture();
  f.batch.push(f.batch[0]);
  assert.throws(f.run,/批次/);
  f.batch.pop();
  f.batch[1].target=date(22);
  assert.throws(f.run,/错位/);
  f.batch[1].target=date(23);
  f.batch[0].t=21;
  assert.throws(f.run,/错位/);
  f.batch[0].t=20;
  f.intel.get(f.key)![2].pop();
  assert.throws(f.run,/因子错位/);
});
