import {sigmoid, type Calendar, type Period, type Scored} from "./contest.ts";
import {chartLayers} from "./chart-layers.ts";

export const modelNames = ["基准","逻辑回归","浅树组合","紫微参照","八字参照","八字紫微＋奇门","个股组合"];
export const calendarNames = ["大运","流年","流月","流日"];
export const jointNames = ["中性截距","内部趋势与外部调整","中性内部趋势","中性外部调整"];
export const hourNames = ["巳时","午时","未时"];
export type Totals = {n:number;hits:number};
export type FirstCall = {ref:string;models:{p:number;weight:number}[];estimate?:number|null};
type Rule = "参与"|"观察"|"暂停"|"组合";
type Result = Totals & {p:number;weight:number;status:Rule;loss:number|null;recent:number;
  recentHits:number;bullish:number;correct:number;beta:number[];values:number[]};
type Amplitude = {magnitude:number|null;estimate:number|null;n:number;pooled:number;evaluated:number;mae:number|null};
export type Individual = {h:Period; date:string; ref:string; through:string|null;
  trained:number;usedCalls:number; models:Result[];amplitude?:Amplitude;layers?:ReturnType<typeof chartLayers>};
type Prediction = {p:number;weight:number;status:Rule;beta:number[];values:number[]};
type Example = Pick<Scored,"symbol"|"date"|"ref"|"target"|"up"|"scores"> & {move?:number|null};

const start=[0,1,1,1];
const sum=(values:number[])=>values.reduce((s,v)=>s+v,0);
const prior=[.25,.35,.40];
const windowSize=80;
const minimum=40;
// Experimental caps on the signed chart estimate, not on the realized move.
export const conflictCaps:Record<Period,number>={1:.005,3:.01,5:.015,month:.03,year:.08};

function factors(calendar:Calendar,date:string,symbol:string) {
  const day=calendar[date], firm=day?.companies[symbol];
  if(!firm||firm.length!==10) throw Error("缺少个股排盘 "+date+" "+symbol);
  if(hourNames.some(n=>!day.hours.some(k=>k.name===n&&Number.isFinite(k.score)&&Math.abs(k.score)<=100)))
    throw Error("时辰排盘值异常 "+date);
  const layers=chartLayers(day,symbol);
  const {b,z,strong,base,adjustment,combined}=layers;
  return {layers,strength:Math.abs(combined),refs:[sigmoid(z),sigmoid(b)],
    values:[[firm[3],firm[5],firm[7],firm[9]],[firm[2],firm[4],firm[6],firm[8]],
      strong?[0,combined,0,0]:[1,0,base,adjustment]]};
}

// A directional year gets only a positive scale on the combined signal. A
// separate intercept or slope on the market could otherwise reverse its sign.
// Neutral years can move in either direction with the shared market signal.
function learn(beta:number[],grad:number[],rate:number,control:boolean){
  for(let k=0;k<beta.length;k++) beta[k]+=rate*(grad[k]-.1*(beta[k]-start[k]));
  if(control)return;
  beta[0]=Math.max(-.1,Math.min(.1,beta[0]));
  beta[1]=Math.max(.2,Math.min(2,beta[1]));
  beta[2]=Math.max(.2,Math.min(2,beta[2]));
  beta[3]=Math.max(.65,Math.min(2,beta[3]));
}

// Fit |realized move| against the absolute combined chart strength. A
// positive slope keeps the amplitude ordering imposed by the annual layer.
const moments=()=>({n:0,x:0,y:0,xx:0,xy:0});
type Moments=ReturnType<typeof moments>;
function observe(m:Moments,x:number,y:number){
  m.n++;m.x+=x;m.y+=y;m.xx+=x*x;m.xy+=x*y;
}
function magnitude(m:Moments,x:number){
  if(!m.n)return 0;
  const mx=m.x/m.n,my=m.y/m.n;
  const ridge=(m.xy-m.x*my+12*.35*my)/(Math.max(0,m.xx-m.x*mx)+12);
  const slope=Math.max(.05*my,Math.min(.9*my,ridge));
  return my+slope*(x-mx);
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
  return {beta:start.slice(),track:modelNames.map(stats),through:null as string|null,trained:0,usedCalls:0,
    moves:moments(),evaluated:0,absoluteError:0};
}
type Issuer=ReturnType<typeof issuer>;

// Slots 3 and 4 are fixed reference curves. They are scored, never trained or
// allowed to vote. The single joint prediction remains trainable when paused.
function allocation(track:Stats[]){
  const diagnostics=track.slice(0,6).map(describe);
  if(diagnostics[0].recent<minimum)
    return [...prior,0,0,0].map((weight,i)=>({weight,status:(i<3?"参与":"观察") as Rule}));
  const loss=diagnostics.map(v=>v.loss!);
  const bestTech=Math.min(...loss.slice(0,3));
  const raw=loss.map((v,i)=>{
    if(i<3) return v>bestTech+.015?0:Math.exp(-75*(v-bestTech));
    if(i!==5)return 0;
    // Require an advantage over both the best technical candidate and 50:50.
    return v<=Math.min(.25,bestTech)-.003?Math.exp(-75*(v-bestTech)):0;
  });
  const tech=sum(raw.slice(0,3)), chart=sum(raw.slice(3));
  const share=Math.min(.2,chart/(tech+chart));
  return raw.map((v,i)=>({weight:i<3?(1-share)*v/tech:chart?share*v/chart:0,
    status:(i===3||i===4?"观察":v?"参与":"暂停") as Rule}));
}

