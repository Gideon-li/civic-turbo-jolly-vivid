import {sigmoid, type Calendar, type Period, type Scored} from "./contest.ts";

export const modelNames = ["基准","逻辑回归","浅树组合","紫微斗数","八字","奇门遁甲","个股组合"];
export const calendarNames = ["大运","流年","流月","流日"];
export const hourNames = ["巳时","午时","未时"];
export type Totals = {n:number;hits:number};
export type FirstCall = {ref:string;models:{p:number;weight:number}[]};
type Rule = "参与"|"观察"|"暂停"|"组合";
type Result = Totals & {p:number;weight:number;status:Rule;loss:number|null;recent:number;
  recentHits:number;bullish:number;correct:number;beta:number[];values:number[]};
export type Individual = {h:Period; date:string; ref:string; through:string|null;
  trained:number;usedCalls:number; models:Result[]};
type Prediction = {p:number;weight:number;status:Rule;beta:number[];values:number[]};
type Example = Pick<Scored,"symbol"|"date"|"ref"|"target"|"up"|"scores">;

const zero=()=>Array<number>(5).fill(0);
const matrix=()=>[zero(),zero(),zero()];
const sum=(values:number[])=>values.reduce((s,v)=>s+v,0);
const prior=[.25,.35,.40];
const windowSize=80;
const minimum=40;

function factors(calendar:Calendar,date:string,symbol:string) {
  const day=calendar[date], firm=day?.companies[symbol];
  if(!firm||firm.length!==10) throw Error("缺少个股排盘 "+date+" "+symbol);
  const [bazi,ziwei]=firm;
  const rows=[
    [1,firm[3],firm[5],firm[7],firm[9]],
    [1,firm[2],firm[4],firm[6],firm[8]],
    [1,...hourNames.map(n=>(day.hours.find(k=>k.name===n)?.score??NaN)/100),day.market*(bazi+ziwei)/2],
  ];
  if(rows.some(row=>row.some(v=>!Number.isFinite(v)||Math.abs(v)>1))) throw Error("排盘值异常 "+date);
  return rows;
}

function stats(){
  return {n:0,hits:0,bullish:0,correct:0,window:[] as {hit:boolean;loss:number}[]};
}
type Stats=ReturnType<typeof stats>;
function update(s:Stats,p:number,up:boolean){
  const hit=(p>=.5)===up;
  s.n++;s.hits+=Number(hit);
  s.bullish+=Number(p>=.5);s.correct+=Number(p>=.5&&up);
  s.window.push({hit,loss:(p-Number(up))**2});
  if(s.window.length>windowSize) s.window.shift();
}
function describe(s:Stats){
  const {window,...fields}=s;
  return {...fields,recent:window.length,recentHits:window.filter(x=>x.hit).length,
    loss:window.length?sum(window.map(x=>x.loss))/window.length:null};
}
function issuer(){
  return {beta:matrix(), track:modelNames.map(stats),through:null as string|null,trained:0,usedCalls:0};
}
type Issuer=ReturnType<typeof issuer>;

// Eligibility influences the blend only. Every forecaster always emits a
// probability and receives its own feedback, including during suspension.
function allocation(track:Stats[]){
  const diagnostics=track.slice(0,6).map(describe);
  if(diagnostics[0].recent<minimum)
    return [...prior,0,0,0].map((weight,i)=>({weight,status:(i<3?"参与":"观察") as Rule}));
  const loss=diagnostics.map(v=>v.loss!);
  const bestTech=Math.min(...loss.slice(0,3));
  const raw=loss.map((v,i)=>{
    if(i<3) return v>bestTech+.015?0:Math.exp(-75*(v-bestTech));
    // Require an advantage over both the best technical candidate and 50:50.
    return v<=Math.min(.25,bestTech)-.003?Math.exp(-75*(v-bestTech)):0;
  });
  const tech=sum(raw.slice(0,3)), chart=sum(raw.slice(3));
  const share=Math.min(.2,chart/(tech+chart));
  return raw.map((v,i)=>({weight:i<3?(1-share)*v/tech:chart?share*v/chart:0,
    status:(v?"参与":"暂停") as Rule}));
}

