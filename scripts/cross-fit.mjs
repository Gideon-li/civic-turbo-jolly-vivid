import {execFile} from "node:child_process";
import {createHash,randomUUID} from "node:crypto";
import {readFile,writeFile,unlink,rename,mkdir,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {dailyPanel} from "../src/lib/research/contest-panel.ts";
import {crossFeatures,crossColumns} from "../src/lib/research/cross-features.ts";
import {capitalFeatures} from "../src/lib/research/capital-features.ts";
import {intelFeatures} from "../src/lib/research/intel-features.ts";
import {recordCross,loadCross} from "./cross-journal.mjs";

// Keep the original standalone chart trials and the new layered forecasts
// in disjoint cohorts. Input prices and the technical model cache are shared.
import {chartRoot as layeredRoot} from "./research-journal.mjs";
export {layeredRoot};

export async function crossInputs(root, publish, capture) {
  if (publish && capture) throw Error("首发与公开回测必须分开");
  const read=async name=>JSON.parse(await readFile(join(root,name),"utf8"));
  const cache=publish?join(root,"fixed"):root;
  await mkdir(cache,{recursive:true});
  const fixed=publish?JSON.parse(await readFile("src/lib/research/boost-snapshot.json","utf8")).asOf:null;
  const file=fixed?"days-"+fixed+".json":(await readdir(root)).filter(f=>/^days-\d{4}-\d\d-\d\d\.json$/.test(f)).sort().at(-1);
  const days=await read(file),asOf=days.sh000300.asOf;
  if(file!=="days-"+asOf+".json"||days.sh000300.stale) throw Error("选股基准行情不完整");
  if(capture){
    recordCross(root,[],days);
    recordCross(layeredRoot(root),[],days);
  }
  const calls=publish?null:loadCross(layeredRoot(root));
  const bars=new Map(Object.entries(days).map(([s,v])=>[s,v.bars]));
  const closed=await read("closed.json").catch(e=>{if(e.code==="ENOENT")return [];throw e;});
  const panel=dailyPanel(bars,closed);
  const feeds={};
  for(const kind of ["policy","news","ann"])feeds[kind]=(await read("intel-"+kind+".json")).events;
  const {factors,coverage}=intelFeatures(panel.get(1),feeds);
  const archive=await read("capital-feed.json");
  const events=archive.rows.filter(e=>e.available<=asOf);
  if(archive.asOf<asOf||["flow","billboard","margin"].some(k=>!events.some(e=>e.kind===k)))
    throw Error("资金档案缺失");
  const capital=capitalFeatures(panel.get(1),bars,events),calendar=await read("charts.json");
  const sections=[1,3,5].map(h=>{
    const rows=crossFeatures(panel.get(h),bars,capital,factors,calendar);
    const issued=calls?.get(h);
    for(const day of rows) for(const row of day) {
      const locked=issued?.get(row.date+"/"+row.symbol);
      if(locked)row.excess=locked.target===row.target?locked.excess??null:null;
    }
    return {h,rows};
  });
  const origins={intel:coverage.byKind,capital:events.length,observed:events.filter(e=>!e.history).length,
    flowStart:events.filter(e=>e.kind==="flow").map(e=>e.date).sort()[0]};
  return {days,asOf,bars,panel,cache,calls,sections,origins,factors,closed};
}

export async function fitCross(cache,sections,force=false){
  const worker=resolve("scripts/cross_train.py");
  const matrix=JSON.stringify({version:"C1",widths:crossColumns.map(cols=>cols.length),
    periods:sections.map(({h,rows})=>({h,rows:rows.flat().map(r=>[r.date,r.target,r.excess,...r.groups.flat()])}))});
  const key=createHash("sha256").update(matrix);
  for(const file of [worker,"scripts/boost_train.py","scripts/boost-requirements.txt"])key.update(await readFile(file));
  const digest=key.digest("hex"),path=join(cache,"cross-cache.json");
  if(!force){
    const prior=await readFile(path,"utf8").catch(e=>{if(e.code!=="ENOENT")throw e;});
    if(prior){
      const saved=JSON.parse(prior);
      if(saved.digest===digest)return saved.result;
    }
  }
  const python=process.env.BOOST_PYTHON||resolve(".local/boost-env",process.platform==="win32"?"Scripts/python.exe":"bin/python");
  const prefix=join(cache,"cross-"+randomUUID()),input=prefix+".in",output=prefix+".out",tmp=prefix+".tmp";
  try{
    await writeFile(input,matrix,{flag:"wx",mode:0o600});
    await promisify(execFile)(python,["-B",worker,input,output],{windowsHide:true,timeout:900000,
      env:{...process.env,OPENBLAS_NUM_THREADS:"1",MKL_NUM_THREADS:"1"}});
    const result=JSON.parse(await readFile(output,"utf8"));
    if(result.version!=="C1"||result.periods.length!==3)throw Error("独立模型训练输出无效");
    await writeFile(tmp,JSON.stringify({digest,result}),{flag:"wx",mode:0o600});
    await rename(tmp,path);
    return result;
  }finally{
    for(const file of [input,output,tmp])await unlink(file).catch(e=>{if(e.code!=="ENOENT")throw e;});
  }
}
