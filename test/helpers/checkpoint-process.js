import {fork} from 'node:child_process';
import {once} from 'node:events';
import {rm} from 'node:fs/promises';
const scopes=new WeakMap();
export async function checkpointProcess(t,root,blockAt=0){
 let scope=scopes.get(t);
 if(!scope){scope={roots:new Set(),stops:[]};scopes.set(t,scope);t.after(async()=>{
  const failures=[];
  try{for(const result of await Promise.allSettled(scope.stops.map(stop=>stop())))if(result.status==='rejected')failures.push(result.reason);}
  finally{for(const result of await Promise.allSettled([...scope.roots].map(root=>rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}))))if(result.status==='rejected')failures.push(result.reason);}
  if(failures.length)throw new AggregateError(failures,'检查点测试服务清理失败');
 });}
 scope.roots.add(root);
 const process=fork(new URL('./checkpoint-server.mjs',import.meta.url),[root,String(blockAt)],{stdio:['ignore','ignore','pipe','ipc']});let errors='',closing;
 process.stderr.on('data',value=>errors+=value);
 const stop=()=>closing??=(async()=>{if(process.exitCode!==null||process.signalCode!==null)return;const exited=once(process,'exit',{signal:AbortSignal.timeout(5000)});process.kill();await exited;})();scope.stops.push(stop);
 const base=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('检查点服务启动超时')),10000);process.on('message',value=>{if(value.base){clearTimeout(timer);resolve(value.base);}});process.once('exit',code=>{clearTimeout(timer);reject(new Error(`服务退出 ${code}：${errors}`));});});
 const call=async(route,input={})=>{const {token}=await(await fetch(base+'/api/session',{signal:AbortSignal.timeout(15000)})).json();const response=await fetch(base+'/api/'+route,{method:'POST',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-Organizer-Token':token},body:JSON.stringify(input)}),answer=await response.json();if(!response.ok)throw Object.assign(new Error(answer.error),answer);return answer;};
 return {call,stop,release:()=>process.connected&&process.send('release')};
}