function issue(row:Example, own:Issuer, shared:number[][], calendar:Calendar|null, first?:FirstCall){
  const ref=first?.ref??row.ref;
  if(ref<=row.date) throw Error("参考日早于预测");
  const inputs=calendar ? factors(calendar,ref,row.symbol) : matrix().map(() => [1,0,0,0,0]);
  const mix=allocation(own.track);
  const personal=.65*own.trained/(own.trained+40);
  const outputs:Prediction[]=mix.map(({weight,status},i)=>{
    if(i<3) return {p:row.scores[i],weight,status,beta:[],values:[]};
    const values=inputs[i-3];
    const beta=shared[i-3].map((v,k)=>v*(1-personal)+personal*own.beta[i-3][k]);
    return {weight,status,beta,values,p:sigmoid(sum(beta.map((v,j)=>v*values[j])))};
  });
  outputs.push({p:sum(outputs.map(v=>v.weight*v.p)),weight:0,status:"组合",beta:[],values:[]});
  // Replay the immutable probabilities actually issued instead of replacing
  // them with recomputed probabilities when the daily input window rolls.
  if(first){
    if(first.models.length!==7) throw Error("留存模型数量异常");
    outputs.forEach((v,i)=>{v.p=first.models[i].p;v.weight=first.models[i].weight;});
  }
  if(outputs.some(v=>!(v.p>=0&&v.p<=1&&v.weight>=0&&v.weight<=1))) throw Error("个股模型异常");
  return outputs;
}

type Pending={row:Example;outputs:Prediction[];live:boolean;evaluate:boolean};
export function fitIndividual(history:Example[],latest:Example[],h:Period,calendar:Calendar,
    issued:Map<string,FirstCall>=new Map()){
  return fit(history,latest,h,calendar,issued);
}

// Same maturity queue, stock/global shrinkage and warm-up as R1, with the
// intercept only. Never replay R1 chart probabilities into this control.
// Only the standalone legs 3..5 of this replay are intercept-only (identical).
export function fitIntercept(history:Example[],latest:Example[],h:Period){
  return fit(history,latest,h,null,new Map());
}

function fit(history:Example[],latest:Example[],h:Period,calendar:Calendar|null,
    issued:Map<string,FirstCall>){
  const groups=new Map<string,Example[]>(), owners=new Map<string,Issuer>();
  const shared=matrix(), pending:Pending[][]=[];
  const rate=typeof h==="number"?.15/Math.sqrt(h):.18;
  for(const r of [...history,...latest]){
    if(!groups.has(r.date)) groups.set(r.date,[]);
    groups.get(r.date)!.push(r);
  }
  const snapshot:Record<string,Individual>={};
  const log:{symbol:string;date:string;target:string;up:boolean;probabilities:number[]}[]=[];
  let lastTarget="";
  for(const date of [...groups.keys()].sort()){
    while(pending.length&&pending[0][0].row.target<=date){
      const due=pending.shift()!;
      const meanGrad=matrix();
      let count=0;
      for(const {row,outputs,live,evaluate} of due){
        if(row.up===null) continue;
        const own=owners.get(row.symbol)!;
        const up=row.up;
        // Evaluate only after a separate stock-level warm-up. The full
        // resolved stream, including warm-up, still updates the coefficients.
        if(evaluate){
          outputs.forEach((v,i)=>update(own.track[i],v.p,up));
          log.push({symbol:row.symbol,date:row.date,target:row.target,up,probabilities:outputs.map(o=>o.p)});
        }
        for(let i=0;i<3;i++){
          const {p,values}=outputs[i+3];
          const error=Number(up)-p;
          values.forEach((x,k)=>{
            const grad=error*x;
            const weights=own.beta[i];
            weights[k]+=rate*(grad-.1*weights[k]);
            meanGrad[i][k]+=grad;
          });
        }
        own.trained++;own.through=row.target;own.usedCalls+=Number(live);count++;
      }
      if(count) shared.forEach((weights,i)=>weights.forEach((v,k)=>{
        weights[k]+=rate*(meanGrad[i][k]/count-.1*v);
      }));
    }
    const batch=groups.get(date)!;
    const target=batch[0].target;
    if(target<=date||target<=lastTarget||batch.some(r=>r.target!==target)||
      new Set(batch.map(r=>r.symbol)).size!==batch.length) throw Error("个股训练日期或股票重复");
    lastTarget=target;
    pending.push(batch.map(row=>{
      if(!owners.has(row.symbol)) owners.set(row.symbol,issuer());
      const own=owners.get(row.symbol)!;
      const first=row.up===null?undefined:issued.get(row.date+"/"+row.symbol);
      const outputs=issue(row,own,shared,calendar,first);
      if(date===latest[0]?.date) {
        if(row.up!==null) throw Error("当期结果不能已知");
        snapshot[row.symbol]={h,date,ref:first?.ref??row.ref,through:own.through,trained:own.trained,usedCalls:own.usedCalls,
          models:outputs.map((v,i)=>({...v,...describe(own.track[i])}))};
      }
      return {row,outputs,live:!!first,evaluate:own.trained>=(h==="year"?2:h==="month"?12:20)};
    }));
  }
  return {snapshot,log};
}
