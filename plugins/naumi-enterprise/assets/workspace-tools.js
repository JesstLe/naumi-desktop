import {registerPaletteAction} from './command-palette-model.js';
import {openSessionInSideChat} from './side-chat-model.js';
import {
  WORKSPACE_TOOLS_ID,
  WORKSPACE_TOOLS_KIND,
  WORKSPACE_TOOLS_SWITCH_EVENT,
  statusChipForGit,
  formatCheckpointTime,
  diffApi,
  checkpointsApi,
  scriptsApi,
  worktreesApi,
  workspaceToolsErrorLabel,
} from './workspace-tools-model.js';

const ICON_PATHS={
  diff:'M12 3v18 M5 8h4 M7 6v4 M15 16h4',
  checkpoint:'M3 12a9 9 0 1 0 3-6.7L3 8 M3 3v5h5 M12 7v5l3 2',
  script:'m8 5 11 7-11 7V5Z',
  refresh:'M20 7v5h-5 M4 17v-5h5 M19 10a7 7 0 0 0-12-5L4 8 M5 14a7 7 0 0 0 12 5l3-3',
  branch:'M6 3v12 M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a9 9 0 0 1-9 9',
  undo:'M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 1 1 0 11H11',
  stop:'M6 6h12v12H6Z',
  plus:'M12 5v14 M5 12h14',
  trash:'M4 7h16 M10 11v6 M14 11v6 M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12 M9 7V4h6v3',
};

export function installWorkspaceToolsUI(ctx,React){
  return ctx.inject(['sidebarRight','sidebarRightTabs','sessions','uiWorkspace','layout','slots'],scope=>mountWorkspaceTools(scope,React));
}

