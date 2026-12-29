/**
 * Client-side API helpers and view-model utilities for Workspace Tools:
 * - Inline Diff Review & One-Click Git Commit/PR
 * - Turn Checkpoints & Revert
 * - Workspace Scripts (naumi.json + package.json)
 */

export const WORKSPACE_TOOLS_ID='@naumi/dsh-workspace-tools';
export const WORKSPACE_TOOLS_KIND='changes';
export const WORKSPACE_TOOLS_SWITCH_EVENT='naumi:workspace-tools-tab';

export function statusChipForGit(status){
  switch(status){
    case 'added':
    case 'untracked':
      return {code:'A',label:'新增',tone:'add'};
    case 'deleted':
      return {code:'D',label:'删除',tone:'del'};
    case 'renamed':
      return {code:'R',label:'重命名',tone:'mod'};
    default:
      return {code:'M',label:'修改',tone:'mod'};
  }
}

export function formatCheckpointTime(iso){
  if(!iso)return '';
  try{
    return new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(iso));
  }catch{
    return '';
  }
}

async function jsonRequest(url,{method='GET',headers={},body,signal,fetcher=globalThis.fetch}={}){
  const res=await fetcher(url,{
    method,
    credentials:'same-origin',
    cache:'no-store',
    signal,
    headers:{
      ...(body!==undefined?{'Content-Type':'application/json'}:{}),
      ...headers,
    },
    ...(body!==undefined?{body:JSON.stringify(body)}:{}),
  });
  let data=null;
  try{data=await res.json();}catch{}
  if(!res.ok){
    const err=new Error(data?.error||`HTTP_${res.status}`);
    err.status=res.status;
    err.code=data?.error;
    throw err;
  }
  return data;
}

export const diffApi={
  summary:(sessionId,opts)=>jsonRequest('/naumi/workspace-diff?sessionId='+encodeURIComponent(sessionId),opts),
  file:(sessionId,relPath,opts)=>jsonRequest('/naumi/workspace-diff/file?'+new URLSearchParams({sessionId,path:relPath}),opts),
  discard:(sessionId,relPath,opts)=>jsonRequest('/naumi/workspace-diff/discard',{
    ...opts,method:'POST',headers:{'x-naumi-diff':'1'},body:{sessionId,path:relPath},
  }),
  suggestMessage:(sessionId,opts)=>jsonRequest('/naumi/workspace-diff/commit-message',{
    ...opts,method:'POST',headers:{'x-naumi-diff':'1'},body:{sessionId},
  }),
  commit:(payload,opts)=>jsonRequest('/naumi/workspace-diff/commit',{
    ...opts,method:'POST',headers:{'x-naumi-diff':'1'},body:payload,
  }),
};

export const checkpointsApi={
  list:(sessionId,opts)=>jsonRequest('/naumi/checkpoints?sessionId='+encodeURIComponent(sessionId),opts),
  revert:(payload,opts)=>jsonRequest('/naumi/checkpoints/revert',{
    ...opts,method:'POST',headers:{'x-naumi-checkpoints':'1'},body:payload,
  }),
  undo:(sessionId,opts)=>jsonRequest('/naumi/checkpoints/undo',{
    ...opts,method:'POST',headers:{'x-naumi-checkpoints':'1'},body:{sessionId},
  }),
};

export const scriptsApi={
  list:(sessionId,opts)=>jsonRequest('/naumi/workspace-scripts?sessionId='+encodeURIComponent(sessionId),opts),
  save:(payload,opts)=>jsonRequest('/naumi/workspace-scripts/save',{
    ...opts,method:'POST',headers:{'x-naumi-scripts':'1'},body:payload,
  }),
  run:(sessionId,scriptId,opts)=>jsonRequest('/naumi/workspace-scripts/run',{
    ...opts,method:'POST',headers:{'x-naumi-scripts':'1'},body:{sessionId,scriptId},
  }),
  stop:(runId,opts)=>jsonRequest('/naumi/workspace-scripts/stop',{
    ...opts,method:'POST',headers:{'x-naumi-scripts':'1'},body:{runId},
  }),
};

export const worktreesApi={
  list:(sessionId,opts)=>jsonRequest('/naumi/worktrees?sessionId='+encodeURIComponent(sessionId),opts),
  create:(payload,opts)=>jsonRequest('/naumi/worktrees/create',{
    ...opts,method:'POST',headers:{'x-naumi-worktrees':'1'},body:payload,
  }),
  remove:(payload,opts)=>jsonRequest('/naumi/worktrees/remove',{
    ...opts,method:'POST',headers:{'x-naumi-worktrees':'1'},body:payload,
  }),
};

export function workspaceToolsErrorLabel(err){
  const code=err?.code??err?.message??'';
  const map={
    DIFF_NOTHING_TO_COMMIT:'没有可提交的文件改动。',
    DIFF_SECRET_FILE_BLOCKED:'检测到敏感密钥或 .env 文件，已拦截提交以防泄露。',
    DIFF_INVALID_PATH:'文件路径无效。',
    CHECKPOINT_NOT_FOUND:'未找到对应的轮次检查点。',
    CHECKPOINT_WORKSPACE_MISSING:'工作区目录不存在，无法还原文件。',
    CHECKPOINT_NO_SAFETY_SNAPSHOT:'没有可撤销的文件回滚记录。',
    SCRIPTS_NOT_FOUND:'未找到该脚本，请刷新后重试。',
    SCRIPTS_LIMIT_EXCEEDED:'自定义脚本数量已达上限。',
    WORKTREE_NOT_GIT_REPO:'当前目录不是 Git 仓库，无法创建独立 Worktree。',
    WORKTREE_INVALID_BRANCH:'分支名格式无效（不能包含空格、.. 或以 - 开头）。',
    WORKTREE_BRANCH_EXISTS:'同名分支已存在，请换一个分支名。',
    WORKTREE_NO_COMMITS:'当前仓库尚未有初始提交，请先至少完成一次 Git Commit。',
    WORKTREE_DIRTY_CONFIRM_REQUIRED:'该 Worktree 仍有未提交改动，确认后再强制清理。',
    WORKTREE_REMOVE_FORBIDDEN:'仅允许清理 Naumi 创建在 .naumi-worktrees 内的隔离工作区。',
  };
  return map[code]||'操作未完成，请刷新后重试。';
}
