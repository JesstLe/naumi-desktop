/**
 * Remote progress & desktop-approval forwarding helpers for IM Gateway.
 * Keeps all formatting and target-selection logic pure and unit-testable.
 */

const STATUS_CMD_RE=/^(?:\/(?:status|progress|进度|状态)|进度|任务进度|工作进度)$/i;

export function isStatusCommand(text){
  if(typeof text!=='string')return false;
  return STATUS_CMD_RE.test(text.trim());
}

function shortText(text,max=44){
  const clean=String(text??'').replace(/\s+/g,' ').trim();
  if(!clean)return '未命名任务';
  return clean.length>max?clean.slice(0,max-1)+'…':clean;
}

const TASK_STATE_LABEL={
  queued:'排队中',
  starting:'启动中',
  running:'执行中',
  waiting:'等待中',
  completed:'已完成',
  failed:'执行失败',
  cancelled:'已取消',
  interrupted:'已中断',
};

/**
 * Format a concise Chinese progress report covering running Bot tasks, live desktop agents,
 * open approval/question prompts, and recent completed/failed tasks.
 */
export function formatRemoteProgressReport({tasks=[],bots=[],agents=[],openInteractions=[]}={}){
  const botNames=new Map(bots.map(b=>[b.id,b.name]));
  const lines=['📊 Naumi 实时工作进度'];

  const activeTasks=tasks.filter(t=>['queued','starting','running','waiting'].includes(t.status));
  const runningAgents=agents.filter(a=>a?.status==='running');

  lines.push('');
  lines.push(`▸ 正在执行（${activeTasks.length} 个 Bot 任务 / ${runningAgents.length} 个活跃会话）`);
  if(activeTasks.length===0&&runningAgents.length===0){
    lines.push('  当前全部空闲，没有正在运行的任务。');
  }else{
    for(const t of activeTasks.slice(0,6)){
      const who=botNames.get(t.targetBotId)||'Bot';
      const label=TASK_STATE_LABEL[t.status]??t.status;
      lines.push(`  • [${who}] ${shortText(t.task||t.title)}（${label}）`);
    }
    const taskSessionIds=new Set(activeTasks.map(t=>t.targetSessionId).filter(Boolean));
    for(const a of runningAgents.filter(a=>!taskSessionIds.has(a.id)).slice(0,4)){
      const title=a.session?.title||a.title||a.id;
      lines.push(`  • [桌面会话] ${shortText(title)}（运行中）`);
    }
  }

  const waiting=openInteractions.filter(i=>i?.state==='open');
  if(waiting.length>0){
    lines.push('');
    lines.push(`▸ 等待审批 / 确认（${waiting.length} 项）`);
    for(const w of waiting.slice(0,5)){
      const kind=w.type==='approval'?'工具审批':'待回答问题';
      const hint=w.type==='approval'?`/answer ${w.id} allow 或 reject`:`/answer ${w.id} 选项序号`;
      lines.push(`  • ${kind}（${hint}）`);
    }
  }

  const recent=tasks
    .filter(t=>['completed','failed','cancelled','interrupted'].includes(t.status))
    .slice(-5)
    .reverse();
  if(recent.length>0){
    lines.push('');
    lines.push('▸ 最近完成');
    for(const t of recent){
      const who=botNames.get(t.targetBotId)||'Bot';
      const mark=t.status==='completed'?'✅':t.status==='failed'?'❌':'⏹️';
      lines.push(`  ${mark} [${who}] ${shortText(t.task||t.title)}`);
    }
  }

  lines.push('');
  lines.push('提示：发送 /status 或「进度」随时刷新，发送 /stop 可停止当前回复。');
  return lines.join('\n');
}

/**
 * Pick the opted-in active direct IM binding authorized to receive desktop approval prompts.
 * Strictly opt-in (`forwardDesktopApprovals === true`) and restricted to verified direct bindings.
 */
export function selectDesktopApprovalTarget(store){
  if(!store?.bindings||!store?.connection)return null;
  for(const b of store.bindings()){
    if(!b?.active||b.chat?.kind!=='direct'||!b.forwardDesktopApprovals)continue;
    if(!Array.isArray(b.users)||b.users.length===0)continue;
    const c=store.connection(b.connectionId);
    if(!c?.enabled)continue;
    return {
      bindingId:b.id,
      bindingRevision:b.revision,
      connectionId:b.connectionId,
      chat:b.chat,
      userId:b.users[0],
    };
  }
  return null;
}