function mountWorkspaceTools(ctx,React){
  const h=React.createElement;
  const {useEffect,useRef,useState}=React;
  const disposers=[];
  const add=d=>{if(typeof d==='function')disposers.push(d);};

  function ToolIcon({name,size=14}){
    return h('svg',{
      width:size,
      height:size,
      viewBox:'0 0 24 24',
      fill:'none',
      stroke:'currentColor',
      strokeWidth:1.75,
      strokeLinecap:'round',
      strokeLinejoin:'round',
      'aria-hidden':true,
    },h('path',{d:ICON_PATHS[name]??ICON_PATHS.diff}));
  }

  function openWorkspaceTools(subTab='diff'){
    try{
      ctx.sidebarRight.openTab(WORKSPACE_TOOLS_KIND,{params:{subTab}});
    }catch(err){
      console.error('Naumi workspace tools open:',err);
    }
    window.dispatchEvent(new CustomEvent(WORKSPACE_TOOLS_SWITCH_EVENT,{detail:{subTab}}));
  }

  // Register right-sidebar tab type
  add(ctx.sidebarRightTabs.register({
    id:WORKSPACE_TOOLS_ID,
    kind:WORKSPACE_TOOLS_KIND,
    priority:'extension',
    title:()=>'变更与工具',
    guide:[{id:'changes',order:27,title:()=>'变更与脚本'}],
  }));

  // Register 3 Command Palette actions (Ctrl+K)
  add(registerPaletteAction({
    id:'workspace-diff',
    title:'查看工作区变更与 Git 提交',
    subtitle:'审查逐行 Diff、单文件还原、一键 Commit 与创建 PR',
    keywords:['diff','git','commit','pr','review','变更','提交','审阅'],
    icon:'diff',
    order:30,
    when:({sessionId})=>Boolean(sessionId),
    run:()=>openWorkspaceTools('diff'),
  }));
  add(registerPaletteAction({
    id:'workspace-checkpoints',
    title:'轮次检查点与一键回滚',
    subtitle:'查看每轮文件改动，支持回滚对话并还原工作区文件',
    keywords:['checkpoint','revert','undo','rollback','检查点','回滚','撤销'],
    icon:'clock',
    order:31,
    when:({sessionId})=>Boolean(sessionId),
    run:()=>openWorkspaceTools('checkpoints'),
  }));
  add(registerPaletteAction({
    id:'workspace-scripts',
    title:'运行工作区快捷脚本',
    subtitle:'一键执行 naumi.json / package.json 常用脚本并查看实时日志',
    keywords:['script','run','npm','build','naumi.json','脚本','运行'],
    icon:'play',
    order:32,
    when:({sessionId})=>Boolean(sessionId),
    run:()=>openWorkspaceTools('scripts'),
  }));
  add(registerPaletteAction({
    id:'workspace-worktrees',
    title:'在独立 Git Worktree 中新建隔离线程',
    subtitle:'为并行开发创建独立分支目录，互不干扰并在主区或侧聊打开',
    keywords:['worktree','branch','isolate','git','隔离','分支','并行'],
    icon:'branch',
    order:33,
    when:({sessionId})=>Boolean(sessionId),
    run:()=>openWorkspaceTools('worktrees'),
  }));

  // ── Sub-view 1: Inline Diff Review & One-Click Git Commit/PR ──
  function DiffView({sessionId}){
    const [summary,setSummary]=useState(null);
    const [loading,setLoading]=useState(true);
    const [selectedPath,setSelectedPath]=useState('');
    const [fileDiff,setFileDiff]=useState(null);
    const [loadingDiff,setLoadingDiff]=useState(false);
    const [confirmDiscard,setConfirmDiscard]=useState('');
    const [commitMsg,setCommitMsg]=useState('');
    const [wantPush,setWantPush]=useState(false);
    const [wantPr,setWantPr]=useState(false);
    const [busy,setBusy]=useState(false);
    const [notice,setNotice]=useState('');
    const [error,setError]=useState('');

    const refresh=async()=>{
      setLoading(true);setError('');
      try{
        const res=await diffApi.summary(sessionId);
        setSummary(res);
        window.dispatchEvent(new CustomEvent('naumi:workspace-diff-updated',{detail:{sessionId,count:res?.totals?.files??0}}));
        setSelectedPath(prev=>{
          if(prev&&res.files?.some(f=>f.path===prev))return prev;
          return res.files?.[0]?.path??'';
        });
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setLoading(false);
      }
    };

    useEffect(()=>{void refresh();},[sessionId]);

    useEffect(()=>{
      if(!selectedPath||!summary?.isGitRepo){setFileDiff(null);return;}
      const ac=new AbortController();
      setLoadingDiff(true);
      void diffApi.file(sessionId,selectedPath,{signal:ac.signal})
        .then(res=>{if(!ac.signal.aborted)setFileDiff(res);})
        .catch(err=>{if(!ac.signal.aborted)setError(workspaceToolsErrorLabel(err));})
        .finally(()=>{if(!ac.signal.aborted)setLoadingDiff(false);});
      return()=>ac.abort();
    },[sessionId,selectedPath,summary?.totals?.files,summary?.totals?.added,summary?.totals?.deleted]);

    const handleDiscard=async relPath=>{
      setBusy(true);setError('');setNotice('');
      try{
        await diffApi.discard(sessionId,relPath);
        setConfirmDiscard('');
        setNotice(`已还原 ${relPath}`);
        await refresh();
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const handleSuggest=async()=>{
      setBusy(true);setError('');
      try{
        const res=await diffApi.suggestMessage(sessionId);
        if(res?.message)setCommitMsg(res.message);
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const handleCommit=async e=>{
      e.preventDefault();
      if(busy||!commitMsg.trim())return;
      setBusy(true);setError('');setNotice('');
      try{
        const res=await diffApi.commit({
          sessionId,
          message:commitMsg.trim(),
          push:wantPush,
          createPr:wantPr,
        });
        setCommitMsg('');
        const parts=[`已提交 ${res.sha}（${res.committedCount} 个文件）`];
        if(res.pushed)parts.push('已推送到远端');
        else if(res.pushError)parts.push(`推送失败：${res.pushError}`);
        if(res.prUrl)parts.push(`PR: ${res.prUrl}`);
        else if(res.prError)parts.push(res.prError);
        if(res.blockedSecrets?.length)parts.push(`已自动跳过敏感文件：${res.blockedSecrets.join(', ')}`);
        setNotice(parts.join(' · '));
        await refresh();
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    if(loading&&!summary)return h('div',{className:'naumi-wt-empty',role:'status'},'正在扫描工作区变更…');
    if(summary&&!summary.isGitRepo){
      return h('div',{className:'naumi-wt-empty'},
        h('strong',null,'当前目录不是 Git 仓库'),
        h('p',null,'普通目录的文件修改与一键回滚请在上方「检查点」标签页查看与还原。'),
      );
    }

    const files=summary?.files??[];
    return h('div',{className:'naumi-wt-diff'},
      h('div',{className:'naumi-wt-meta-bar'},
        h('span',{className:'naumi-wt-branch'},h(ToolIcon,{name:'branch',size:13}),summary?.branch||'HEAD'),
        h('span',{className:'naumi-wt-stat'},
          `${files.length} 个变更`,
          files.length>0&&h('span',{className:'naumi-wt-add'},`+${summary?.totals?.added??0}`),
          files.length>0&&h('span',{className:'naumi-wt-del'},`-${summary?.totals?.deleted??0}`),
        ),
        h('button',{type:'button',className:'naumi-wt-icon-btn',title:'刷新变更',disabled:loading,onClick:()=>void refresh()},h(ToolIcon,{name:'refresh',size:13})),
      ),
      notice&&h('div',{className:'naumi-wt-notice',role:'status'},notice),
      error&&h('div',{className:'naumi-wt-error',role:'alert'},error),
      files.length===0
        ?h('div',{className:'naumi-wt-empty'},h('strong',null,'工作区干净'),h('p',null,'当前分支没有任何未提交改动。'))
        :h(React.Fragment,null,
          h('div',{className:'naumi-wt-filelist',role:'listbox','aria-label':'已变更文件'},
            files.map(f=>{
              const chip=statusChipForGit(f.status);
              const active=f.path===selectedPath;
              return h('div',{
                key:f.path,
                className:'naumi-wt-file-row'+(active?' is-active':''),
                role:'option',
                'aria-selected':active,
                onClick:()=>setSelectedPath(f.path),
              },
              h('span',{className:'naumi-wt-chip','data-tone':chip.tone,title:chip.label},chip.code),
              h('span',{className:'naumi-wt-filepath',title:f.path},f.path),
              h('span',{className:'naumi-wt-filestat'},
                f.binary?'BIN':h(React.Fragment,null,f.added>0&&h('i',{className:'is-add'},`+${f.added}`),f.deleted>0&&h('i',{className:'is-del'},`-${f.deleted}`)),
              ),
              confirmDiscard===f.path
                ?h('span',{className:'naumi-wt-confirm',onClick:e=>e.stopPropagation()},
                  h('button',{type:'button',className:'is-danger',disabled:busy,onClick:()=>void handleDiscard(f.path)},'确认还原'),
                  h('button',{type:'button',disabled:busy,onClick:()=>setConfirmDiscard('')},'取消'),
                )
                :h('button',{
                  type:'button',
                  className:'naumi-wt-row-btn',
                  title:'丢弃此文件改动',
                  onClick:e=>{e.stopPropagation();setConfirmDiscard(f.path);},
                },'还原'),
              );
            }),
          ),
          h('div',{className:'naumi-wt-codebox'},
            loadingDiff
              ?h('div',{className:'naumi-wt-code-empty'},'加载 Diff 中…')
              :fileDiff?.binary
                ?h('div',{className:'naumi-wt-code-empty'},'二进制文件，暂不展示文本行差异。')
                :!fileDiff?.hunks?.length
                  ?h('div',{className:'naumi-wt-code-empty'},'无文本行差异。')
                  :fileDiff.hunks.map((hunk,hi)=>h('div',{key:hi,className:'naumi-wt-hunk'},
                    h('div',{className:'naumi-wt-hunk-head'},hunk.header),
                    hunk.lines.map((line,li)=>h('div',{key:li,className:'naumi-wt-line','data-line-type':line.type},
                      h('span',{className:'naumi-wt-ln'},line.oldLine??''),
                      h('span',{className:'naumi-wt-ln'},line.newLine??''),
                      h('span',{className:'naumi-wt-sign'},line.type==='add'?'+':line.type==='del'?'-':' '),
                      h('span',{className:'naumi-wt-text'},line.text),
                    )),
                  )),
          ),
          h('form',{className:'naumi-wt-commit',onSubmit:handleCommit},
            h('div',{className:'naumi-wt-commit-row'},
              h('input',{
                type:'text',
                placeholder:'输入 Git 提交说明（Commit message）…',
                value:commitMsg,
                disabled:busy,
                onChange:e=>setCommitMsg(e.target.value),
              }),
              h('button',{type:'button',className:'naumi-wt-ghost',disabled:busy,onClick:()=>void handleSuggest()},'自动生成'),
            ),
            h('div',{className:'naumi-wt-commit-foot'},
              h('label',null,h('input',{type:'checkbox',checked:wantPush,onChange:e=>setWantPush(e.target.checked)}),'同时推送'),
              h('label',null,h('input',{type:'checkbox',checked:wantPr,onChange:e=>{setWantPr(e.target.checked);if(e.target.checked)setWantPush(true);}}),'创建 PR'),
              h('button',{type:'submit',className:'naumi-wt-primary',disabled:busy||!commitMsg.trim()},busy?'处理中…':'一键提交'),
            ),
          ),
        ),
    );
  }

  // ── Sub-view 2: Turn Checkpoints & One-Click Revert ──
  function CheckpointsView({sessionId}){
    const [data,setData]=useState(null);
    const [loading,setLoading]=useState(true);
    const [confirmId,setConfirmId]=useState('');
    const [confirmMode,setConfirmMode]=useState('files-and-chat');
    const [busy,setBusy]=useState(false);
    const [notice,setNotice]=useState('');
    const [error,setError]=useState('');

    const refresh=async()=>{
      setLoading(true);setError('');
      try{
        setData(await checkpointsApi.list(sessionId));
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setLoading(false);
      }
    };
    useEffect(()=>{void refresh();},[sessionId]);

    const doRevert=async(cp,mode)=>{
      setBusy(true);setError('');setNotice('');
      try{
        const res=await checkpointsApi.revert({sessionId,checkpointId:cp.id,mode});
        setConfirmId('');
        if(mode==='files-and-chat'||mode==='chat-only'){
          // Fork cleanly at beforeSeq so original transcript is preserved and user lands right before that turn
          if(Number.isSafeInteger(res.beforeSeq)&&res.beforeSeq>=0&&ctx.sessions.fork){
            const rewoundId=await ctx.sessions.fork({sessionId,atSeq:res.beforeSeq,increaseTitle:true});
            ctx.layout.beginNavigation?.();
            ctx.uiWorkspace.openSession(rewoundId);
          }
        }
        const summaryText=mode==='chat-only'
          ?`已基于第 ${cp.turn} 轮前开启回滚会话（磁盘文件已保留）`
          :`已还原至第 ${cp.turn} 轮前（恢复 ${res.restoredCount} 个文件，移除 ${res.deletedCount} 个新增文件；可随时撤销）`;
        setNotice(summaryText);
        void diffApi.summary(sessionId).then(s=>window.dispatchEvent(new CustomEvent('naumi:workspace-diff-updated',{detail:{sessionId,count:s?.totals?.files??0}}))).catch(()=>{});
        await refresh();
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const doUndo=async()=>{
      setBusy(true);setError('');setNotice('');
      try{
        const res=await checkpointsApi.undo(sessionId);
        setNotice(`已撤销上次文件还原（恢复 ${res.restoredCount} 个文件，清理 ${res.deletedCount} 个文件）`);
        void diffApi.summary(sessionId).then(s=>window.dispatchEvent(new CustomEvent('naumi:workspace-diff-updated',{detail:{sessionId,count:s?.totals?.files??0}}))).catch(()=>{});
        await refresh();
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const list=[...(data?.checkpoints??[])].reverse();
    return h('div',{className:'naumi-wt-pane'},
      h('div',{className:'naumi-wt-meta-bar'},
        h('span',{className:'naumi-wt-stat'},`共 ${list.length} 个轮次检查点`),
        h('button',{type:'button',className:'naumi-wt-icon-btn',title:'刷新检查点',disabled:loading,onClick:()=>void refresh()},h(ToolIcon,{name:'refresh',size:13})),
      ),
      data?.hasUndoSafety&&h('div',{className:'naumi-wt-safety'},
        h('span',null,'已自动保存还原前的磁盘安全点'),
        h('button',{type:'button',disabled:busy,onClick:()=>void doUndo()},h(ToolIcon,{name:'undo',size:13}),'撤销上次还原'),
      ),
      notice&&h('div',{className:'naumi-wt-notice',role:'status'},notice),
      error&&h('div',{className:'naumi-wt-error',role:'alert'},error),
      loading&&!data
        ?h('div',{className:'naumi-wt-empty',role:'status'},'读取检查点记录…')
        :list.length===0
          ?h('div',{className:'naumi-wt-empty'},
            h('strong',null,'暂无轮次检查点'),
            h('p',null,'本会话每次对话执行前后会自动记录工作区快照，方便你随时一键回到任意一轮之前。'),
          )
          :h('div',{className:'naumi-wt-cp-list'},
            list.map(cp=>h('article',{key:cp.id,className:'naumi-wt-cp-card','data-checkpoint-id':cp.id},
              h('div',{className:'naumi-wt-cp-head'},
                h('strong',null,`第 ${cp.turn} 轮`),
                h('span',{className:'naumi-wt-cp-time'},formatCheckpointTime(cp.createdAt)),
                h('span',{className:'naumi-wt-cp-count'},cp.changedFiles.length?`${cp.changedFiles.length} 个文件变动`:'无文件变动'),
              ),
              h('p',{className:'naumi-wt-cp-prompt'},cp.promptPreview),
              cp.changedFiles.length>0&&h('div',{className:'naumi-wt-cp-files'},
                cp.changedFiles.slice(0,8).map(f=>h('span',{key:f.path,className:'naumi-wt-cp-file','data-kind':f.kind},
                  (f.kind==='added'?'+ ':f.kind==='deleted'?'- ':'~ ')+f.path,
                )),
                cp.changedFiles.length>8&&h('span',{className:'naumi-wt-cp-more'},`+${cp.changedFiles.length-8}`),
              ),
              confirmId===cp.id
                ?h('div',{className:'naumi-wt-cp-confirm'},
                  h('span',null,confirmMode==='chat-only'?'确认回滚到此轮前（保留磁盘文件）？':'确认回滚对话并还原工作区文件至此轮前？'),
                  h('div',{className:'naumi-wt-cp-actions'},
                    h('button',{type:'button',className:'naumi-wt-primary',disabled:busy,onClick:()=>void doRevert(cp,confirmMode)},busy?'回滚中…':'确认执行'),
                    h('button',{type:'button',className:'naumi-wt-ghost',disabled:busy,onClick:()=>setConfirmId('')},'取消'),
                  ),
                )
                :h('div',{className:'naumi-wt-cp-actions'},
                  h('button',{
                    type:'button',
                    className:'naumi-wt-ghost',
                    disabled:busy,
                    onClick:()=>{setConfirmId(cp.id);setConfirmMode('files-and-chat');},
                  },'回滚对话 + 还原文件'),
                  h('button',{
                    type:'button',
                    className:'naumi-wt-ghost',
                    disabled:busy,
                    onClick:()=>{setConfirmId(cp.id);setConfirmMode('chat-only');},
                  },'仅回滚对话'),
                ),
            )),
          ),
    );
  }

  // ── Sub-view 3: Workspace Scripts (naumi.json + package.json) ──
  function ScriptsView({sessionId}){
    const [data,setData]=useState(null);
    const [loading,setLoading]=useState(true);
    const [adding,setAdding]=useState(false);
    const [name,setName]=useState('');
    const [command,setCommand]=useState('');
    const [description,setDescription]=useState('');
    const [selectedRunId,setSelectedRunId]=useState('');
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');

    const refresh=async({silent=false}={})=>{
      if(!silent)setLoading(true);
      try{
        const res=await scriptsApi.list(sessionId);
        setData(res);
        setSelectedRunId(prev=>prev||res.runs?.[0]?.runId||'');
      }catch(err){
        if(!silent)setError(workspaceToolsErrorLabel(err));
      }finally{
        if(!silent)setLoading(false);
      }
    };

    useEffect(()=>{void refresh();},[sessionId]);

    // Poll logs smoothly while any script run is active
    const hasRunning=Boolean(data?.runs?.some(r=>r.status==='running'));
    useEffect(()=>{
      if(!hasRunning)return;
      const timer=setInterval(()=>void refresh({silent:true}),900);
      return()=>clearInterval(timer);
    },[hasRunning,sessionId]);

    const handleRun=async scriptId=>{
      setBusy(true);setError('');
      try{
        const res=await scriptsApi.run(sessionId,scriptId);
        setSelectedRunId(res.run.runId);
        await refresh({silent:true});
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const handleStop=async runId=>{
      try{
        await scriptsApi.stop(runId);
        await refresh({silent:true});
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }
    };

    const handleSave=async e=>{
      e.preventDefault();
      if(busy||!name.trim()||!command.trim())return;
      setBusy(true);setError('');
      try{
        const res=await scriptsApi.save({
          sessionId,
          action:'upsert',
          script:{name:name.trim(),command:command.trim(),description:description.trim()},
        });
        setData(res);
        setName('');setCommand('');setDescription('');setAdding(false);
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const handleDelete=async scriptId=>{
      setBusy(true);setError('');
      try{
        setData(await scriptsApi.save({sessionId,action:'delete',scriptId}));
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const configured=data?.configured??[];
    const discovered=data?.discovered??[];
    const runs=data?.runs??[];
    const activeRun=runs.find(r=>r.runId===selectedRunId)??runs[0]??null;

    return h('div',{className:'naumi-wt-pane'},
      h('div',{className:'naumi-wt-meta-bar'},
        h('span',{className:'naumi-wt-stat'},`自定义 ${configured.length} · 自动识别 ${discovered.length}`),
        h('div',{className:'naumi-wt-inline-tools'},
          h('button',{type:'button',className:'naumi-wt-ghost',onClick:()=>setAdding(v=>!v)},h(ToolIcon,{name:'plus',size:13}),adding?'取消':'添加脚本'),
          h('button',{type:'button',className:'naumi-wt-icon-btn',title:'刷新脚本',disabled:loading,onClick:()=>void refresh()},h(ToolIcon,{name:'refresh',size:13})),
        ),
      ),
      error&&h('div',{className:'naumi-wt-error',role:'alert'},error),
      adding&&h('form',{className:'naumi-wt-add-script',onSubmit:handleSave},
        h('input',{placeholder:'脚本名称（如：运行单测 / 跑今日巡检）',value:name,maxLength:60,required:true,onChange:e=>setName(e.target.value)}),
        h('input',{placeholder:'执行命令（如：npm test 或 node scripts/run.mjs）',value:command,maxLength:500,required:true,onChange:e=>setCommand(e.target.value)}),
        h('input',{placeholder:'可选说明',value:description,maxLength:160,onChange:e=>setDescription(e.target.value)}),
        h('div',{className:'naumi-wt-add-foot'},
          h('small',null,'将保存到工作区根目录 naumi.json'),
          h('button',{type:'submit',className:'naumi-wt-primary',disabled:busy||!name.trim()||!command.trim()},'保存脚本'),
        ),
      ),
      h('div',{className:'naumi-wt-script-list'},
        configured.length>0&&h('div',{className:'naumi-wt-group-label'},'工作区快捷脚本（naumi.json）'),
        configured.map(sc=>{
          const running=runs.find(r=>r.scriptId===sc.id&&r.status==='running');
          return h('div',{key:sc.id,className:'naumi-wt-script-row'},
            h('div',{className:'naumi-wt-script-info'},
              h('strong',null,sc.name),
              h('code',null,sc.command),
              sc.description&&h('small',null,sc.description),
            ),
            h('div',{className:'naumi-wt-script-btns'},
              running
                ?h('button',{type:'button',className:'naumi-wt-stop',onClick:()=>void handleStop(running.runId)},h(ToolIcon,{name:'stop',size:12}),'停止')
                :h('button',{type:'button',className:'naumi-wt-run',disabled:busy,onClick:()=>void handleRun(sc.id)},h(ToolIcon,{name:'script',size:12}),'运行'),
              h('button',{type:'button',className:'naumi-wt-icon-btn',title:'删除脚本',onClick:()=>void handleDelete(sc.id)},h(ToolIcon,{name:'trash',size:13})),
            ),
          );
        }),
        discovered.length>0&&h('div',{className:'naumi-wt-group-label'},'自动识别（package.json）'),
        discovered.map(sc=>{
          const running=runs.find(r=>r.scriptId===sc.id&&r.status==='running');
          return h('div',{key:sc.id,className:'naumi-wt-script-row'},
            h('div',{className:'naumi-wt-script-info'},
              h('strong',null,sc.name),
              h('code',null,sc.description||sc.command),
            ),
            h('div',{className:'naumi-wt-script-btns'},
              running
                ?h('button',{type:'button',className:'naumi-wt-stop',onClick:()=>void handleStop(running.runId)},h(ToolIcon,{name:'stop',size:12}),'停止')
                :h('button',{type:'button',className:'naumi-wt-run',disabled:busy,onClick:()=>void handleRun(sc.id)},h(ToolIcon,{name:'script',size:12}),'运行'),
            ),
          );
        }),
        !loading&&configured.length===0&&discovered.length===0&&h('div',{className:'naumi-wt-empty'},
          h('strong',null,'还没有快捷脚本'),
          h('p',null,'点击上方「添加脚本」把常用命令保存进 naumi.json，之后一键触发运行。'),
        ),
      ),
      activeRun&&h('div',{className:'naumi-wt-console','data-run-status':activeRun.status},
        h('div',{className:'naumi-wt-console-head'},
          h('span',{className:'naumi-wt-run-badge','data-status':activeRun.status},
            activeRun.status==='running'?'运行中':activeRun.status==='completed'?'成功':activeRun.status==='stopped'?'已停止':`失败 (${activeRun.exitCode})`,
          ),
          h('strong',null,activeRun.name),
          activeRun.status==='running'&&h('button',{type:'button',className:'naumi-wt-stop',onClick:()=>void handleStop(activeRun.runId)},'停止'),
        ),
        h('pre',{className:'naumi-wt-console-log'},activeRun.output||'(等待输出…)'),
      ),
    );
  }

  // ── Sub-view 4: Per-Thread Isolated Git Worktrees ──
  function WorktreesView({sessionId}){
    const [data,setData]=useState(null);
    const [loading,setLoading]=useState(true);
    const [branchName,setBranchName]=useState('');
    const [busy,setBusy]=useState(false);
    const [confirmRemove,setConfirmRemove]=useState(null); // { path, dirtyCount }
    const [notice,setNotice]=useState('');
    const [error,setError]=useState('');

    const refresh=async()=>{
      setLoading(true);setError('');
      try{
        setData(await worktreesApi.list(sessionId));
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setLoading(false);
      }
    };
    useEffect(()=>{void refresh();},[sessionId]);

    const openWorktreeSession=async(worktreePath,placement='side')=>{
      const workspacesSvc=ctx.get?.('workspaces');
      let workspaceId='';
      if(workspacesSvc?.create){
        const createdWs=await workspacesSvc.create({path:worktreePath});
        workspaceId=createdWs?.workspaceId??createdWs?.workspace?.workspaceId??'';
      }
      const newSessionId=await ctx.sessions.create(workspaceId?{workspaceId}:{cwd:worktreePath});
      if(placement==='side'){
        openSessionInSideChat(ctx,newSessionId);
      }else{
        ctx.layout.beginNavigation?.();
        ctx.uiWorkspace.openSession(newSessionId);
      }
      return newSessionId;
    };

    const handleCreate=async placement=>{
      if(busy)return;
      setBusy(true);setError('');setNotice('');
      try{
        const created=await worktreesApi.create({sessionId,branchName:branchName.trim()});
        setBranchName('');
        await openWorktreeSession(created.worktreePath,placement);
        setNotice(`已创建隔离分支 ${created.branch} 并在${placement==='side'?'右侧侧聊':'主对话区'}打开`);
        await refresh();
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const handleOpenExisting=async(wt,placement)=>{
      if(busy)return;
      setBusy(true);setError('');
      try{
        await openWorktreeSession(wt.path,placement);
        setNotice(`已在${placement==='side'?'右侧侧聊':'主对话区'}打开分支 ${wt.branch}`);
      }catch(err){
        setError(workspaceToolsErrorLabel(err));
      }finally{
        setBusy(false);
      }
    };

    const handleRemove=async(wt,{force=false}={})=>{
      setBusy(true);setError('');setNotice('');
      try{
        const res=await worktreesApi.remove({
          sessionId,
          worktreePath:wt.path,
          force,
          deleteBranch:false,
        });
        setConfirmRemove(null);
        setNotice(`已清理隔离工作区 ${wt.branch}（分支保留在本地仓库）`);
        if(res?.ok)await refresh();
      }catch(err){
        if(err?.code==='WORKTREE_DIRTY_CONFIRM_REQUIRED'){
          setConfirmRemove({path:wt.path,dirtyCount:wt.dirtyCount||1});
        }else{
          setError(workspaceToolsErrorLabel(err));
        }
      }finally{
        setBusy(false);
      }
    };

    if(loading&&!data)return h('div',{className:'naumi-wt-empty',role:'status'},'正在读取 Git Worktree 列表…');
    if(data&&!data.isGitRepo){
      return h('div',{className:'naumi-wt-empty'},
        h('strong',null,'当前目录不是 Git 仓库'),
        h('p',null,'请在 Git 项目中使用独立 Worktree，为不同线程隔离分支与磁盘文件。'),
      );
    }

    const list=data?.worktrees??[];
    return h('div',{className:'naumi-wt-pane'},
      h('div',{className:'naumi-wt-meta-bar'},
        h('span',{className:'naumi-wt-branch'},
          h(ToolIcon,{name:'branch',size:13}),
          data?.currentBranch||'HEAD',
          data?.isIsolatedWorktree&&h('em',{className:'naumi-wt-iso-tag'},'隔离中'),
        ),
        h('span',{className:'naumi-wt-stat'},`共 ${list.length} 个工作区`),
        h('button',{type:'button',className:'naumi-wt-icon-btn',title:'刷新 Worktree',disabled:loading,onClick:()=>void refresh()},h(ToolIcon,{name:'refresh',size:13})),
      ),
      notice&&h('div',{className:'naumi-wt-notice',role:'status'},notice),
      error&&h('div',{className:'naumi-wt-error',role:'alert'},error),
      h('div',{className:'naumi-wt-create-box'},
        h('input',{
          type:'text',
          placeholder:'可选分支名（留空自动生成 naumi/wt-...）',
          value:branchName,
          maxLength:80,
          disabled:busy,
          onChange:e=>setBranchName(e.target.value),
        }),
        h('div',{className:'naumi-wt-create-actions'},
          h('button',{type:'button',className:'naumi-wt-primary',disabled:busy,onClick:()=>void handleCreate('side')},busy?'创建中…':'新建并在侧聊打开'),
          h('button',{type:'button',className:'naumi-wt-ghost',disabled:busy,onClick:()=>void handleCreate('main')},'在主区打开'),
        ),
      ),
      h('div',{className:'naumi-wt-list'},
        list.map(wt=>h('article',{key:wt.path,className:'naumi-wt-card'+(wt.isCurrent?' is-current':''),'data-worktree-branch':wt.branch},
          h('div',{className:'naumi-wt-card-head'},
            h('strong',null,wt.branch),
            wt.isMain&&h('span',{className:'naumi-wt-tag is-main'},'主目录'),
            !wt.isMain&&wt.isManaged&&h('span',{className:'naumi-wt-tag is-managed'},'独立隔离'),
            wt.isCurrent&&h('span',{className:'naumi-wt-tag is-current'},'当前会话'),
            wt.dirtyCount>0&&h('span',{className:'naumi-wt-tag is-dirty'},`${wt.dirtyCount} 改动`),
          ),
          h('code',{className:'naumi-wt-path',title:wt.path},wt.path),
          confirmRemove?.path===wt.path
            ?h('div',{className:'naumi-wt-cp-confirm'},
              h('span',null,`该 Worktree 有 ${confirmRemove.dirtyCount} 处未提交改动，确认强制清理？`),
              h('div',{className:'naumi-wt-cp-actions'},
                h('button',{type:'button',className:'naumi-wt-stop',disabled:busy,onClick:()=>void handleRemove(wt,{force:true})},'确认强制清理'),
                h('button',{type:'button',className:'naumi-wt-ghost',disabled:busy,onClick:()=>setConfirmRemove(null)},'取消'),
              ),
            )
            :h('div',{className:'naumi-wt-cp-actions'},
              !wt.isCurrent&&h('button',{type:'button',className:'naumi-wt-ghost',disabled:busy,onClick:()=>void handleOpenExisting(wt,'side')},'侧聊打开'),
              !wt.isCurrent&&h('button',{type:'button',className:'naumi-wt-ghost',disabled:busy,onClick:()=>void handleOpenExisting(wt,'main')},'主区打开'),
              wt.isManaged&&!wt.isCurrent&&h('button',{
                type:'button',
                className:'naumi-wt-row-btn',
                disabled:busy,
                onClick:()=>void handleRemove(wt,{force:false}),
              },'清理'),
            ),
        )),
      ),
    );
  }

  // Main right-sidebar tab component
  function WorkspaceToolsTab({sessionId,useTabInfo}){
    const {tab}=useTabInfo();
    const initialSub=tab?.navigation?.params?.subTab||'diff';
    const [subTab,setSubTab]=useState(initialSub);

    useEffect(()=>{
      const p=tab?.navigation?.params?.subTab;
      if(p&&['diff','checkpoints','scripts','worktrees'].includes(p))setSubTab(p);
    },[tab?.navigation?.revision]);

    useEffect(()=>{
      const onSwitch=e=>{
        const next=e?.detail?.subTab;
        if(next&&['diff','checkpoints','scripts','worktrees'].includes(next))setSubTab(next);
      };
      window.addEventListener(WORKSPACE_TOOLS_SWITCH_EVENT,onSwitch);
      return()=>window.removeEventListener(WORKSPACE_TOOLS_SWITCH_EVENT,onSwitch);
    },[]);

    return h('section',{className:'naumi-wt-root','data-naumi-workspace-tools':'true','data-active-subtab':subTab},
      h('nav',{className:'naumi-wt-tabs',role:'tablist','aria-label':'工作区工具'},
        ...[
          ['diff','变更','diff'],
          ['checkpoints','检查点','checkpoint'],
          ['scripts','脚本','script'],
          ['worktrees','隔离分支','branch'],
        ].map(([id,label,iconName])=>h('button',{
          key:id,
          type:'button',
          role:'tab',
          'aria-selected':subTab===id,
          className:'naumi-wt-tab'+(subTab===id?' is-active':''),
          onClick:()=>setSubTab(id),
        },h(ToolIcon,{name:iconName,size:13}),label)),
      ),
      h('div',{className:'naumi-wt-body'},
        subTab==='diff'&&h(DiffView,{sessionId}),
        subTab==='checkpoints'&&h(CheckpointsView,{sessionId}),
        subTab==='scripts'&&h(ScriptsView,{sessionId}),
        subTab==='worktrees'&&h(WorktreesView,{sessionId}),
      ),
    );
  }

  add(ctx.slots.inject('sidebar.right.pane.tab',()=>ctx.slots.register({
    name:'sidebar.right.pane.tab',
    key:WORKSPACE_TOOLS_ID,
  },WorkspaceToolsTab)));

  // Compact Header entry button ("变更")
  function HeaderChangesButton({sessionId}){
    const [count,setCount]=useState(0);
    const mountedRef=useRef(true);
    useEffect(()=>{
      mountedRef.current=true;
      const ac=new AbortController();
      void diffApi.summary(sessionId,{signal:ac.signal})
        .then(res=>{if(mountedRef.current)setCount(res?.totals?.files??0);})
        .catch(()=>{});
      const onUpdate=e=>{
        if(e?.detail?.sessionId===sessionId&&mountedRef.current)setCount(Number(e.detail.count)||0);
      };
      window.addEventListener('naumi:workspace-diff-updated',onUpdate);
      return()=>{mountedRef.current=false;ac.abort();window.removeEventListener('naumi:workspace-diff-updated',onUpdate);};
    },[sessionId]);

    return h('button',{
      type:'button',
      className:'naumi-browser-open naumi-wt-header-btn',
      'aria-label':'打开变更审阅、检查点与快捷脚本',
      title:'工作区变更审阅 · 检查点回滚 · 快捷脚本',
      onClick:()=>openWorkspaceTools('diff'),
    },h(ToolIcon,{name:'diff',size:14}),'变更',count>0&&h('span',{className:'naumi-wt-count-pill'},count));
  }

  add(ctx.slots.inject('conversation.session.header.actions',()=>ctx.slots.register({
    name:'conversation.session.header.actions',
    id:'naumi-workspace-tools-open',
    order:78,
  },HeaderChangesButton)));

  return()=>{
    for(const dispose of disposers.reverse()){
      try{dispose();}catch{}
    }
  };
}
