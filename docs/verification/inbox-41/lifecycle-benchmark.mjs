import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {lifecycleFixture} from '../../../test/helpers/lifecycle-fixture.js';

// 真实临时库和公开知识库流水线；延迟由模型边界替身控制，不代表供应商性能。
const long=Array.from({length:9},(_,index)=>`第${index}段讨论缓存一致性与故障恢复。`+'原'.repeat(248)).join(''),short='缓存一致性维护真实业务中的数据边界，全文提供失败恢复机制和可核验的设计证据。',results=[];
for(const limit of [1,3]){
 const cleanup=[],context={after:fn=>cleanup.push(fn)};let active=0,peak=0;
 const f=await lifecycleFixture(context,{files:{'long.md':long,'short.md':short},model:async(request,answer)=>{active++;peak=Math.max(peak,active);try{await delay(120);return ['segment','synthesis'].includes(request.stage)?{title:'缓存实践',summary:request.content.slice(0,30),evidence:[request.content.slice(0,20)],uncertain:false}:answer(request);}finally{active--;}}});
 try{
  await f.call('model-concurrency/set',{limit});const scanned=await f.call('inbox/scan',{id:f.id}),started=performance.now();await f.call('inbox/start',{id:f.id,itemIds:scanned.items.map(item=>item.itemId)});const ready=await f.wait(()=>f.call('inbox/list',{id:f.id}),value=>!value.analysisActive&&value.items.every(item=>item.status==='reviewable')),durationMs=Math.round(performance.now()-started);
  const segmentCalls=f.calls.filter(request=>request.stage==='segment');for(const [identity,content] of [['long.md',long],['short.md',short]])assert.equal(segmentCalls.filter(request=>request.identity===identity).map(request=>request.content).join(''),content);
  const stageCalls=Object.fromEntries([...new Set(f.calls.map(request=>request.stage))].map(stage=>[stage,f.calls.filter(request=>request.stage===stage).length]));assert.equal(ready.modelRequests.requested,f.calls.length);assert.equal(ready.modelRequests.completed,f.calls.length);assert.equal(ready.modelRequests.failed,0);for(const [stage,count] of Object.entries(stageCalls))assert.equal(ready.modelRequests.stages[stage].requested,count);assert.ok(peak<=limit);
  results.push({limit,durationMs,peak,actualCalls:f.calls.length,stageCalls,coverage:true,completeSuggestions:ready.lifecycle.counts.reviewable,retries:ready.modelRequests.retries,repairs:ready.modelRequests.repairs,delayMs:120,model:'controlled-latency',pipeline:'workspace/save → inbox/scan → inbox/start → inbox/list',timing:'inbox/start 至全部可审核，不含夹具创建和扫描'});
 }finally{for(const close of cleanup)await close();}
}
assert.deepEqual(results[0].stageCalls,results[1].stageCalls);assert.equal(results[0].actualCalls,results[1].actualCalls);assert.equal(results[0].completeSuggestions,2);assert.equal(results[1].completeSuggestions,2);assert.ok(results[1].peak>1);assert.ok(results[1].durationMs<results[0].durationMs);
const report={results,speedup:Number((results[0].durationMs/results[1].durationMs).toFixed(2)),scope:'仅模型替身延迟与真实临时库公开流水线，非供应商性能'};await writeFile(new URL('./lifecycle-benchmark-results.json',import.meta.url),JSON.stringify(report,null,2)+'\n');process.stdout.write(JSON.stringify(report,null,2)+'\n');
