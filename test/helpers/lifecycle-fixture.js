import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {migrationFixture} from './migration-fixture.js';
import {httpFixtureScope} from './http-fixture-scope.js';
import {listenForBrowser} from './http-server.js';
import {createApp} from '../../src/server.mjs';
import {createPlanningService} from '../../src/planning.js';
import {createBatchService} from '../../src/batches.js';
import {createWorkspaceService} from '../../src/workspace.js';
import {createInboxStrategy} from '../../src/inbox.js';
import {createRestructureStrategy} from '../../src/restructure.js';

export async function lifecycleFixture(t,{model,files={'short.md':'缓存一致性维护真实业务中的数据边界，全文提供失败恢复机制和可核验的设计证据。'}}={}){
 const f=await migrationFixture(t,{retained:true}),scope=httpFixtureScope(t,f.root),sourceRoot=path.join(f.root,'inbox'),artifactRoot=path.join(f.root,'artifacts'),configPath=path.join(f.root,'config.json'),wikiSourcePath=path.join(f.root,'upstream'),libraryPath=f.backup.originalPath,calls=[];
 await mkdir(sourceRoot);await mkdir(artifactRoot);await mkdir(path.join(libraryPath,'raw/sources/001 缓存'));await mkdir(path.join(wikiSourcePath,'src/lib'),{recursive:true});await writeFile(path.join(wikiSourcePath,'src/lib/source-watch-defaults.json'),JSON.stringify({enabled:false,autoIngest:false,includeExtensions:['.md'],excludeExtensions:[],excludeDirs:[],excludeGlobs:[]}));
 await writeFile(configPath,JSON.stringify({llmConfig:{provider:'custom',model:'test',maxContextSize:1024}}));for(const [name,content] of Object.entries(files))await writeFile(path.join(sourceRoot,name),content);
 const answer=request=>request.stage==='category-search'?{candidates:['001 缓存']}:request.stage==='category-choice'?{category:'001 缓存',reason:'正文用途匹配',evidence:request.content.evidence,uncertain:false}:{title:'缓存实践',summary:request.content,evidence:[request.content],uncertain:false};
 async function open(){
  const generate=async(_,request)=>{calls.push(request);return model?model(request,answer):answer(request);},planning=createPlanningService({stateDirectory:path.join(f.root,'planning'),generate}),batches=createBatchService({planning,stateDirectory:path.join(f.root,'batches'),strategies:{inbox:createInboxStrategy(),restructure:createRestructureStrategy({generate})}}),workspace=createWorkspaceService({batches,stateDirectory:path.join(f.root,'settings')}),server=createApp({planning,batches,workspace});scope.add(server);await listenForBrowser(server);
  const base=`http://127.0.0.1:${server.address().port}`,{token}=await(await fetch(base+'/api/session',{signal:AbortSignal.timeout(15000)})).json();
  const call=async(action,input={})=>{const response=await fetch(base+'/api/'+action,{method:'POST',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-Organizer-Token':token},body:JSON.stringify(input)}),value=await response.json();if(!response.ok)throw Object.assign(new Error(value.error),value);return value;};return {call,server,close:()=>scope.close(server)};
 }
 const service=await open(),settings={libraryPath,sourceRoot,artifactRoot,configPath,wikiSourcePath},{id}=await service.call('workspace/save',settings);
 const wait=async(read,predicate)=>{for(let i=0;i<300;i++){const value=await read();if(predicate(value))return value;await delay(15);}throw new Error('等待生命周期状态超时');};
 return {...f,...service,id,settings,calls,open,wait};
}
