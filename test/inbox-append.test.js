import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile,rename,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {migrationFixture} from './helpers/migration-fixture.js';
import {httpFixtureScope} from './helpers/http-fixture-scope.js';
import {listenForBrowser} from './helpers/http-server.js';
import {createApp} from '../src/server.mjs';
import {createPlanningService} from '../src/planning.js';
import {createBatchService} from '../src/batches.js';
import {createInboxStrategy} from '../src/inbox.js';
import {createWorkspaceService} from '../src/workspace.js';
import {checkpointProcess} from './helpers/checkpoint-process.js';

async function waitFor(read,predicate){for(let n=0;n<250;n++){const value=await read();if(predicate(value))return value;await delay(20);}assert.fail('等待收件箱状态超时');}
const answer=request=>request.stage==='category-search'?{candidates:['']}:request.stage==='category-choice'?{category:'',reason:'全文用途明确',evidence:request.content.evidence,uncertain:false}:{title:'缓存实践',summary:request.content.slice(0,100),evidence:[request.content.slice(0,20)],uncertain:false};
async function fixture(t,generate){
 const f=await migrationFixture(t,{retained:true}),scope=httpFixtureScope(t,f.root),sourceRoot=path.join(f.root,'inbox'),artifactRoot=path.join(f.root,'artifacts'),configPath=path.join(f.root,'config.json');
 await mkdir(sourceRoot);await mkdir(artifactRoot);await writeFile(configPath,JSON.stringify({llmConfig:{provider:'custom',model:'test',maxContextSize:1024}}));
 const calls=[];let active=0,peak=0;
 const planning=createPlanningService({stateDirectory:path.join(f.root,'planning'),generate:async(_,request)=>{calls.push(request);active++;peak=Math.max(active,peak);try{return await generate(request);}finally{active--;}}});
 await planning.modelConcurrency.set(2);
 const batches=createBatchService({planning,stateDirectory:path.join(f.root,'batches'),strategies:{inbox:createInboxStrategy()}}),workspace=createWorkspaceService({batches,stateDirectory:path.join(f.root,'settings')}),server=createApp({planning,batches,workspace});scope.add(server);await listenForBrowser(server);
 const base=`http://127.0.0.1:${server.address().port}`,{token}=await(await fetch(base+'/api/session',{signal:AbortSignal.timeout(15000)})).json();
 const call=async(action,input={})=>{const response=await fetch(base+'/api/'+action,{method:'POST',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-Organizer-Token':token},body:JSON.stringify(input)}),result=await response.json();if(!response.ok)throw Object.assign(new Error(result.error),result);return result;};
 const settings={sourceRoot,artifactRoot,configPath,libraryPath:f.backup.originalPath,wikiSourcePath:path.join(f.root,'upstream')},id=(await call('workspace/save',settings)).id;
 return {...f,sourceRoot,settings,id,call,calls,peak:()=>peak,read:()=>call('inbox/list',{id})};
}
const body=name=>`[${name}] 正文说明缓存一致性、数据可靠性与失败恢复的实际用途，给出完整可核验的证据。`;

test('旧暂停记录所选材料加入当前协调器并复用正文，历史保留且不争抢第二个库执行权',async t=>{
 let releaseA,releaseB;const gates={a:new Promise(resolve=>releaseA=resolve),b:new Promise(resolve=>releaseB=resolve)},held=new Set();const f=await fixture(t,async request=>{const key=request.identity==='旧材料.md'?'a':request.identity==='新长文.md'?'b':null;if(key&&request.stage==='segment'&&!held.has(key)){held.add(key);await gates[key];}return answer(request);});
 try{
  await writeFile(path.join(f.sourceRoot,'旧材料.md'),body('旧材料'));const old=(await f.call('inbox/scan',{id:f.id})).items[0];await f.call('inbox/start',{id:f.id,itemIds:[old.itemId]});await waitFor(()=>Promise.resolve(held.has('a')),Boolean);const oldBatch=(await f.call('batches/list',{limit:50})).records[0];await f.call('batches/pauseAnalysis',{batchId:oldBatch.batchId});releaseA();await waitFor(f.read,value=>!value.analysisActive);
  await writeFile(path.join(f.sourceRoot,'新长文.md'),body('新长文'));const scanned=await f.call('inbox/scan',{id:f.id}),next=scanned.items.find(item=>item.identity==='新长文.md');await f.call('inbox/start',{id:f.id,itemIds:[next.itemId]});await waitFor(()=>Promise.resolve(held.has('b')),Boolean);
  assert.equal((await f.call('inbox/start',{id:f.id,itemIds:[old.itemId]})).appendedCount,1);const ready=await waitFor(f.read,value=>value.items.find(item=>item.itemId===old.itemId)?.status==='reviewable');assert.equal(ready.analysisActive,true);assert.ok(ready.items.find(item=>item.itemId===old.itemId).history.some(value=>value.batchId===oldBatch.batchId));assert.equal(f.calls.filter(call=>call.identity==='旧材料.md'&&call.stage==='segment').length,1);releaseB();await waitFor(f.read,value=>!value.analysisActive);const batches=await f.call('batches/list',{limit:50});assert.equal(batches.records.length,2);assert.equal((await f.call('batches/get',{batchId:oldBatch.batchId})).analysisJob.status,'paused');
 }finally{releaseA();releaseB();await waitFor(f.read,value=>!value.analysisActive).catch(()=>{});}
});

test('活跃队列中局部失败可明确重试，成功后不保留整库失败终态且其他长文继续',async t=>{
 let release,held=false,fail=true;const gate=new Promise(resolve=>release=resolve),f=await fixture(t,async request=>{if(request.identity==='长文.md'&&request.stage==='segment'){held=true;await gate;}if(request.identity==='失败.md'&&request.stage==='segment'&&fail){fail=false;throw Object.assign(new Error('局部格式错误'),{code:'MODEL_RESPONSE_INVALID'});}return answer(request);});
 try{
  for(const name of ['失败','长文'])await writeFile(path.join(f.sourceRoot,name+'.md'),body(name));const initial=await f.call('inbox/scan',{id:f.id});await f.call('inbox/start',{id:f.id,itemIds:initial.items.map(item=>item.itemId)});await waitFor(()=>Promise.resolve(held),Boolean);const failed=(await waitFor(f.read,value=>value.items.some(item=>item.status==='failed'))).items.find(item=>item.status==='failed');
  await f.call('inbox/start',{id:f.id,itemIds:[failed.itemId]});const ready=await waitFor(f.read,value=>value.items.find(item=>item.itemId===failed.itemId)?.status==='reviewable');assert.equal(ready.analysisActive,true);release();await waitFor(f.read,value=>!value.analysisActive);const batch=(await f.call('batches/list',{limit:50})).records[0];assert.equal(batch.analysisJob.status,'complete');assert.equal(f.calls.filter(call=>call.identity==='失败.md'&&call.stage==='segment').length,2);
 }finally{release();await waitFor(f.read,value=>!value.analysisActive).catch(()=>{});}
});

test('最后一篇回写与重复追加相遇时队列不丢失，终态公开后审核无额外版本竞争',async t=>{
 let release,held=false;const gate=new Promise(resolve=>release=resolve),f=await fixture(t,async request=>{if(request.stage==='category-choice'&&!held){held=true;await gate;}return answer(request);});
 try{
  await writeFile(path.join(f.sourceRoot,'尾篇.md'),body('尾篇'));let scanned=await f.call('inbox/scan',{id:f.id});const last=scanned.items[0];await f.call('inbox/start',{id:f.id,itemIds:[last.itemId]});await waitFor(()=>Promise.resolve(held),Boolean);
  await writeFile(path.join(f.sourceRoot,'接续.md'),body('接续'));scanned=await f.call('inbox/scan',{id:f.id});const next=scanned.items.find(item=>item.identity==='接续.md');release();await Promise.all(Array.from({length:5},()=>f.call('inbox/start',{id:f.id,itemIds:[next.itemId]})));
  const complete=await waitFor(f.read,value=>!value.analysisActive&&value.items.every(item=>item.status==='reviewable'));assert.equal(f.calls.filter(call=>call.identity==='接续.md'&&call.stage==='segment').length,1);
  for(const item of complete.items){const reviewed=await f.call('inbox/review',{id:f.id,itemId:item.itemId,reviewBasis:item.reviewBasis,name:item.identity,category:''});assert.equal(reviewed.items.find(value=>value.itemId===item.itemId).status,'confirmed');}
  assert.ok(f.peak()<=2);const batches=await f.call('batches/list',{limit:50});assert.equal(batches.records.filter(batch=>['running','pausing'].includes(batch.analysisJob.status)).length,0);
 }finally{release();await waitFor(f.read,value=>!value.analysisActive).catch(()=>{});}
});

test('追加范围跨真实进程重启持久化，重启不调用模型，手动继续仅处理明确选择',async t=>{
 const f=await migrationFixture(t,{retained:true}),sourceRoot=path.join(f.root,'inbox'),artifactRoot=path.join(f.root,'artifacts'),configPath=path.join(f.root,'config.json');await mkdir(sourceRoot);await mkdir(artifactRoot);await writeFile(configPath,JSON.stringify({llmConfig:{provider:'custom',model:'test',maxContextSize:1024}}));
 const first=await checkpointProcess(t,f.root,1),settings={sourceRoot,artifactRoot,configPath,libraryPath:f.backup.originalPath,wikiSourcePath:path.join(f.root,'upstream')},id=(await first.call('workspace/save',settings)).id;await first.call('model-concurrency/set',{limit:1});await writeFile(path.join(sourceRoot,'先选.md'),body('先选'));await writeFile(path.join(sourceRoot,'不选.md'),body('不选'));
 const initial=await first.call('inbox/scan',{id}),selected=initial.items.find(item=>item.identity==='先选.md');await first.call('inbox/start',{id,itemIds:[selected.itemId]});const calls=async()=>(await readFile(path.join(f.root,'checkpoint-calls.jsonl'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;})).trim().split('\n').filter(Boolean).map(JSON.parse);await waitFor(calls,value=>value.length===1);
 await writeFile(path.join(sourceRoot,'后加.md'),body('后加'));const scanned=await first.call('inbox/scan',{id}),added=scanned.items.find(item=>item.identity==='后加.md');assert.equal((await first.call('inbox/start',{id,itemIds:[added.itemId]})).appendedCount,1);const batch=(await first.call('batches/list',{limit:50})).records[0],before=await first.call('batches/get',{batchId:batch.batchId});assert.equal(before.analysisJob.sourceIds.length,2);
 await first.stop();const second=await checkpointProcess(t,f.root),read=()=>second.call('inbox/list',{id}),idle=await read();assert.equal(idle.analysisActive,false);assert.equal(idle.items.find(item=>item.itemId===selected.itemId).status,'paused');assert.equal(idle.items.find(item=>item.itemId===added.itemId).status,'paused');const restored=await second.call('batches/get',{batchId:batch.batchId});assert.deepEqual(restored.analysisJob.sourceIds,before.analysisJob.sourceIds);await delay(100);assert.equal((await calls()).length,1);
 await Promise.all([second.call('inbox/start',{id,itemIds:[selected.itemId,added.itemId]}),second.call('inbox/start',{id,itemIds:[selected.itemId,added.itemId]})]);const complete=await waitFor(read,value=>!value.analysisActive&&value.items.filter(item=>item.identity!=='不选.md').every(item=>item.status==='reviewable'));assert.equal(complete.items.find(item=>item.identity==='不选.md').status,'pending');assert.equal((await calls()).some(call=>call.identity==='不选.md'),false);assert.equal((await calls()).filter(call=>call.identity==='后加.md'&&call.stage==='segment').length,1);assert.equal((await second.call('batches/list',{limit:50})).records.length,1);
});

test('同一服务两个真实知识库共用额度，追加只进入所属库且不能选择另一库文件',async t=>{
 let releaseA,releaseB;const gates={a:new Promise(resolve=>releaseA=resolve),b:new Promise(resolve=>releaseB=resolve)},held=new Set();
 const f=await fixture(t,async request=>{const key=request.identity==='库甲.md'?'a':request.identity==='库乙.md'?'b':null;if(key&&request.stage==='segment'&&!held.has(key)){held.add(key);await gates[key];}return answer(request);});
 const second=await migrationFixture(t,{retained:true});httpFixtureScope(t,second.root);const otherRoot=path.join(second.root,'inbox'),artifacts=path.join(second.root,'artifacts'),config=path.join(second.root,'config.json');await mkdir(otherRoot);await mkdir(artifacts);await writeFile(config,JSON.stringify({llmConfig:{provider:'custom',model:'test',maxContextSize:1024}}));const other=(await f.call('workspace/save',{sourceRoot:otherRoot,artifactRoot:artifacts,configPath:config,libraryPath:second.backup.originalPath,wikiSourcePath:path.join(second.root,'upstream')})).id;
 try{
  await writeFile(path.join(f.sourceRoot,'库甲.md'),body('库甲'));await writeFile(path.join(otherRoot,'库乙.md'),body('库乙'));
  const a=(await f.call('inbox/scan',{id:f.id})).items[0],b=(await f.call('inbox/scan',{id:other})).items[0];await f.call('inbox/start',{id:f.id,itemIds:[a.itemId]});await f.call('inbox/start',{id:other,itemIds:[b.itemId]});await waitFor(()=>Promise.resolve(held.size),size=>size===2);
  await writeFile(path.join(f.sourceRoot,'甲追加.md'),body('甲追加'));const found=await f.call('inbox/scan',{id:f.id}),added=found.items.find(item=>item.identity==='甲追加.md');await assert.rejects(f.call('inbox/start',{id:other,itemIds:[added.itemId]}),{code:'INVALID_SELECTION'});
  await f.call('inbox/start',{id:f.id,itemIds:[added.itemId]});assert.equal((await f.call('inbox/list',{id:other})).items.length,1);releaseB();await waitFor(f.read,value=>value.items.find(item=>item.itemId===added.itemId)?.status==='reviewable');assert.equal((await f.read()).analysisActive,true);assert.ok(f.peak()<=2);
  releaseA();await waitFor(f.read,value=>!value.analysisActive);await waitFor(()=>f.call('inbox/list',{id:other}),value=>!value.analysisActive);assert.equal(f.calls.filter(call=>call.identity==='甲追加.md'&&call.stage==='segment').length,1);const batches=await f.call('batches/list',{limit:50});assert.equal(batches.records.filter(batch=>batch.libraryPath===f.settings.libraryPath).length,1);assert.equal(batches.records.filter(batch=>batch.libraryPath===second.backup.originalPath).length,1);
 }finally{releaseA();releaseB();await waitFor(f.read,value=>!value.analysisActive).catch(()=>{});await waitFor(()=>f.call('inbox/list',{id:other}),value=>!value.analysisActive).catch(()=>{});}
});

test('长文在途时追加短文立即参与同库队列，重复追加不重派且完成材料可交错审核',async t=>{
 let release,blocked=false;const gate=new Promise(resolve=>release=resolve);
 const f=await fixture(t,async request=>{if(request.identity==='长文.md'&&request.stage==='segment'&&!blocked){blocked=true;await gate;}return answer(request);});
 try{
  await writeFile(path.join(f.sourceRoot,'長度占位.txt'),'不选中');await writeFile(path.join(f.sourceRoot,'长文.md'),body('长文').repeat(100));
  const initial=await f.call('inbox/scan',{id:f.id}),long=initial.items.find(item=>item.identity==='长文.md');await f.call('inbox/start',{id:f.id,itemIds:[long.itemId]});await waitFor(()=>Promise.resolve(blocked),Boolean);
  await writeFile(path.join(f.sourceRoot,'追加.md'),body('追加'));const scanned=await f.call('inbox/scan',{id:f.id}),short=scanned.items.find(item=>item.identity==='追加.md');
  const appended=await f.call('inbox/start',{id:f.id,itemIds:[long.itemId,short.itemId]});assert.equal(appended.appendedCount,1);
  const duplicate=await f.call('inbox/start',{id:f.id,itemIds:[short.itemId]});assert.equal(duplicate.appendedCount,0);
  const partial=await waitFor(f.read,value=>value.items.find(item=>item.itemId===short.itemId)?.status==='reviewable'),ready=partial.items.find(item=>item.itemId===short.itemId);assert.equal(partial.analysisActive,true);assert.equal(partial.analysisProgress.total,2);
  const reviewed=await f.call('inbox/review',{id:f.id,itemId:short.itemId,reviewBasis:ready.reviewBasis,name:'人工短文.md',category:'',tags:['可靠性'],manuallyEdited:true});assert.equal(reviewed.items.find(item=>item.itemId===short.itemId).status,'confirmed');
  release();const complete=await waitFor(f.read,value=>!value.analysisActive);assert.equal(complete.items.find(item=>item.itemId===long.itemId).status,'reviewable');assert.equal(complete.items.find(item=>item.itemId===short.itemId).suggestion,'人工短文.md');assert.deepEqual(complete.items.find(item=>item.itemId===short.itemId).tags,['可靠性']);
  assert.equal(f.calls.filter(call=>call.identity==='追加.md'&&call.stage==='segment').length,1);assert.ok(f.peak()<=2);const batches=await f.call('batches/list',{limit:50});assert.equal(batches.records.length,1);
 }finally{release();await waitFor(f.read,value=>!value.analysisActive).catch(()=>{});}
});

test('在途来源改名或正文变化撤销旧版本，重复扫描不重新授权，明确选择后才能继续',async t=>{
 for(const change of ['正文','路径'])await t.test(change,async t=>{
  let release,blocked=false;const gate=new Promise(resolve=>release=resolve);
  const f=await fixture(t,async request=>{if(request.stage==='category-choice'&&!blocked){blocked=true;await gate;}return answer(request);});
  try{
   const original=path.join(f.sourceRoot,'原文.md');await writeFile(original,body('原文'));const scanned=await f.call('inbox/scan',{id:f.id}),item=scanned.items[0];await f.call('inbox/start',{id:f.id,itemIds:[item.itemId]});await waitFor(()=>Promise.resolve(blocked),Boolean);
   const batches=await f.call('batches/list',{limit:50}),batchId=batches.records[0].batchId;
   if(change==='正文')await writeFile(original,body('新正文'));else await rename(original,path.join(f.sourceRoot,'改名.md'));
   const changed=await f.call('inbox/scan',{id:f.id}),current=changed.items.find(value=>value.itemId===item.itemId);assert.equal(current.reviewBasis,undefined);assert.equal(current.progress,undefined);assert.equal(current.failure,undefined);assert.equal(current.classification,undefined);assert.equal(current.targetPath,undefined);
   release();await waitFor(f.read,value=>!value.analysisActive);const idle=await f.call('inbox/scan',{id:f.id});assert.equal(idle.items[0].classification,undefined);assert.equal(idle.items[0].status,'pending');
   const old=await f.call('batches/get',{batchId});assert.equal(old.sources[0].selected,false);assert.notEqual(old.sources[0].status,'reviewed');assert.notEqual(old.sources[0].progress?.status,'running');assert.equal(old.sources[0].classification,undefined);
   const bodyCalls=f.calls.filter(call=>call.stage==='segment').length;const calls=f.calls.length;await f.call('inbox/scan',{id:f.id});await delay(50);assert.equal(f.calls.length,calls);
   await f.call('inbox/start',{id:f.id,itemIds:[item.itemId]});const ready=await waitFor(f.read,value=>value.items[0].status==='reviewable');assert.equal(ready.items[0].identity,change==='正文'?'原文.md':'改名.md');if(change==='路径')assert.equal(f.calls.filter(call=>call.stage==='segment').length,bodyCalls);assert.notEqual(ready.items[0].reviewBasis.currentPath,change==='路径'?original:'not-a-path');
  }finally{release();await waitFor(f.read,value=>!value.analysisActive).catch(()=>{});}
 });
});
