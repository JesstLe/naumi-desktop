export const SESSION_IMPORT_PANEL='naumi-session-import';
const AUTO_WS='__auto_source_cwd__';
const PROVIDER_META=[
 {id:'all',label:'全部'},
 {id:'codex',label:'Codex'},
 {id:'claude',label:'Claude'},
 {id:'opencode',label:'OpenCode'},
 {id:'antigravity',label:'Antigravity'},
 {id:'gemini',label:'Gemini'},
 {id:'cline',label:'Cline'},
];
const providerLabel=id=>PROVIDER_META.find(p=>p.id===id)?.label??id;
const errors={
 IMPORT_SOURCE_CHANGED:'来源已更新，请重新预览',
 IMPORT_PENDING_SNAPSHOT_CHANGED:'上次导入尚未收口，请先核对原快照',
 IMPORT_ACKNOWLEDGEMENT_REQUIRED:'请确认快照范围',
 IMPORT_NO_MESSAGES:'这个日志没有可导入的对话',
 IMPORT_SOURCE_TOO_LARGE:'源日志超过 512 MB',
 IMPORT_HISTORY_TOO_LARGE:'会话正文超过 64 MB',
 IMPORT_WORKSPACE_NOT_FOUND:'请选择可用工作区',
 IMPORT_SOURCE_CWD_UNAVAILABLE:'原项目目录不存在或未记录，请选择已有工作区',
 IMPORT_WORKSPACE_CREATE_UNAVAILABLE:'当前环境不支持自动创建工作区',
 IMPORT_OWNER_REQUIRED:'请重新连接 Naumi',
 IMPORT_SESSION_CONFLICT:'目标会话已有不同内容，原记录已保留',
 IMPORT_PLAN_INTEGRITY:'本地导入记录校验未通过',
 IMPORT_SESSION_MISSING:'已导入的会话已被移除，原日志仍保留',
};
const formatErr=code=>errors[code]??(/IMPORT_INVALID_JSON_LINE_/.test(code??'')?'源日志包含损坏行，原文件未修改':'读取或导入未完成，请重试');
async function request(body,signal){
 const r=await fetch('/naumi/session-import',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','x-naumi-import':'1'},body:JSON.stringify(body),signal});
 const v=await r.json();
 if(!r.ok)throw Error(formatErr(v.error));
 return v;
}
function chunk(list,size=20){const out=[];for(let i=0;i<list.length;i+=size)out.push(list.slice(i,i+size));return out;}

export function installSessionImportUI(ctx,React){
 return ctx.inject(['slots','layout','workspaces','uiWorkspace','sessions'],scope=>{
  const h=React.createElement,{useState,useEffect,useRef,useMemo,useSyncExternalStore}=React;
  const wsSubscribe=fn=>scope.workspaces.list.subscribe(fn),wsSnapshot=()=>scope.workspaces.list.getSnapshot();
  function ImportPage(){
   const [items,setItems]=useState([]);
   const [counts,setCounts]=useState({all:0});
   const [next,setNext]=useState(null);
   const [provider,setProvider]=useState('all');
   const [viewMode,setViewMode]=useState('sessions');
   const [query,setQuery]=useState('');
   const [sourceId,setSourceId]=useState(null);
   const [selectedIds,setSelectedIds]=useState(()=>new Set());
   const [preview,setPreview]=useState(null);
   const [error,setError]=useState('');
   const [loading,setLoading]=useState(false);
   const [busy,setBusy]=useState(false);
   const [ack,setAck]=useState(false);
   const [batchAck,setBatchAck]=useState(true);
   const [batchMode,setBatchMode]=useState('source-cwd');
   const [batchProgress,setBatchProgress]=useState(null);
   const [batchReport,setBatchReport]=useState(null);
   const [manualWorkspace,setWorkspace]=useState(null);
   const [fallbackWorkspace,setFallbackWorkspace]=useState('');
   const [fixedWorkspace,setFixedWorkspace]=useState('');
   const [epoch,setEpoch]=useState(0);
   const [warning,setWarning]=useState(false);
   const flight=useRef(false),generation=useRef(0);
   const catalog=useSyncExternalStore(wsSubscribe,wsSnapshot,wsSnapshot),workspaces=catalog.items;


   useEffect(()=>{
    const ac=new AbortController();setLoading(true);setError('');
    request({action:'discover',provider,limit:80},ac.signal).then(v=>{
     setItems(v.items);setNext(v.nextOffset);setWarning(v.warnings.length>0);
     if(v.counts)setCounts(v.counts);
    }).catch(e=>{if(!ac.signal.aborted)setError(e.message);}).finally(()=>{if(!ac.signal.aborted)setLoading(false);});
    return()=>ac.abort();
   },[epoch,provider]);

   const activeItem=useMemo(()=>items.find(i=>i.id===sourceId)??null,[items,sourceId]);
   const workspaceId=manualWorkspace??activeItem?.matchedWorkspaceId??workspaces[0]?.workspaceId??'';
   const effectivePreviewWs=workspaceId&&workspaceId!==AUTO_WS?workspaceId:undefined;
   const batchWorkspace=batchMode==='source-cwd'?fallbackWorkspace:fixedWorkspace;

   useEffect(()=>{
    const ac=new AbortController(),g=++generation.current;
    setPreview(null);setAck(false);
    if(sourceId){
     request({action:'preview',sourceId,workspaceId:effectivePreviewWs},ac.signal).then(v=>{
      if(g!==generation.current)return;
      setPreview(v);
      if(manualWorkspace===null&&v.matchedWorkspaceId&&workspaceId!==v.matchedWorkspaceId)setWorkspace(v.matchedWorkspaceId);
      else if(manualWorkspace===null&&!workspaceId&&v.cwdExists)setWorkspace(AUTO_WS);
     }).catch(e=>{if(!ac.signal.aborted)setError(e.message);});
    }
    return()=>ac.abort();
   },[sourceId,effectivePreviewWs,epoch]);

   const shown=useMemo(()=>items.filter(i=>!query||[i.title,i.cwd,i.cwdName,i.sourceSessionId,providerLabel(i.provider)].join(' ').toLocaleLowerCase().includes(query.toLocaleLowerCase())),[items,query]);
   const selectableShown=useMemo(()=>shown.filter(i=>!i.unreadable),[shown]);
   const allShownSelected=selectableShown.length>0&&selectableShown.every(i=>selectedIds.has(i.id));

   const projectGroups=useMemo(()=>{
    const map=new Map();
    for(const item of shown){
     const key=item.cwd?item.cwd.replace(/[\\/]+$/,'').toLowerCase():'__no_cwd__';
     let g=map.get(key);
     if(!g){g={key,cwd:item.cwd||'',name:item.cwdName||'未记录项目目录',cwdExists:item.cwdExists,matchedWorkspaceId:item.matchedWorkspaceId,items:[]};map.set(key,g);}
     g.items.push(item);
    }
    return [...map.values()].sort((a,b)=>b.items[0].modifiedAt.localeCompare(a.items[0].modifiedAt));
   },[shown]);

   const selectedList=useMemo(()=>items.filter(i=>selectedIds.has(i.id)&&!i.unreadable),[items,selectedIds]);
   const selectedProjects=useMemo(()=>{
    const map=new Map();
    for(const i of selectedList){
     if(!i.cwd)continue;
     const k=i.cwd.replace(/[\\/]+$/,'').toLowerCase();
     if(!map.has(k))map.set(k,{cwd:i.cwd,name:i.cwdName||i.cwd,cwdExists:i.cwdExists,matchedWorkspaceId:i.matchedWorkspaceId});
    }
    const list=[...map.values()];
    return {total:list.length,creatable:list.filter(p=>p.cwdExists&&!p.matchedWorkspaceId).length,matched:list.filter(p=>p.matchedWorkspaceId).length,missing:list.filter(p=>!p.cwdExists).length};
   },[selectedList]);

   const toggleOne=(id,checked)=>setSelectedIds(prev=>{const nextSet=new Set(prev);if(checked)nextSet.add(id);else nextSet.delete(id);return nextSet;});
   const toggleMany=(ids,checked)=>setSelectedIds(prev=>{const nextSet=new Set(prev);for(const id of ids){if(checked)nextSet.add(id);else nextSet.delete(id);}return nextSet;});

   const more=async()=>{
    if(flight.current||next===null)return;
    flight.current=true;setLoading(true);
    try{
     const v=await request({action:'discover',provider,offset:next,limit:80});
     setItems(a=>[...new Map([...a,...v.items].map(x=>[x.id,x])).values()]);
     setNext(v.nextOffset);
    }catch(e){setError(e.message);}finally{flight.current=false;setLoading(false);}
   };

   const moreMessages=async()=>{
    if(flight.current||!preview)return;
    flight.current=true;setBusy(true);const g=generation.current;
    try{
     const v=await request({action:'preview',sourceId,workspaceId:effectivePreviewWs,offset:preview.nextOffset});
     if(g!==generation.current)return;
     if(v.fingerprint!==preview.fingerprint)throw Error('来源已更新，请重新预览');
     setPreview(p=>({...v,messages:[...p.messages,...v.messages]}));
    }catch(e){setError(e.message);}finally{flight.current=false;setBusy(false);}
   };

   const runSingle=async()=>{
    if(flight.current||!preview||!workspaceId)return;
    flight.current=true;setBusy(true);setError('');
    try{
     const useSourceWorkspace=workspaceId===AUTO_WS;
     const payload={action:'import',sourceId,fingerprint:preview.fingerprint,acknowledgePartial:ack,...(useSourceWorkspace?{useSourceWorkspace:true}:{workspaceId})};
     const result=await request(payload);
     await scope.sessions.refresh();
     if(!scope.sessions.list.getSnapshot().byId[result.sessionId])throw Error('会话已保存，目录刷新未完成，请重试');
     if(result.workspaceId)setWorkspace(result.workspaceId);
     scope.layout.beginNavigation?.();
     scope.uiWorkspace.openSession(result.sessionId);
    }catch(e){setError(e.message);}finally{flight.current=false;setBusy(false);}
   };

   const runBatchImport=async()=>{
    if(flight.current||!selectedList.length)return;
    const useSourceWorkspace=batchMode==='source-cwd';
    const fallbackWs=batchWorkspace||undefined;
    if(!useSourceWorkspace&&!fallbackWs){setError('请先选择一个目标工作区');return;}
    flight.current=true;setBusy(true);setError('');setBatchReport(null);
    const ids=selectedList.map(i=>i.id),batches=chunk(ids,20);
    const agg={kind:'import',total:ids.length,imported:0,existing:0,failed:0,createdWorkspaces:[],results:[]};
    const seenWs=new Set();
    try{
     let done=0;
     setBatchProgress({done:0,total:ids.length,label:'正在批量导入会话…'});
     for(const slice of batches){
      const res=await request({action:'batch-import',sourceIds:slice,useSourceWorkspace,...(fallbackWs?{workspaceId:fallbackWs}:{}),acknowledgePartial:batchAck});
      agg.imported+=res.imported;agg.existing+=res.existing;agg.failed+=res.failed;
      for(const w of res.createdWorkspaces??[]){if(!seenWs.has(w.workspaceId)){seenWs.add(w.workspaceId);agg.createdWorkspaces.push(w);}}
      agg.results.push(...(res.results??[]));
      done+=slice.length;
      setBatchProgress({done,total:ids.length,label:`已处理 ${done} / ${ids.length} 个会话…`});
     }
     await scope.sessions.refresh();
     setBatchReport(agg);
     setEpoch(n=>n+1);
    }catch(e){setError(e.message);}finally{flight.current=false;setBusy(false);setBatchProgress(null);}
   };

   const runLinkWorkspaces=async()=>{
    if(flight.current||!selectedList.length)return;
    flight.current=true;setBusy(true);setError('');setBatchReport(null);
    const ids=selectedList.map(i=>i.id),batches=chunk(ids,20);
    const agg={kind:'workspaces',created:0,existing:0,unavailable:0,workspaces:[],skipped:[]};
    const seenWs=new Set();
    try{
     let done=0;
     setBatchProgress({done:0,total:ids.length,label:'正在关联原项目目录到工作区…'});
     for(const slice of batches){
      const res=await request({action:'link-workspaces',sourceIds:slice});
      for(const w of res.workspaces??[]){
       if(!seenWs.has(w.workspaceId)){seenWs.add(w.workspaceId);agg.workspaces.push(w);if(w.status==='created')agg.created++;else agg.existing++;}
      }
      agg.skipped.push(...(res.skipped??[]));
      done+=slice.length;
      setBatchProgress({done,total:ids.length,label:`已扫描 ${done} / ${ids.length} 个会话…`});
     }
     agg.unavailable=agg.skipped.length;
     setBatchReport(agg);
     setEpoch(n=>n+1);
    }catch(e){setError(e.message);}finally{flight.current=false;setBusy(false);setBatchProgress(null);}
   };

   const openImported=async sid=>{
    await scope.sessions.refresh();
    scope.layout.beginNavigation?.();
    scope.uiWorkspace.openSession(sid);
   };

   const partial=preview&&(preview.incompleteTailBytes||preview.stats.attachments||preview.stats.unsupported||preview.stats.offBranch);
   const showBatchPane=selectedList.length>1||(batchReport&&!sourceId);

   const renderRow=item=>h('div',{key:item.id,className:'nsi-row','data-selected':selectedIds.has(item.id)?'true':'false'},
    h('input',{type:'checkbox',className:'nsi-check','aria-label':'选择 '+item.title,disabled:busy||item.unreadable,checked:selectedIds.has(item.id),onChange:e=>{setBatchReport(null);toggleOne(item.id,e.target.checked);}}),
    h('button',{type:'button',className:'nsi-source','aria-pressed':sourceId===item.id&&!showBatchPane,disabled:busy||item.unreadable,onClick:()=>{setError('');setBatchReport(null);if(item.id!==sourceId)setWorkspace(null);setSourceId(item.id);if(selectedIds.size>1)setSelectedIds(new Set());}},
     h('div',null,
      h('span',{className:'nsi-provider','data-provider':item.provider},providerLabel(item.provider)),
      h('time',null,new Date(item.modifiedAt).toLocaleDateString())
     ),
     h('strong',null,item.title),
     h('div',{className:'nsi-cwd-line'},
      h('span',{className:'nsi-cwd',title:item.cwd},item.cwdName||item.cwd||'未记录目录'),
      item.matchedWorkspaceId?h('span',{className:'nsi-tag nsi-tag-ok'},'已关联'):item.cwdExists?h('span',{className:'nsi-tag nsi-tag-new'},'可自动建区'):null
     )
    )
   );

   return h('main',{className:'nsi','aria-label':'导入会话'},
    h('header',{className:'nsi-head'},
     h('h1',null,'导入会话'),
     h('div',{className:'nsi-head-actions'},
      selectedList.length>0&&h('button',{type:'button',disabled:busy,onClick:()=>{setSelectedIds(new Set());setBatchReport(null);}},`取消选择 (${selectedList.length})`),
      h('button',{type:'button',disabled:busy||loading,onClick:()=>{setError('');setEpoch(n=>n+1);}},'刷新')
     )
    ),
    error&&h('div',{className:'nsi-error',role:'alert'},error),
    h('div',{className:'nsi-layout'},
     h('aside',{className:'nsi-sources'},
      h('div',{className:'nsi-filters'},...PROVIDER_META.map(p=>h('button',{key:p.id,type:'button','aria-pressed':provider===p.id,onClick:()=>{setProvider(p.id);setBatchReport(null);}},
       p.label,
       counts[p.id]>0&&h('span',{className:'nsi-count'},counts[p.id])
      ))),
      h('input',{className:'nsi-search','aria-label':'搜索本机会话',placeholder:'搜索会话标题、项目目录或 ID',value:query,onChange:e=>setQuery(e.target.value)}),
      h('div',{className:'nsi-toolbar'},
       h('label',{className:'nsi-select-all'},
        h('input',{type:'checkbox',disabled:busy||!selectableShown.length,checked:allShownSelected,onChange:e=>{setBatchReport(null);toggleMany(selectableShown.map(i=>i.id),e.target.checked);}}),
        h('span',null,selectedList.length?`已选 ${selectedList.length} 项`:`全选当前 (${selectableShown.length})`)
       ),
       h('div',{className:'nsi-view-toggle'},
        h('button',{type:'button','aria-pressed':viewMode==='sessions',onClick:()=>setViewMode('sessions')},'按会话'),
        h('button',{type:'button','aria-pressed':viewMode==='projects',onClick:()=>setViewMode('projects')},'按项目')
       )
      ),
      h('div',{className:'nsi-list'},
       viewMode==='sessions'
        ?shown.map(renderRow)
        :projectGroups.map(g=>{
          const selectable=g.items.filter(i=>!i.unreadable),allChecked=selectable.length>0&&selectable.every(i=>selectedIds.has(i.id));
          return h('div',{key:g.key,className:'nsi-group'},
           h('div',{className:'nsi-group-head'},
            h('label',{className:'nsi-group-title',title:g.cwd},
             h('input',{type:'checkbox',disabled:busy||!selectable.length,checked:allChecked,onChange:e=>{setBatchReport(null);toggleMany(selectable.map(i=>i.id),e.target.checked);}}),
             h('strong',null,g.name),
             h('span',{className:'nsi-group-count'},`${g.items.length}`)
            ),
            g.matchedWorkspaceId?h('span',{className:'nsi-tag nsi-tag-ok'},'已关联'):g.cwdExists?h('span',{className:'nsi-tag nsi-tag-new'},'可自动建区'):h('span',{className:'nsi-tag'},'无目录')
           ),
           ...g.items.map(renderRow)
          );
         }),
       !shown.length&&h('div',{className:'nsi-empty',role:'status'},loading?'正在扫描本机 Agent 会话…':'没有匹配的本机会话'),
       next!==null&&h('button',{type:'button',className:'nsi-more',disabled:loading||busy,onClick:more},loading?'读取中…':'加载更多会话'),
       warning&&h('div',{className:'nsi-warning'},'部分目录未读取，请刷新重试')
      )
     ),
     h('section',{className:'nsi-preview'},
      showBatchPane
       ?h('div',{className:'nsi-batch'},
         h('div',{className:'nsi-preview-head'},
          h('h2',null,`批量导入与项目关联（已选 ${selectedList.length} 个会话）`),
          h('div',{className:'nsi-facts'},
           h('span',null,`涉及项目目录 ${selectedProjects.total} 个`),
           selectedProjects.creatable>0&&h('span',null,`将按原名新建工作区 ${selectedProjects.creatable} 个`),
           selectedProjects.matched>0&&h('span',null,`复用已有工作区 ${selectedProjects.matched} 个`),
           selectedProjects.missing>0&&h('span',null,`目录已移动/不存在 ${selectedProjects.missing} 个`)
          )
         ),
         h('div',{className:'nsi-batch-body'},
          h('div',{className:'nsi-batch-options'},
           h('label',{className:'nsi-radio'},
            h('input',{type:'radio',name:'nsi-batch-mode',checked:batchMode==='source-cwd',disabled:busy,onChange:()=>setBatchMode('source-cwd')}),
            h('div',null,h('strong',null,'按各会话原项目目录自动关联 / 新建工作区（推荐）'),h('span',null,'存在本地目录的项目按原文件夹名称自动添加到 Naumi 工作区；已存在的工作区直接复用，不重复创建。'))
           ),
           h('label',{className:'nsi-radio'},
            h('input',{type:'radio',name:'nsi-batch-mode',checked:batchMode==='fixed',disabled:busy,onChange:()=>setBatchMode('fixed')}),
            h('div',null,h('strong',null,'统一导入到同一个指定工作区'),h('span',null,'所有选中会话集中归档到下方选中的 Naumi 工作区。'))
           ),
           h('div',{className:'nsi-target'},
            h('label',null,batchMode==='source-cwd'?'兜底工作区（当会话未记录目录或原目录已删除时使用，可选）':'目标工作区',
             h('select',{'aria-label':'批量目标工作区',disabled:busy,value:batchWorkspace,onChange:e=>(batchMode==='source-cwd'?setFallbackWorkspace:setFixedWorkspace)(e.target.value)},
              h('option',{value:''},batchMode==='source-cwd'?'不设置兜底（跳过无目录会话）':'选择工作区'),
              ...workspaces.map(w=>h('option',{key:w.workspaceId,value:w.workspaceId},w.title??w.path))
             )
            )
           ),
           h('label',{className:'nsi-ack'},
            h('input',{type:'checkbox',checked:batchAck,disabled:busy,onChange:e=>setBatchAck(e.target.checked)}),
            '批量确认快照范围：包含附件占位、其他分支或未支持记录的会话一并按只读快照导入，不修改原文件。'
           )
          ),
          batchProgress&&h('div',{className:'nsi-progress',role:'status'},
           h('div',{className:'nsi-progress-bar'},h('div',{style:{width:`${Math.round((batchProgress.done/Math.max(1,batchProgress.total))*100)}%`}})),
           h('span',null,batchProgress.label)
          ),
          batchReport&&batchReport.kind==='import'&&h('div',{className:'nsi-report'},
           h('div',{className:'nsi-report-summary'},
            h('span',{className:'nsi-stat-ok'},`新导入 ${batchReport.imported}`),
            h('span',null,`已存在 ${batchReport.existing}`),
            h('span',null,`新建工作区 ${batchReport.createdWorkspaces.length}`),
            batchReport.failed>0&&h('span',{className:'nsi-stat-err'},`跳过/失败 ${batchReport.failed}`)
           ),
           h('div',{className:'nsi-report-list'},...batchReport.results.map(r=>h('div',{key:r.sourceId,className:'nsi-report-item'},
            h('div',null,
             h('span',{className:'nsi-provider','data-provider':r.provider},providerLabel(r.provider)),
             h('strong',null,r.title||r.sourceId.slice(0,12)),
             r.workspaceTitle&&h('span',{className:'nsi-cwd'},'→ '+r.workspaceTitle+(r.createdWorkspace?'（新建）':''))
            ),
            r.status==='failed'
             ?h('span',{className:'nsi-stat-err'},formatErr(r.error))
             :h('button',{type:'button',className:'nsi-link-btn',onClick:()=>openImported(r.sessionId)},r.status==='existing'?'打开已有':'打开会话')
           )))
          ),
          batchReport&&batchReport.kind==='workspaces'&&h('div',{className:'nsi-report'},
           h('div',{className:'nsi-report-summary'},
            h('span',{className:'nsi-stat-ok'},`新建工作区 ${batchReport.created}`),
            h('span',null,`已关联 ${batchReport.existing}`),
            batchReport.unavailable>0&&h('span',{className:'nsi-stat-err'},`无有效目录 ${batchReport.unavailable}`)
           ),
           h('div',{className:'nsi-report-list'},...batchReport.workspaces.map(w=>h('div',{key:w.workspaceId,className:'nsi-report-item'},
            h('div',null,h('strong',null,w.title),h('span',{className:'nsi-cwd'},w.path)),
            h('span',{className:w.status==='created'?'nsi-stat-ok':''},w.status==='created'?'已新建':'已存在')
           )))
          )
         ),
         h('footer',{className:'nsi-import'},
          h('button',{type:'button',disabled:busy||!selectedList.length,onClick:runLinkWorkspaces},busy?'处理中…':'仅添加项目工作区'),
          h('button',{type:'button',className:'nsi-primary',disabled:busy||!selectedList.length||(batchMode==='fixed'&&!batchWorkspace),onClick:runBatchImport},busy?'导入中…':`批量导入（${selectedList.length} 个会话）`)
         )
        )
       :!preview
        ?h('div',{className:'nsi-empty',role:'status'},sourceId?'正在读取会话…':'选择一个会话预览，或勾选左侧复选框进行批量导入 / 项目关联')
        :h(React.Fragment,null,
          h('div',{className:'nsi-preview-head'},
           h('div',null,
            h('h2',null,preview.title),
            h('div',{className:'nsi-facts'},
             preview.snapshotStatus==='imported'&&h('span',null,'已导入快照'),
             preview.snapshotStatus==='pending'&&h('span',null,'恢复上次导入'),
             preview.sourceStatus==='changed'&&h('span',null,'来源已有后续更新'),
             preview.sourceStatus==='unavailable'&&h('span',null,'原来源暂不可读'),
             h('span',null,providerLabel(preview.provider)),
             h('span',null,preview.messageCount+' 条记录'),
             preview.cwd&&h('span',{title:preview.cwd},'目录：'+(preview.cwdName||preview.cwd)),
             preview.stats.reasoning>0&&h('span',null,'隐藏思考未导入'),
             preview.stats.metadata>0&&h('span',null,'运行配置未继承')
            )
           )
          ),
          h('div',{className:'nsi-messages'},
           ...preview.messages.map((m,i)=>h('article',{key:m.line+':'+i,className:'nsi-message','data-role':m.role},
            h('header',null,m.role==='user'?'用户':'助手',h('time',null,m.time?new Date(m.time).toLocaleString():'')),
            ...m.blocks.map((b,j)=>b.kind==='tool-call'||b.kind==='tool-result'
             ?h('details',{key:j},h('summary',null,b.kind==='tool-call'?'历史工具 · '+b.name:'历史结果'+(b.isError?' · 错误':'')),h('pre',null,b.text),b.previewTruncated&&h('span',null,'预览节选 · 原文 '+b.sourceChars+' 字符'))
             :h('div',{key:j},h('pre',{'data-kind':b.kind},b.text),b.previewTruncated&&h('span',null,'预览节选 · 原文 '+b.sourceChars+' 字符'))
            )
           )),
           preview.nextOffset!==null&&h('button',{type:'button',className:'nsi-more',disabled:busy,onClick:moreMessages},'更多记录')
          ),
          h('footer',{className:'nsi-import'},
           partial?h('label',{className:'nsi-ack'},
            h('input',{type:'checkbox',checked:ack,disabled:busy,onChange:e=>setAck(e.target.checked)}),
            '确认快照：',
            preview.stats.attachments>0?`附件占位 ${preview.stats.attachments}；`:'',
            preview.stats.offBranch>0?`其他分支未导入 ${preview.stats.offBranch}；`:'',
            preview.stats.unsupported>0?`不支持记录 ${preview.stats.unsupported}；`:'',
            preview.incompleteTailBytes>0?`未完成尾行 ${preview.incompleteTailBytes} 字节；`:''
           ):null,
           h('div',{className:'nsi-target'},
            h('label',null,'导入到',
             h('select',{'aria-label':'导入到工作区',disabled:busy,value:workspaceId,onChange:e=>setWorkspace(e.target.value)},
              h('option',{value:''},'选择工作区'),
              preview.cwdExists&&!preview.matchedWorkspaceId&&h('option',{value:AUTO_WS},`按原项目自动新建工作区：${preview.cwdName||preview.cwd}`),
              ...workspaces.map(w=>h('option',{key:w.workspaceId,value:w.workspaceId},w.title??w.path))
             )
            )
           ),
           h('button',{type:'button',className:'nsi-primary',disabled:busy||!workspaceId||!!partial&&!ack,onClick:runSingle},
            busy?'导入中…':preview.snapshotStatus==='imported'?'打开会话':preview.snapshotStatus==='pending'?'恢复并继续':'导入并继续'
           )
          )
         )
     )
    )
   );
  }
  function Entry({wide}){return h('button',{className:'nsi-entry',type:'button','aria-label':'导入会话',title:'导入会话',onClick:()=>scope.layout.selectPanel(SESSION_IMPORT_PANEL)},h('svg',{width:16,height:16,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.6,'aria-hidden':true},h('path',{d:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5'})),wide&&h('span',null,'导入会话'));}
  const panel=scope.slots.inject('main',()=>scope.slots.register({name:'main',key:SESSION_IMPORT_PANEL},ImportPage)),entry=scope.slots.inject('sidebar.footer.action',()=>scope.slots.register({name:'sidebar.footer.action',id:'naumi-session-import',order:80},Entry));
  return()=>{entry?.();panel?.();};
 });
}
