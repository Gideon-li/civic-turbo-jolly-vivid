import assert from "node:assert/strict";
import test from "node:test";
import { chartLayers } from "./chart-layers.ts";
import type { ChartDay } from "./contest.ts";

const day=(data:number[],market=0):ChartDay=>({companies:{aa:data},market,hours:[]});
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-12,a+" vs "+b);

test("paired layers supersede old equal-weight composites and meaningful zeroes are retained",()=>{
  for(const [i,weight] of [.2,.55,.15,.1].entries()){
    const data=[1,-1,...Array(8).fill(0)];
    data[i*2+2]=1;
    data[i*2+3]=-.5;
    const layers=chartLayers(day(data),"aa");
    near(layers.b,weight);
    near(layers.z,-weight/2);
    near(layers.base,i===1 ? .15 : weight/4);
    assert.equal(layers.strong,i===1?1:0);
    assert.equal(layers.annual,i===1 ? .25 : 0);
    assert.equal(layers.adjustment,0);
    assert.equal(layers.annualB,i===1?1:0);
    assert.equal(layers.annualZ,i===1?-.5:0);
  }
  assert.deepEqual(chartLayers(day([.4,.6]),"aa"),{
    b:.4,z:.6,annualB:.4,annualZ:.6,annual:.5,strong:1,base:.5,q:0,conflict:false,
    adjustment:0,combined:.5,
  });
});

test("a single market signal can strengthen, constrain or reverse different company trends",()=>{
  const board:ChartDay={market:-.7,hours:[],companies:{
    // An opposing Ziwei sign does not void the positive mean annual trend.
    a:[0,0,.5,.3,.9,-.3,.6,.2,.3,.1],
    b:[0,0,.5,.3,-.9,.3,.6,.2,.3,.1],
    c:[0,0,.5,.3,.9,-.9,.6,.2,.3,.1],
  }};
  const [a,b,c]=["a","b","c"].map(s=>chartLayers(board,s));
  assert.ok([a,b,c].every(v=>v.q===board.market));
  assert.deepEqual([a,b,c].map(v=>v.strong),[1,-1,0]);
  assert.deepEqual([a,b,c].map(v=>v.conflict),[true,false,false]);
  assert.ok(a.base>.15&&a.combined>0&&a.combined<=.08);
  assert.ok(b.combined<b.base&&b.base<0);
  assert.ok(c.base>0&&c.combined<0);
  const reversed=chartLayers({...board,market:.7},"a");
  assert.equal(reversed.base,a.base);
  assert.ok(reversed.combined>reversed.base);
});

test("the annual mean fixes direction outside the neutral band and contrary markets cap strength",()=>{
  for(const d of [-1,1]){
    const contrary=day([0,0,-1,-1,.2,0,-1,-1,-1,-1].map(x=>x*d),-d);
    const weak=chartLayers(contrary,"aa"),strong=chartLayers(contrary,"aa",d);
    assert.equal(weak.strong,d);
    near(weak.base,.15*d);
    near(weak.combined,.075*.2*d);
    near(strong.combined,.15*1.6*d);
    assert.ok(chartLayers(contrary,"aa",-.2*d).combined*d>weak.combined*d);
    const neutral=chartLayers(day([.299,-.25],d),"aa");
    assert.equal(neutral.strong,0);
    assert.ok(neutral.combined*d>0);
    near(neutral.adjustment,.5*d);
    const capped=chartLayers(day([d,d],d),"aa");
    near(capped.combined,d);
    near(capped.adjustment,0);
  }
});

test("incomplete or invalid tuples and out-of-range market scores are not tradable",()=>{
  const sparse=Array(10).fill(.5);
  delete sparse[7];
  for(const data of [[],[1],[.4,.5,.6],Array(9).fill(0),Array(11).fill(0),sparse,[NaN,0],[1.0001,-1]]){
    assert.throws(()=>chartLayers(day(data),"aa"),/排盘/);
  }
  for(const q of [1.01,-1.001,NaN,Infinity])assert.throws(()=>chartLayers(day([0,0]),"aa",q),/排盘/);
  assert.throws(()=>chartLayers(day([0,0]),"missing"),/排盘/);
});