function issue(row:Example, own:Issuer, shared:number[], calendar:Calendar|null, first?:FirstCall){
  const ref=first?.ref??row.ref;
  if(ref<=row.date) throw Error("参考日早于预测");
  const inputs=calendar ? factors(calendar,ref,row.symbol) : {layers:undefined,strength:0,refs:[],values:[[],[],[1,0,0,0]]};
  const mix=allocation(own.track);
  const personal=.65*own.trained/(own.trained+40);
  const beta=shared.map((v,k)=>v*(1-personal)+personal*own.beta[k]);
  const p=sigmoid(sum(beta.map((v,k)=>v*inputs.values[2][k])));
  const outputs:Prediction[]=mix.map(({weight,status},i)=>{
    if(i<3) return {p:row.scores[i],weight,status,beta:[],values:[]};
    return {weight,status,beta:i===5?beta:[],values:inputs.values[i-3],p:inputs.refs[i-3]??p};
  });
  outputs.push({p:sum(outputs.map(v=>v.weight*v.p)),weight:0,status:"组合",beta:[],values:[]});
  // Replay the immutable probabilities actually issued instead of replacing
  // them with recomputed probabilities when the daily input window rolls.
  if(first){
    if(first.models.length!==7||first.models[3].weight!==0||first.models[4].weight!==0||
      first.estimate!=null&&!Number.isFinite(first.estimate)) throw Error("留存分层模型异常");
    outputs.forEach((v,i)=>{v.p=first.models[i].p;v.weight=first.models[i].weight;});
  }
  if(outputs.some(v=>!(v.p>=0&&v.p<=1&&v.weight>=0&&v.weight<=1))) throw Error("个股模型异常");
  return {outputs,strength:inputs.strength,layers:inputs.layers};
}

type Pending={row:Example;outputs:Prediction[];live:boolean;evaluate:boolean;strength:number;estimate:number|null};
export function fitIndividual(history:Example[],latest:Example[],h:Period,calendar:Calendar,
    issued:Map<string,FirstCall>=new Map()){
  return fit(history,latest,h,calendar,issued);
}

// Same maturity queue, stock/global shrinkage and warm-up with the intercept
// only. Slots 3..5 report the same control. Never replay chart calls here.
export function fitIntercept(history:Example[],latest:Example[],h:Period){
  return fit(history,latest,h,null,new Map());
}

function fit(history:Example[],latest:Example[],h:Period,calendar:Calendar|null,
    issued:Map<string,FirstCall>){
  const groups=new Map<string,Example[]>(), owners=new Map<string,Issuer>();
  const shared=start.slice(), pooled=moments(), pending:Pending[][]=[];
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
      const meanGrad=start.map(()=>0);
      let count=0;
      for(const {row,outputs,live,evaluate,strength,estimate} of due){
        if(row.up===null) continue;
        const own=owners.get(row.symbol)!;
        const up=row.up;
        // Evaluate only after a separate stock-level warm-up. The full
        // resolved stream, including warm-up, still updates the coefficients.
        if(evaluate){
          outputs.forEach((v,i)=>update(own.track[i],v.p,up));
          log.push({symbol:row.symbol,date:row.date,target:row.target,up,probabilities:outputs.map(o=>o.p)});
        }
        const {p,values}=outputs[5];
        const grad=values.map(x=>(Number(up)-p)*x);
        learn(own.beta,grad,rate,!calendar);
        grad.forEach((v,k)=>{meanGrad[k]+=v;});
        const move=row.move;
        if(calendar&&move!=null){
          if(!Number.isFinite(move)||move< -1||up!==(move>0))throw Error("个股涨跌幅标签异常");
          if(evaluate&&estimate!==null){
            own.evaluated++;
            own.absoluteError+=Math.abs(estimate-move);
          }
          observe(own.moves,strength,Math.abs(move));
          observe(pooled,strength,Math.abs(move));
        }
        own.trained++;own.through=row.target;own.usedCalls+=Number(live);count++;
      }
      if(count) learn(shared,meanGrad.map(v=>v/count),rate,!calendar);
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
      const {outputs,strength,layers}=issue(row,own,shared,calendar,first);
      const personal=.65*own.moves.n/(own.moves.n+40);
      const fitted=pooled.n?(1-personal)*magnitude(pooled,strength)+personal*magnitude(own.moves,strength):null;
      // Retain the ordering across adverse market conditions even when the
      // fitted intercept alone is larger than the conflict cap.
      const size=fitted!==null&&layers?.conflict ?
        Math.min(fitted,conflictCaps[h])*Math.min(1,strength/.08) : fitted;
      const estimate=first?(first.estimate??null):size===null?null:Math.sign(outputs[5].p-.5)*size;
      if(date===latest[0]?.date) {
        if(row.up!==null||row.move!=null) throw Error("当期结果不能已知");
        snapshot[row.symbol]={h,date,ref:first?.ref??row.ref,through:own.through,trained:own.trained,usedCalls:own.usedCalls,layers,
          amplitude:{magnitude:size,estimate,n:own.moves.n,pooled:pooled.n,evaluated:own.evaluated,
            mae:own.evaluated?own.absoluteError/own.evaluated:null},
          models:outputs.map((v,i)=>({...v,...describe(own.track[i])}))};
      }
      return {row,outputs,live:!!first,strength,estimate,evaluate:own.trained>=(h==="year"?2:h==="month"?12:20)};
    }));
  }
  return {snapshot,log};
}
