import {element} from './batch-ui.js';
import {appendNewCategoryReview} from './new-category-review.js';
import {appendLegacyResult} from './legacy-results.js';
import {appendClassificationRuleReview,appendClassificationRules} from './classification-rule-review.js';

export async function requestInbox(action,input){
 const {token}=await(await fetch('/api/session')).json();
 const response=await fetch('/api/inbox/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Token':token},body:JSON.stringify(input)}),result=await response.json();
 if(!response.ok)throw Object.assign(new Error(result.error),result);return result;
}
const labels={'legacy-conflict':'待选择旧结果','legacy-recovery':'旧任务待恢复','legacy-active':'旧任务处理中',pending:'待处理',waiting:'等待分析',analyzing:'分析中',paused:'等待手动继续',reviewable:'可审核','needs-classification':'分类待定','needs-information':'信息不足',failed:'失败',confirmed:'已确认待归档',archived:'已归档',missing:'来源缺失',excluded:'已保留原处'};
const control=(label,action,primary=false)=>{const button=element('button',label);button.type='button';button.className=primary?'primary':'';button.onclick=action;return button;};

// 草稿与勾选独立于后台快照，轮询不覆盖用户尚未保存的修改。
export function createLibraryInboxHome({tasks,featured,more,getLibrary,history}){
 let items=[],generation=0,busy=false,keepEditing=false,selected=new Set(),drafts=new Map(),libraryId=null,scopeId=null,writersPaused=false,analysisProgress=null,analysisActive=false,reviewCheck=null,classificationRules=[];
 const cards=new Map(),toolbarHost=element('div'),listHost=element('div'),empty=element('p','收件箱还没有材料。点击“刷新发现文件”执行一次扫描，再勾选需要整理的文件。');
 let toolbarNodes;
 const message=element('p');message.setAttribute('role','status');
 async function run(action,editing=false){if(busy)return;busy=true;keepEditing=editing;const version=generation;message.textContent='正在处理…';try{const feedback=await action();if(version===generation)message.textContent=feedback??'操作已保存';}catch(error){if(version===generation)message.textContent=error.message;}finally{if(version===generation){busy=false;keepEditing=false;render();}}}
 const chosen=()=>items.filter(item=>selected.has(item.itemId));
 async function load(action='list'){
  const library=getLibrary();if(!library?.valid){clear(library?'设置已失效，请先修正设置。':'请先保存知识库设置。');return;}
  const version=generation,result=await requestInbox(action,{id:library.id});if(version!==generation||getLibrary()?.id!==library.id)return;
  if(scopeId&&result.scopeId&&scopeId!==result.scopeId){writersPaused=false;selected.clear();drafts.clear();cards.clear();listHost.replaceChildren();message.textContent='知识库或来源范围已变化，旧选择与草稿已撤销。';}scopeId=result.scopeId??null;
  libraryId=library.id;
  for(const item of result.items){const before=items.find(value=>value.itemId===item.itemId);if(before&&(before.hash!==item.hash||(before.reviewBasis&&JSON.stringify(before.reviewBasis)!==JSON.stringify(item.reviewBasis))||(before.reviewVersion??0)!==(item.reviewVersion??0))){selected.delete(item.itemId);const draft=drafts.get(item.itemId);if(draft)draft.invalidated=true;}}
  items=result.items;analysisProgress=result.analysisProgress;classificationRules=result.classificationRules??classificationRules;analysisActive=result.analysisActive??items.some(item=>['analyzing','waiting'].includes(item.status));reviewCheck=result.reviewCheck;render();
 }
 function clear(text='正在加载收件箱…'){generation++;busy=false;keepEditing=false;writersPaused=false;message.textContent='';items=[];selected=new Set();drafts=new Map();classificationRules=[];cards.clear();listHost.replaceChildren();libraryId=null;scopeId=null;tasks.replaceChildren(element('p',text));featured.replaceChildren();more.hidden=true;}
 function render(){
  if(libraryId!==getLibrary()?.id)return;
  if(toolbarHost.parentNode!==tasks)tasks.replaceChildren(toolbarHost,empty,listHost);featured.replaceChildren();more.hidden=true;
  const counts=items.reduce((value,item)=>(value[item.status]=(value[item.status]??0)+1,value),{});
  featured.className='home-guidance';featured.append(element('p',`${items.filter(item=>item.status!=='archived').length} 份未归档 · 可审核 ${counts.reviewable??0} · 分类待定 ${counts['needs-classification']??0} · 已确认 ${counts.confirmed??0} · 失败 ${counts.failed??0}`));
  if(analysisProgress)featured.append(element('p',`分析处理完成 ${analysisProgress.completed} / ${analysisProgress.total} · 信息不足 ${counts['needs-information']??0} · 已归档 ${counts.archived??0}`));
  if(reviewCheck)featured.append(element('p',reviewCheck.status==='blocked'?'归档后复核已阻断：'+reviewCheck.reason.message:'基线复核：待重新分析 '+(reviewCheck.analysisNeededItemIds?.length??0)+' · 待重新分类或重审 '+(reviewCheck.classificationNeededItemIds?.length??0)+' · 仍有效审核 '+(reviewCheck.reviewedItemIds?.length??0)+' · 已归档 '+(reviewCheck.archivedItemIds?.length??0)));
  appendClassificationRules(featured,classificationRules);
  if(!toolbarNodes){const toolbar=element('div');toolbar.className='review-toolbar';
  const analyze=control(analysisActive?'追加所选文件':'开始整理所选文件',()=>run(async()=>{const result=await requestInbox('start',{id:libraryId,itemIds:chosen().map(item=>item.itemId)});await load();return result.appendedCount?`已追加 ${result.appendedCount} 份文件，正在后台处理。`:'所选文件已加入整理队列；已在处理的文件不会重复派发。';},true),true);
  const review=control('保存所选审核',()=>run(async()=>{for(const item of chosen()){if(!['reviewable','needs-classification','confirmed'].includes(item.status))continue;const draft=drafts.get(item.itemId)??{name:item.suggestion??item.identity,category:item.classification?.category??null,tags:item.tags??[],reviewBasis:item.reviewBasis,acceptNewCategory:item.classification?.newCategoryAccepted===true,newCategoryHash:item.classification?.newCategory?.proposalHash};if(draft.category===null)throw new Error('请明确选择主分类');const result=await requestInbox('review',{id:libraryId,itemId:item.itemId,...draft,manuallyEdited:drafts.has(item.itemId)}),saved=result.items.find(value=>value.itemId===item.itemId);if(saved)items=items.map(value=>value.itemId===item.itemId?saved:value);drafts.delete(item.itemId);const nodes=cards.get(item.itemId);if(nodes){delete nodes.editorDraft;delete nodes.ruleDraft;nodes.ruleHost?.replaceChildren();nodes.proposalKey=null;}}await load();}));
  const paused=element('input');paused.type='checkbox';paused.id='inbox-writers-paused';paused.checked=writersPaused;paused.onchange=()=>writersPaused=paused.checked;const pausedLabel=element('label');pausedLabel.append(paused,'已暂停 Wiki 等外部写入');
  const archive=control('确认归档所选文件',()=>run(async()=>{if(!paused.checked)throw new Error('请先暂停外部写入并勾选确认');await requestInbox('archive',{id:libraryId,itemIds:chosen().map(item=>item.itemId),requestId:globalThis.crypto.randomUUID(),approved:true,writersPaused:true});selected.clear();await load();}));
  toolbar.append(analyze,review,pausedLabel,archive);toolbarHost.replaceChildren(toolbar,message);toolbarNodes={analyze,review,archive,paused};}
  const {analyze,review,archive,paused}=toolbarNodes;analyze.textContent=analysisActive?'追加所选文件':'开始整理所选文件';paused.checked=writersPaused;
  analyze.disabled=busy||!chosen().length;review.disabled=busy||!chosen().some(item=>['reviewable','needs-classification','confirmed'].includes(item.status));archive.disabled=busy||analysisActive||!chosen().length||chosen().some(item=>item.status!=='confirmed');empty.hidden=!!items.length;
  for(const item of items){
   let nodes=cards.get(item.itemId);
   if(!nodes){const card=element('article'),heading=element('div'),checkbox=element('input'),title=element('strong'),badge=element('span'),info=element('div'),editor=element('div');card.className='review-card';heading.className='section-heading';checkbox.type='checkbox';checkbox.onchange=()=>{if(checkbox.checked){selected.add(item.itemId);const draft=drafts.get(item.itemId);if(draft?.invalidated){draft.reviewBasis=items.find(value=>value.itemId===item.itemId)?.reviewBasis;draft.invalidated=false;}}else selected.delete(item.itemId);render();};const label=element('label');label.append(checkbox,title);heading.append(label,badge);card.append(heading,info,editor);nodes={card,checkbox,title,badge,info,editor};cards.set(item.itemId,nodes);listHost.append(card);}
   const {checkbox,title,badge,info,editor}=nodes;checkbox.checked=selected.has(item.itemId);checkbox.disabled=busy||!item.available||['archived','excluded','legacy-conflict','legacy-recovery','legacy-active'].includes(item.status);checkbox.setAttribute('aria-label','选择 '+item.identity);title.textContent=item.identity;badge.textContent=labels[item.status]??item.status;badge.className='status-badge';info.replaceChildren();
   if(item.stage&&item.status==='analyzing'){const stage=({segment:'正文分段',synthesis:'摘要汇总',search:'分类检索',choice:'主分类选择',preparing:'检查来源'})[item.stage]??item.stage;info.append(element('p','当前阶段：'+stage+(item.progress?.totalSteps?` ${item.progress.completed??item.progress.step??0}/${item.progress.totalSteps}`:'')));}
   if(item.analysis?.summary)info.append(element('p',item.analysis.summary));
   if(item.legacyChoices){info.append(element('p','旧结果存在冲突，请核对来源与依据后选择。'));for(const result of item.legacyChoices){const row=appendLegacyResult(info,result),choose=control('采用此旧结果：'+(result.name??'未命名'),()=>run(async()=>{await requestInbox('chooseLegacy',{id:libraryId,itemId:item.itemId,originId:result.originId});await load();}));choose.disabled=busy;row.append(choose);}}
   if(item.archiveAvailability==='missing')info.append(element('p','归档目标现已移走或删除；原归档记录与恢复证据仍保留。'));
   for(const text of [item.invalidatedReason,item.error,drafts.get(item.itemId)?.invalidated?'审核依据已变化，旧选择已撤销；以下保留草稿，须重新审核。':null])if(text)info.append(element('p',text));
   if(item.failure)info.append(element('p',`${item.failure.scope==='model'?'同模型配置已停止派发':'本篇文章已停止新请求'} · 已尝试 ${item.failure.attempts} 次；修复原因后重试，仅补齐未完成工作。`));
   if(item.progress?.retry)info.append(element('p',`${item.progress.retry.status==='waiting'?'退避等待':'正在重试'} ${item.progress.retry.attempt}/${item.progress.retry.maxAttempts}`));
   if(item.status==='failed'){const retry=control('重试此文件',()=>run(async()=>{await requestInbox('start',{id:libraryId,itemIds:[item.itemId]});await load();}));retry.disabled=busy||!item.available;info.append(retry);}
   if(item.classification?.decision){const reasons={existing:'复用已有分类','missing-category':'现有分类缺少合适归属','cross-topic':'跨主题主次待定','insufficient-evidence':'分类证据不足',undetermined:'主分类待定',manual:'人工选择主分类'};info.append(element('p',reasons[item.classification.decision]??'主分类待定'));}
   if(item.classification?.considered?.length)info.append(element('p','考虑的候选：'+item.classification.considered.map(value=>value||'Raw 根目录').join('、')));
   else if(['needs-classification','needs-information'].includes(item.status))info.append(element('p','没有可靠候选。'+(item.classification?.reason??'正文信息不足，请补充后重新处理。')));
   const editable=['reviewable','needs-classification','confirmed'].includes(item.status);
   if(editable||drafts.has(item.itemId)){
    const draft=drafts.get(item.itemId)??(nodes.editorDraft&&JSON.stringify(nodes.editorDraft.reviewBasis)===JSON.stringify(item.reviewBasis)?nodes.editorDraft:null)??{name:item.suggestion??item.identity,category:item.classification?.category??null,tags:item.tags??[],reviewBasis:item.reviewBasis,acceptNewCategory:item.classification?.newCategoryAccepted===true,newCategoryHash:item.classification?.newCategory?.proposalHash};
    nodes.editorDraft=draft;
    if(!nodes.name){nodes.name=element('input');nodes.category=element('select');nodes.tags=element('input');const nameLabel=element('label','归档名称'),categoryLabel=element('label','主分类'),tagsLabel=element('label','其他主题标签（用顿号或逗号分隔）');nameLabel.append(nodes.name);categoryLabel.append(nodes.category);tagsLabel.append(nodes.tags);editor.append(nameLabel,categoryLabel,tagsLabel);}
    const {name,category,tags}=nodes;
    if(document.activeElement!==name)name.value=draft.name;name.disabled=busy&&!keepEditing||!!item.confirmedName;name.setAttribute('aria-label','归档名称 '+item.identity);name.oninput=()=>{draft.name=name.value;drafts.set(item.itemId,draft);};
    category.disabled=busy&&!keepEditing;category.setAttribute('aria-label','主分类 '+item.identity);
    if(document.activeElement!==category){category.replaceChildren();
    const placeholder=element('option','请选择主分类');placeholder.value='__unselected__';category.append(placeholder);
    for(const value of new Set([...(item.classification?.options??['']),...(item.classification?.considered??[]),...(typeof item.classification?.category==='string'?[item.classification.category]:[]),...(typeof draft.category==='string'?[draft.category]:[])])){const option=element('option',value||'Raw 根目录');option.value=value;category.append(option);}category.value=draft.category??'__unselected__';}
    category.onchange=()=>{draft.category=category.value==='__unselected__'?null:category.value;drafts.set(item.itemId,draft);};
    if(document.activeElement!==tags)tags.value=(draft.tags??[]).join('、');tags.disabled=busy&&!keepEditing;tags.setAttribute('aria-label','主题标签 '+item.identity);tags.oninput=()=>{draft.tags=tags.value.split(/[,，、]/).map(value=>value.trim()).filter(Boolean);drafts.set(item.itemId,draft);};
    info.append(element('p','归档位置：'+(item.targetPath??'保存审核后生成')));if(item.classification?.reason)info.append(element('p',item.classification.reason));
   }else{editor.replaceChildren();delete nodes.name;delete nodes.category;delete nodes.tags;if(item.status==='archived')info.append(element('p','归档位置：'+item.targetPath),element('p','主题标签：'+(item.tags?.join('、')||'无')));}
   if(!nodes.proposalHost){nodes.proposalHost=element('div');nodes.card.append(nodes.proposalHost);}
   const proposalKey=JSON.stringify({classification:item.classification,status:item.status});
   if(nodes.proposalKey!==proposalKey&&!Array.from(nodes.proposalHost.querySelectorAll('input')).includes(document.activeElement)){
    nodes.proposalHost.replaceChildren();const draft=drafts.get(item.itemId)??nodes.editorDraft??{name:item.suggestion??item.identity,category:item.classification?.category??null,tags:item.tags??[],reviewBasis:item.reviewBasis,acceptNewCategory:item.classification?.newCategoryAccepted===true,newCategoryHash:item.classification?.newCategory?.proposalHash};appendNewCategoryReview(nodes.proposalHost,item,draft,()=>drafts.set(item.itemId,draft));nodes.proposalKey=proposalKey;
   }
   for(const input of nodes.proposalHost.querySelectorAll('input'))input.disabled=busy&&!keepEditing;
   if(editable||drafts.has(item.itemId)){
    if(!nodes.ruleHost){nodes.ruleHost=element('div');editor.append(nodes.ruleHost);}
    // 每份规则编辑器绑定稳定草稿，后台进度更新保留输入节点和光标。
    if(nodes.ruleDraft!==nodes.editorDraft){nodes.ruleHost.replaceChildren();nodes.ruleDraft=nodes.editorDraft;appendClassificationRuleReview(nodes.ruleHost,item,nodes.ruleDraft,()=>drafts.set(item.itemId,nodes.ruleDraft));}
    for(const input of nodes.ruleHost.querySelectorAll('input'))input.disabled=busy&&!keepEditing;
    for(const input of nodes.ruleHost.querySelectorAll('textarea'))input.disabled=busy&&!keepEditing||!nodes.ruleDraft.saveClassificationRule;
   }else{delete nodes.ruleHost;delete nodes.ruleDraft;delete nodes.editorDraft;}
  }
  if(!tasks.querySelector('details')){const old=element('details'),summary=element('summary','历史记录与恢复');old.append(summary);const legacy=element('div'),content=element('div');old.append(legacy,content);summary.onclick=async()=>{try{const result=await requestInbox('history',{id:libraryId});legacy.replaceChildren();for(const record of result.records??[])appendLegacyResult(legacy,record);}catch(error){legacy.replaceChildren(element('p',error.message));}await history(content);};tasks.append(old);}
 }
 const timer=setInterval(()=>{if(!busy&&(analysisActive||items.some(item=>['analyzing','waiting'].includes(item.status))))void load().catch(error=>message.textContent=error.message);},1200);timer.unref?.();
 return {clear,load,scan:()=>run(()=>load('scan'),true)};
}
