import {chartLayers,protectDirection} from "./chart-layers.ts";

export type Period = 1 | 3 | 5 | "month" | "year";
export const periods: Period[] = [1,3,5,"month","year"];
export const names = ["基准","逻辑回归","浅树组合","动态组合","动态 + 紫微八字","动态 + 分层排盘","动态 + 分层交互"];
export const version = "A1";
export type ChartDay = {
  market:number; companies:Record<string,number[]>;
  hours:{name:string;pillar:string;score:number;minutes:number}[];
};
export type Calendar = Record<string,ChartDay>;
export type Point = {
  symbol:string; board:string; regime:string; t:number; date:string;
  target:string; ref:string; up:boolean|null; move?:number|null; baseline:number; x:number[];
};
export type Scored = Point & {scores:number[]; mix:number[]; factors:number[]};
export const sigmoid=(v:number)=>1/(1+Math.exp(-v));
const logit=(p:number)=>Math.log(p/(1-p));
const sum=(x:number[])=>x.reduce((a,b)=>a+b,0);
const dot=(x:number[],y:number[])=>x.reduce((a,b,i)=>a+b*y[i],0);

export function signals(day:ChartDay, symbol:string) {
  const {b,z,strong,base,combined}=chartLayers(day,symbol);
  return [protectDirection(b,strong),protectDirection(z,strong),combined,combined*Math.abs(base)];
}

// Four depth-two trees with fixed splits, decayed leaf frequencies and a
// symmetric prior. The cuts are fixed before validation, never fit on test data.
function leaves(x:number[]) {
  return [[1,2],[3,4],[2,5],[6,7]].map(([a,b],i)=>4*i+2*Number(x[a]>0)+Number(x[b]>0));
}
function expert() {
  const beta=Array<number>(8).fill(0);
  const bins=Array.from({length:16},()=>[0,0]);
  let count=0;
  const losses=[0,0,0];
  return {
    score(x:number[]){
      const tree=sum(leaves(x).map(i=>(bins[i][1]+15)/(bins[i][0]+30)))/4;
      return {linear:sigmoid(dot(beta,x)),tree,loss:losses.map(v=>v/(count+8)),count};
    },
    fit(group:Scored[],rate:number){
      const grad=beta.map(()=>0), loss=[0,0,0];
      for(const bin of bins){ bin[0]*=.98; bin[1]*=.98; }
      for(const {x,up,scores} of group){
        const y=Number(up),err=y-sigmoid(dot(beta,x));
        for(let i=0;i<beta.length;i++) grad[i]+=err*x[i];
        for(const i of leaves(x)) {bins[i][0]++;bins[i][1]+=y;}
        for(let i=0;i<3;i++) loss[i]+=(scores[i]-y)**2;
      }
      for(let i=0;i<beta.length;i++) beta[i]+=rate*(grad[i]/group.length-.08*beta[i]);
      for(let i=0;i<3;i++) losses[i]=losses[i]*.98+loss[i]/group.length;
      count=count*.98+1;
    }
  };
}

function learner(h:Period){
  const all=expert(), groups=new Map<string, ReturnType<typeof expert>>();
  const get=(key:string)=>{
    if(!groups.has(key)) groups.set(key,expert());
    return groups.get(key)!;
  };
  const rate=typeof h==="number"?.18/Math.sqrt(h):.24;
  // Each ablation learns on the issued technical residual. The middle mask
  // sees only the company-conditioned composite, never the market score.
  const masks=[[1,1,0,0],[0,0,1,0],[0,0,1,1]];
  const coef=masks.map(m=>m.map(()=>0));
  let samples=0,through="",dates=0;
  function predict(p:Point,factors:number[]):Scored{
    const {x,board,regime,baseline}=p;
    if(x.length!==8||x.some(a=>!Number.isFinite(a))||!(baseline>0&&baseline<1)) throw Error("模型输入异常");
    const global=all.score(x), sector=get(board).score(x), state=get(regime).score(x);
    const a=.3*sector.count/(sector.count+6), b=.3*state.count/(state.count+6);
    const pool=(v:number,s:number,r:number)=>(1-a-b)*v+a*s+b*r;
    const candidates=[baseline,pool(global.linear,sector.linear,state.linear),pool(global.tree,sector.tree,state.tree)];
    const losses=global.loss.map((l,i)=>pool(l,sector.loss[i],state.loss[i]));
    const raw=losses.map(v=>Math.exp(-80*(v-Math.min(...losses))));
    const mix=raw.map(v=>.05+.85*v/sum(raw));
    const tech=dot(candidates,mix);
    const scores=[...candidates,tech,...coef.map(w=>sigmoid(logit(tech)+dot(w,factors)))];
    return {...p,scores,mix,factors};
  }
  function train(rows:Scored[],asOf:string) {
    const group=rows.filter(p=>p.up!==null);
    if(!group.length) return;
    const target=group[0].target;
    if(!target||target>asOf||target<=through||group.some(r=>r.date>=target||r.target!==target)) throw Error("结算日期异常");
    const byGroup=new Map<string,Scored[]>();
    for(const r of group){
      for(const k of [r.board,r.regime]) {
        if(!byGroup.has(k)) byGroup.set(k,[]);
        byGroup.get(k)!.push(r);
      }
    }
    all.fit(group,rate);
    for(const [k,list] of byGroup) get(k).fit(list,rate);
    coef.forEach((w,j)=>{
      const grad=[0,0,0,0];
      for(const r of group) {
        const diff=Number(r.up)-sigmoid(logit(r.scores[3])+dot(w,r.factors));
        r.factors.forEach((x,i)=>grad[i]+=diff*x);
      }
      // Evidence against the chart can suppress a leg, never invert it.
      for(let i=0;i<4;i++) w[i]=Math.max(0,w[i]+2*rate*masks[j][i]*(grad[i]/group.length-.04*w[i]));
    });
    through=target; samples+=group.length; dates++;
  }
  return {predict,train,weights(){
    const [bazi,ziwei]=coef[0];
    const [,,market,interaction]=coef[2];
    return {bazi,ziwei,market,interaction,samples,through,dates};
  }};
}

// A null calendar explicitly requests the three technical scores and their
// dynamic benchmark only. Their training is independent of the chart residuals.
export function compete(batches:Point[][],h:Period,calendar:Calendar|null) {
  const model=learner(h);
  const warmup=h==="year"?5:h==="month"?24:60;
  const history:Scored[]=[], waiting:{rows:Scored[];evaluate:boolean}[]=[];
  let latest:Scored[]=[], last="", due="";
  for(const batch of batches){
    if(!batch.length) continue;
    const {date,target,ref}=batch[0];
    if(date<=last||ref<=date||target<=date||target<=due||batch.some(p=>p.date!==date||p.target!==target||p.ref!==ref))
      throw Error("输入日期必须递增且同批次对齐");
    while(waiting.length&&waiting[0].rows[0].target<=date) {
      const past=waiting.shift()!;
      if(past.evaluate) history.push(...past.rows);
      model.train(past.rows,date);
    }
    last=date; due=target;
    latest=batch.map(r=>model.predict(r,calendar===null?[0,0,0,0]:signals(calendar[ref],r.symbol)));
    waiting.push({rows:latest,evaluate:model.weights().dates>=warmup});
  }
  return {history,latest,weights:model.weights()};
}
