import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {atomicRename} from './atomic-rename.js';

const fields=['requested','completed','succeeded','failed','unknown','inFlight','retries','repairs','modelDurationMs'];
const counts=()=>Object.fromEntries(fields.map(key=>[key,0]));
const empty=(measurement='known')=>({...counts(),measurement,stages:{}});
const add=(target,source)=>{for(const key of fields)target[key]+=source[key]??0;};
export function combineMeasurements(values){
 const result=empty(values.every(value=>value.measurement==='known')?'known':'unknown');
 for(const value of values){add(result,value);for(const [stage,stats] of Object.entries(value.stages??{}))add(result.stages[stage]??=counts(),stats);}return result;
}

// 开始与结束分别落盘；未完成请求在服务重启后只能标未知，不能当成功或失败。
export function createModelMeasurement({stateDirectory}={}){
 const file=stateDirectory&&path.join(stateDirectory,'model-measurement.json');let data={schemaVersion:1,global:empty(),batches:{}},loaded=false,loading,queue=Promise.resolve();
 async function persist(){if(!file)return;await mkdir(path.dirname(file),{recursive:true});const temporary=`${file}.${randomUUID()}.tmp`;await writeFile(temporary,JSON.stringify(data),{flag:'wx'});await atomicRename(temporary,file);}
 async function initialize(){if(loaded)return;if(!loading)loading=(async()=>{
  if(file)try{data=JSON.parse(await readFile(file,'utf8'));if(data.schemaVersion!==1||!data.global||!data.batches)throw new Error('模型计量记录格式无效');}catch(error){if(error.code!=='ENOENT')throw error;}
  let interrupted=false;for(const value of [data.global,...Object.values(data.batches)])for(const count of [value,...Object.values(value.stages)])if(count.inFlight){count.unknown+=count.inFlight;count.inFlight=0;interrupted=true;}
  if(interrupted)await persist();loaded=true;
 })();await loading;}
 const mutate=fn=>{const next=queue.then(async()=>{await initialize();const before=structuredClone(data);try{const result=fn();await persist();return result;}catch(error){data=before;throw error;}});queue=next.catch(()=>{});return next;};
 return {
  initialize,
  snapshot:batchId=>structuredClone(batchId?data.batches[batchId]??empty('unknown'):data.global),
  register:batchId=>mutate(()=>{data.batches[batchId]??=empty();}),
  async start(batchId,request,attempt){return mutate(()=>{
   const stage=request.stage??'unspecified',retry=attempt>1||request.retry===true,repair=!!request.evidenceRequirement;
   const scopes=[data.global,...(batchId?[data.batches[batchId]??=empty('unknown')]:[])];
   for(const value of scopes)for(const count of [value,value.stages[stage]??=counts()]){count.requested++;count.inFlight++;if(retry)count.retries++;if(repair)count.repairs++;}return {batchId,stage,retry,repair};
  });},
  cancel:({batchId,stage,retry,repair})=>mutate(()=>{for(const value of [data.global,...(batchId?[data.batches[batchId]]:[])])for(const count of [value,value.stages[stage]]){count.requested--;count.inFlight--;if(retry)count.retries--;if(repair)count.repairs--;}}),
  finish:({batchId,stage},success,duration)=>mutate(()=>{for(const value of [data.global,...(batchId?[data.batches[batchId]]:[])])for(const count of [value,value.stages[stage]]){count.inFlight--;count.completed++;count[success?'succeeded':'failed']++;count.modelDurationMs+=duration;}}),
 };
}
