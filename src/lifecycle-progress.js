const jobOrder=['running','pausing','interrupted','paused','failed','partial'];
export function lifecycleProgress(items,jobs=[]){
 const counts={total:items.length,analysisCompleted:0,pending:0,waiting:0,processing:0,reviewable:0,confirmed:0,failed:0,exceptions:0,archived:0};
 for(const item of items){
  if(item.analysis||item.status==='needs-information')counts.analysisCompleted++;
  if(item.status==='archived')counts.archived++;
  else if(item.status==='confirmed')counts.confirmed++;
  else if(item.progress?.status==='running'&&jobs.some(job=>['running','pausing'].includes(job.status)))counts.processing++;
  else if(item.progress?.status==='paused'&&!item.classification)counts.waiting++;
  else if(item.status==='reviewable')counts.reviewable++;
  else if(item.status==='failed')counts.failed++;
  else if(['missing','needs-information','needs-classification','excluded','legacy-conflict','legacy-recovery'].includes(item.status))counts.exceptions++;
  else if(item.status==='analyzing')counts.processing++;
  else if(['waiting','paused','legacy-active'].includes(item.status))counts.waiting++;
  else counts.pending++;
 }
 const status=jobOrder.find(status=>jobs.some(job=>job.status===status))??(counts.reviewable||counts.confirmed?'awaiting-review':counts.archived===counts.total&&counts.total?'archived':counts.failed?'failed':counts.exceptions?'exceptions':'idle');
 return {status,counts,unit:'files',counting:'可审核只含可靠正文和完整建议；归档、失败与信息不足分别计数',allowedActions:jobs.some(job=>job.status==='running')?['pause']:jobs.some(job=>['paused','interrupted','failed','partial'].includes(job.status))?['continue']:[]};
}
export function batchLifecycleItems(batch,job){return batch.sources.map(source=>({...source,status:source.status==='succeeded'?'archived':source.status==='reviewed'?'confirmed':source.status.endsWith('failed')?'failed':['excluded','skipped'].includes(source.status)?'excluded':source.status==='blocked'||source.status==='needs-information'?'needs-information':source.progress?.status==='running'&&job.status==='running'?'analyzing':source.classification?.category!==null&&source.classification?.category!==undefined&&(source.suggestion||source.confirmedName)?'reviewable':source.analysis?'needs-classification':['paused','interrupted'].includes(job.status)?'paused':job.status==='running'?'waiting':'pending'}));}
