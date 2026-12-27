import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CALIBRATION_UNIVERSE } from "../src/lib/research/calibration-universe.ts";
import { marginRows, institutionRows, mergeCapital, availableOn, collectCapital } from "./capital-feed.mjs";

const date="2026-12-22", next="2026-12-23", after="2026-12-24", symbol="sh600519";
const sh={DIM_DATE:date+" 00:00:00",SCDM:"007",XOB_MARKET_0001:"融资融券_沪证",RZYE:700,
  RQYE:100,RZRQYE:800,RZMRE:80,RZCHE:25,RZJME:55};
const sz={...sh,SCDM:"001",XOB_MARKET_0001:"融资融券_深证",RZYE:300,RZRQYE:400,RZMRE:20,RZJME:-5};
const org={SECUCODE:"600519.SH",SECURITY_CODE:"600519",TRADE_DATE:date+" 00:00:00",MARKET:"沪市",
  EXPLANATION:"日振幅值达到15%的前5只证券",BUY_AMT:200,SELL_AMT:301.25,NET_BUY_AMT:-101.25};
const flow={date,kind:"flow",symbol,value:.021};
const clock = () => new Date(next+"T17:40:00+08:00");
const options={asOf:next,now:clock(),backfill:true};

test("margin flow uses both Shanghai and Shenzhen on the same day with both accounting identities",()=>{
  assert.deepEqual(marginRows([sz,sh]),[{kind:"margin",date,symbol:"market",value:.05}]);
  for (const bad of [{RZJME:1},{RZRQYE:12},{RZYE:0},{SCDM:"007"},{XOB_MARKET_0001:"错"},
    {DIM_DATE:next+" 00:00:00"},{RZMRE:NaN}]) assert.deepEqual(marginRows([sh,{...sz,...bad}]),[]);
  assert.deepEqual(marginRows([sz,sh,sz]),[]);
  assert.throws(()=>marginRows([{...sz,DIM_DATE:"2026-12-26 00:00:00"}]));
});

test("institutional net trades are identity checked, one-day only and never doubled for multiple explanations",()=>{
  const multiple={...org,EXPLANATION:"连续3个交易日收盘价格累计涨幅",BUY_AMT:100,NET_BUY_AMT:-201.25};
  assert.deepEqual(institutionRows([org,org,multiple]),[{kind:"billboard",symbol,date,value:-101.25}]);
  assert.deepEqual(institutionRows([multiple]),[]);
  assert.deepEqual(institutionRows([{...org,BUY_AMT:1}]),[]);
  assert.deepEqual(institutionRows([org,{...org,BUY_AMT:201,NET_BUY_AMT:-100.25}]),[]);
  assert.throws(()=>institutionRows([{...org,MARKET:"深市"}]));
  assert.throws(()=>institutionRows([{...org,SECUCODE:"600519.SZ"}]));
});

test("first backfill uses delayed release, then later discoveries must also pass the observation cutoff",()=>{
  const time=clock().toISOString();
  assert.equal(availableOn("margin",date,time,true),after);
  assert.equal(availableOn("flow",date,time,true),next);
  assert.equal(availableOn("billboard",date,time,false),after);
  assert.equal(availableOn("flow",date,next+"T17:14:59+08:00",false),next);
  assert.equal(availableOn("flow",date,next+"T17:15:00+08:00",false),after);
  const original=mergeCapital(null,[flow],options);
  const update=mergeCapital(original,[{...flow,value:.3},...institutionRows([org])],options);
  assert.deepEqual(update.rows.find(r=>r.kind==="flow"),original.rows[0]);
  const added=update.rows.find(r=>r.kind==="billboard");
  assert.equal(added.history,false);
  assert.equal(added.available,after);
  assert.equal(mergeCapital(null,[flow],{...options,backfill:false}).rows[0].available,after);
});

test("invalid dates, mislabeled securities, impossible shares and corrupt saved data are not accepted",()=>{
  const prior=mergeCapital(null,[flow],options);
  for (const bad of [{date:after},{date:"2026-12-19"},{kind:"invalid"},{symbol:"sz600519"},
    {symbol:"market"},{value:Infinity},{value:1.01}]) assert.throws(()=>mergeCapital(prior,[{...flow,...bad}],options));
  assert.throws(()=>mergeCapital(prior,[],{...options,asOf:date}));
  assert.throws(()=>mergeCapital({...prior,rows:[...prior.rows,...prior.rows]},[],options));
  prior.rows[0].available=date;
  assert.throws(()=>mergeCapital(prior,[],options));
});

async function temp(t) {
  const root=await mkdtemp(join(tmpdir(),"capital-feed-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {root,file:join(root,"capital-feed.json")};
}
async function request(input) {
  const url=new URL(input), q=url.searchParams;
  if (q.has("secid")) {
    const [market,code]=q.get("secid").split(".");
    const klines=[date+",100,0,0,20,80,5,0,0,1,4,10,0"];
    return Response.json({rc:0,data:{market:+market,code,klines}});
  }
  const data=q.get("reportName")==="RPTA_WEB_RZRQ_LSSH"?[sh,sz]:[org];
  return Response.json({success:true,result:{data,count:data.length,pages:1}});
}

test("a partial update keeps good observations while a complete outage never replaces the file",async t=>{
  const {root,file}=await temp(t);
  const initial=await collectCapital(root,{request,backfill:true,clock});
  assert.equal(initial.rows.length,CALIBRATION_UNIVERSE.length+2);
  assert.deepEqual(initial.warnings,[]);
  const updated=await collectCapital(root,{clock,request:async input=>{
    if (new URL(input).searchParams.get("reportName")==="RPTA_WEB_RZRQ_LSSH")
      return Response.json({success:true,result:{count:2,pages:1,data:[sh]}});
    return request(input);
  }});
  assert.deepEqual(updated.rows,initial.rows);
  assert.match(updated.warnings.join(""),/融资/);
  const saved=await readFile(file,"utf8");
  await assert.rejects(collectCapital(root,{clock,request:async()=>{throw Error("offline");}}));
  assert.equal(await readFile(file,"utf8"),saved);
  await writeFile(file,"corrupt");
  await assert.rejects(collectCapital(root,{request,backfill:true,clock}));
  assert.equal(await readFile(file,"utf8"),"corrupt");
});
