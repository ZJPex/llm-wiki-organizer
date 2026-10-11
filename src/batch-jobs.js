import {batchFail} from './batch-store.js';

// 内存只保存活跃执行权；持久化状态在重启后永远不会自行启动模型。
export const jobOwner=Symbol('后台分析执行权');
const jobs=new Map(),libraries=new Map();
export function discardAnalysisSource(batch,sourceId){
 const job=jobs.get(batch.batchId);if(!job)return;
 job.sourceEpochs??=new Map();job.sourceEpochs.set(sourceId,(job.sourceEpochs.get(sourceId)??0)+1);
 job.sourceIds=(job.sourceIds??batch.sources.map(source=>source.sourceId)).filter(id=>id!==sourceId);if(batch.flow.analysisJob)batch.flow.analysisJob.sourceIds=job.sourceIds;job.wake?.();
}
export function analysisJobView(batch){
 const live=jobs.get(batch.batchId),saved=batch.flow.analysisJob;
 let status=live?.status??saved?.status??'idle';
 if(!live&&['running','pausing'].includes(status))status='interrupted';
 const uncertain=(batch.sources??[]).filter(source=>source.progress?.status==='running').map(source=>source.sourceId);
 return {status,boundary:'model-request',sourceIds:live?live.sourceIds??null:saved?.sourceIds??null,allowedActions:status==='running'?['pauseAnalysis']:status==='pausing'?[]:status==='idle'?['startAnalysis']:status==='complete'?['startAnalysis']:['continueAnalysis'],
  ...(status==='interrupted'&&(uncertain.length||batch.flow.classificationCurrent?.status==='running'||batch.flow.analysisCurrent?.status==='running')?{uncertainSourceId:uncertain[0]??(batch.flow.classificationCurrent?.status==='running'?batch.flow.classificationCurrent:batch.flow.analysisCurrent).sourceId,uncertainSourceIds:uncertain}:{}),
  ...(saved?.error?{error:saved.error}:{})};
}
export function assertAnalysisAccess(batch,input){
 const owner=libraries.get(batch.libraryPath.toLowerCase());
 if(owner&&input[jobOwner]!==owner)batchFail('BATCH_BUSY','该知识库正在后台分析，请先暂停并等待当前材料完成');
}
export function assertAnalysisReviewAccess(batch,sourceIds){
 const owner=libraries.get(batch.libraryPath.toLowerCase());
 if(!owner)return;
 if(batch.mode!=='inbox'||sourceIds.some(id=>{const source=batch.sources.find(item=>item.sourceId===id);return !source||source.progress?.status==='running'||!source.analysis||!source.classification;}))batchFail('BATCH_BUSY','只允许保存已完成材料的审核');
}
export function createBatchJobs({store,view,step,classify,processSource,proposeTree,checkIdle,prepare,prepareAppend,transaction}){
 async function save(job,status,error){
  return transaction(job.batchId,record=>{record.flow.analysisJob={status,sourceIds:job.sourceIds??null,...(error?{error:{code:error.code??'ANALYSIS_FAILED',message:error.message,attempts:error.attempts,scope:error.shared?'model':'article'}}:{})};return record;});
 }
 async function run(job){
  try{
   let finalStatus='complete';
   const running=new Map(),attempted=new Set(),failures=new Map();
   await prepare(job);
   while(job.status!=='pausing'||running.size){
    const batch=await store.get(job.batchId);
    const before=view(batch),analyzing=before.analysisProgress.remaining>0;
    if(batch.mode==='inbox'&&processSource){
     // 每次追加或任一材料结束都重新检查，不等待长文所在整轮结束。
     const signal=new Promise(resolve=>job.wake=resolve);
     if(job.status!=='pausing')for(const source of batch.sources){
      const version=JSON.stringify([source.sourceId,source.hash,source.currentPath,source.reviewVersion??0]);
      if(running.has(source.sourceId)||attempted.has(version)||(job.sourceIds&&!job.sourceIds.includes(source.sourceId)))continue;
      if(!(['pending','analysis-failed','needs-analysis'].includes(source.status)||(source.status==='blocked'&&!source.analysis)||(['analyzed','named','classification-failed'].includes(source.status)&&source.analysis&&!source.analysis.uncertain)))continue;
      attempted.add(version);
      const pending=processSource(job,source.sourceId,!!source.analysis&&!['pending','needs-analysis','analysis-failed'].includes(source.status)).then(()=>failures.delete(source.sourceId),error=>{if(error.code!=='ANALYSIS_PAUSED')failures.set(source.sourceId,error);}).finally(()=>{running.delete(source.sourceId);job.wake?.();});
      running.set(source.sourceId,pending);
     }
     if(running.size){await signal;continue;}
     job.error=[...failures].find(([id])=>(!job.sourceIds||job.sourceIds.includes(id))&&batch.sources.find(source=>source.sourceId===id)?.status.endsWith('failed'))?.[1];
     finalStatus=job.error?'failed':before.analysisProgress.remaining||before.classificationProgress.remaining?'partial':'complete';
     break;
    }
    if(!analyzing&&!(batch.mode==='inbox'&&before.classificationProgress.remaining)){
     if(batch.mode==='restructure'&&(!batch.flow.tree||batch.flow.tree.status==='stale')&&batch.sources.some(source=>source.analysis?.analysis&&!source.analysis.analysis.uncertain&&!['skipped','blocked'].includes(source.status)))await proposeTree({batchId:batch.batchId,revision:batch.revision,action:'propose',[jobOwner]:job});
     break;
    }
    const next=await (analyzing?step:classify)({batchId:job.batchId,revision:batch.revision,limit:1,stopOnFailure:true,[jobOwner]:job});
    const progress=analyzing?'analysisProgress':'classificationProgress';
    if(next[progress].remaining>=before[progress].remaining)batchFail('ANALYSIS_STALLED','分析未取得进展，请检查当前材料后继续');
   }
   if(job.status==='pausing')finalStatus='paused';
   job.closing=true;
   await save(job,finalStatus,job.error);
  }catch(error){job.closing=true;await save(job,error.code==='ANALYSIS_PAUSED'?'paused':'failed',error.code==='ANALYSIS_PAUSED'?undefined:error).catch(()=>{});}
  finally{jobs.delete(job.batchId);if(libraries.get(job.libraryKey)===job)libraries.delete(job.libraryKey);job.finish?.();}
 }
 async function startAnalysis(input){
  let batch=await store.get(input.batchId);
  if(input.sourceIds!==undefined&&(batch.mode!=='inbox'||!Array.isArray(input.sourceIds)||!input.sourceIds.length||new Set(input.sourceIds).size!==input.sourceIds.length||input.sourceIds.some(id=>!batch.sources.some(source=>source.sourceId===id))))batchFail('INVALID_SELECTION','恢复范围必须是本批次明确选择的收件箱文件');
  const live=jobs.get(batch.batchId);
  if(live){
   if(live.closing){await live.done;return startAnalysis(input);}
   if(live.status==='pausing')batchFail('BATCH_BUSY','当前知识库正在安全暂停，请等待后手动继续');
   await prepareAppend?.(live,input.sourceIds);
   if(input.sourceIds&&live.sourceIds)live.sourceIds=[...new Set([...live.sourceIds,...input.sourceIds])];
   else if(!input.sourceIds)live.sourceIds=null;
   batch=await save(live,'running');live.wake?.();return view(batch);
  }
  checkIdle(batch);assertAnalysisAccess(batch,input);
  const job={batchId:batch.batchId,libraryKey:batch.libraryPath.toLowerCase(),status:'running',sourceIds:input.sourceIds??null};
  job.done=new Promise(resolve=>job.finish=resolve);
  jobs.set(job.batchId,job);libraries.set(job.libraryKey,job);
  try{batch=await save(job,'running');}catch(error){jobs.delete(job.batchId);libraries.delete(job.libraryKey);throw error;}
  setImmediate(()=>void run(job));
  return view(batch);
 }
 async function pauseAnalysis(input){
  const batch=await store.get(input.batchId),job=jobs.get(batch.batchId);
  if(job?.status==='running')job.status='pausing';
  job?.wake?.();
  return view(batch);
 }
 async function continueAnalysis(input){
  const batch=await store.get(input.batchId),sourceIds=input.sourceIds===undefined?batch.flow.analysisJob?.sourceIds:input.sourceIds;
  if(input.sourceIds===undefined&&Array.isArray(sourceIds)&&!sourceIds.length)return view(batch);
  return startAnalysis({...input,...(sourceIds?{sourceIds}:{})});
 }
 return {startAnalysis,continueAnalysis,pauseAnalysis};
}
