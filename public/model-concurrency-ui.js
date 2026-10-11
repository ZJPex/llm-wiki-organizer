async function setLimit(limit){
 const {token}=await(await fetch('/api/session')).json();
 const response=await fetch('/api/model-concurrency/set',{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Token':token},body:JSON.stringify({limit})});
 const answer=await response.json();if(!response.ok)throw new Error(answer.error);return answer;
}
export function modelConcurrencyControls(host,{request=setLimit}={}){
 const failure=document.createElement('p'),recovery=document.createElement('p'),progress=document.createElement('p'),occupancy=document.createElement('p'),statistics=document.createElement('p'),stages=document.createElement('p'),lifecycle=document.createElement('p'),label=document.createElement('label'),input=document.createElement('input'),save=document.createElement('button'),error=document.createElement('p');
 progress.setAttribute('role','status');occupancy.setAttribute('role','status');error.setAttribute('role','alert');
 input.type='number';input.setAttribute('min','1');input.setAttribute('step','1');input.setAttribute('aria-label','服务最大模型并发数');
 label.textContent='最大模型并发数';label.append(input);save.type='button';save.textContent='保存并发设置';recovery.setAttribute('role','status');failure.setAttribute('role','status');host.append(lifecycle,progress,occupancy,statistics,stages,recovery,failure,label,save,error);
 let dirty=false;input.oninput=()=>{dirty=true;};
 const display=value=>{if(!value)return;occupancy.textContent=`全局模型占用 ${value.active}/${value.limit} · 全局排队 ${value.queued??0}${value.converging?' · 正在收敛，等待在途完成':''}${value.rateLimited?' · 模型限流，已降低派发压力':''}；仅记录整理器实际发出的请求。`;if(!dirty&&document.activeElement!==input)input.value=String(value.limit);};
 save.onclick=async()=>{save.disabled=true;error.textContent='';try{const value=Number(input.value);if(!Number.isSafeInteger(value)||value<1)throw new Error('请输入合法正整数');const result=await request(value);dirty=false;display(result);}catch(e){error.textContent=e.message;}finally{save.disabled=false;}};
 return {update(batch){
  const counts=batch.lifecycle?.counts; lifecycle.textContent=counts?`文件总数 ${counts.total} · 可审核 ${counts.reviewable} · 已确认 ${counts.confirmed} · 处理中 ${counts.processing} · 等待 ${counts.waiting} · 待处理 ${counts.pending} · 失败 ${counts.failed} · 例外 ${counts.exceptions} · 已归档 ${counts.archived}；归档数量独立于分析进度。`:'';
  const metrics=batch.modelRequests;
  statistics.textContent=metrics?`${metrics.measurement==='unknown'?'历史计量未知；以下为已记录部分。':''}${batch.modelRequestScope==="library"?"本库":"本批次"}累计请求 ${metrics.requested} · 完成 ${metrics.completed} · 成功 ${metrics.succeeded} · 失败 ${metrics.failed} · 在途 ${metrics.inFlight} · 结果未知 ${metrics.unknown} · 排队 ${metrics.queued??0} · 重试 ${metrics.retries} · 证据修复 ${metrics.repairs}；已完成请求模型耗时累计 ${(metrics.modelDurationMs/1000).toFixed(1)} 秒（各请求耗时之和，暂停及人工等待不计入）。`:'历史请求计量未知';
  stages.textContent=Object.entries(metrics?.stages??{}).map(([stage,value])=>`${({segment:'正文分段',synthesis:'摘要汇总','category-search':'分类检索','category-choice':'分类选择','new-category':'新增分类','tree-proposal':'分类树提议','tree-merge':'分类树归并',evolution:'目录演化'})[stage]??stage}：请求 ${value.requested} · 完成 ${value.completed} · 成功 ${value.succeeded} · 失败 ${value.failed} · 在途 ${value.inFlight} · 未知 ${value.unknown}`).join('；');
  display(batch.modelConcurrency);recovery.textContent=batch.analysisJob?.status==='interrupted'?'服务中断，请手动继续；中断期间在途计量未知':Number.isInteger(batch.analysisJob?.inFlight)?'当前分析在途 '+batch.analysisJob.inFlight:'';
  if(batch.analysisJob?.status==='failed')recovery.textContent+='；本次分析已结束，存在失败项；修复原因后手动继续，仅补齐未完成工作。';
  if(batch.analysisJob?.status==='partial')recovery.textContent+='；本次所选文件已处理结束，其他未完成文件等待手动继续。';
  failure.textContent=(batch.sources??[]).filter(source=>source.failure).map(source=>`${source.identity} · ${source.failure.scope==='model'?'同模型配置':'本篇文章'} · ${source.failure.message} · 已尝试 ${source.failure.attempts} 次`).join('；');
  const current=batch.flow?.analysisCurrent,classification=batch.flow?.classificationCurrent;
  let items=(batch.sources??[]).filter(source=>['running','paused'].includes(source.progress?.status)).map(source=>({identity:source.identity,...source.progress}));
  if(!items.length){const item=classification?.status==='running'?classification:current;if(item&&['running','paused'].includes(item.status))items=[item];}
  progress.textContent=items.map(item=>{const stage=({segment:'正文分段',synthesis:`汇总第 ${item.round??1} 轮`,search:'检索分类',choice:'选择分类',preparing:'检查来源'})[item.stage]??item.stage;return `${item.identity} · ${stage}${item.totalSteps?` ${item.completed??item.step??0}/${item.totalSteps}`:''}${item.reusedSteps?' · 已复用 '+item.reusedSteps+' 项成功结果':''}${item.retry?` · ${item.retry.status==='waiting'?'退避等待':'正在重试'} ${item.retry.attempt}/${item.retry.maxAttempts}`:''}${item.status==='paused'?' · 已暂停':''}`;}).join('；');
 }};
}
