import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';

/**
 * Built-in Multi-Harness Catalog (aligned with T3 Code's full provider roster + OMP + Gemini + Custom ACP).
 * Every external harness defaults to `authMode: 'auto'` (smart BYOS-first: uses native CLI auth/models
 * automatically when signed in, and falls back to Naumi's unified shared Key/URL bridge when not signed in).
 */
export const BUILTIN_HARNESSES=Object.freeze([
  Object.freeze({
    id:'naumi',
    name:'Naumi 原生',
    shortName:'Naumi',
    category:'builtin',
    featured:true,
    protocol:'native',
    runtimeProtocol:'native',
    commands:[],
    description:'内置深度协作引擎，直接复用 Naumi 工具、权限、插件与模型链路',
    supportsSharedAuth:true,
    supportsNativeAuth:false,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:true,
    supportsInteractiveApproval:true,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#4f46e5',
  }),
  Object.freeze({
    id:'claude',
    name:'Claude Code',
    shortName:'Claude',
    category:'core',
    featured:true,
    protocol:'anthropic-messages',
    runtimeProtocol:'stream-json-bidi',
    commands:['claude'],
    versionArgs:['--version'],
    description:'Anthropic 官方 Claude Code CLI（双向 stream-json 常驻会话 + 实时审批 + 续接）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:true,
    supportsInteractiveApproval:true,
    supportsSteer:false,
    defaultEfforts:['low','medium','high','max'],
    accent:'#d97706',
  }),
  Object.freeze({
    id:'codex',
    name:'Codex CLI',
    shortName:'Codex',
    category:'core',
    featured:true,
    protocol:'openai-responses',
    runtimeProtocol:'app-server',
    commands:['codex'],
    versionArgs:['--version'],
    description:'OpenAI 官方 Codex CLI（codex app-server JSON-RPC 常驻 + 实时 Diff/审批/Steer）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:true,
    supportsInteractiveApproval:true,
    supportsSteer:true,
    defaultEfforts:['none','minimal','low','medium','high','xhigh'],
    accent:'#059669',
  }),
  Object.freeze({
    id:'pi',
    name:'Pi',
    shortName:'Pi',
    category:'core',
    featured:true,
    protocol:'openai-completions',
    runtimeProtocol:'rpc',
    commands:['pi'],
    versionArgs:['--version'],
    description:'Pi Coding Agent（--mode rpc 常驻会话 + Steer 插话 + 交互式审批 + 动态切模型）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:true,
    supportsInteractiveApproval:true,
    supportsSteer:true,
    defaultEfforts:['off','minimal','low','medium','high','xhigh','max'],
    accent:'#0284c7',
  }),
  Object.freeze({
    id:'omp',
    name:'OMP (Oh My Pi)',
    shortName:'OMP',
    category:'core',
    featured:true,
    protocol:'openai-completions',
    runtimeProtocol:'rpc',
    commands:['omp'],
    versionArgs:['--version'],
    description:'Oh My Pi 增强版 CLI（--mode rpc 常驻 + LSP / 多工具 / Steer / 审批）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:true,
    supportsInteractiveApproval:true,
    supportsSteer:true,
    defaultEfforts:['off','minimal','low','medium','high','xhigh','max','auto'],
    accent:'#7c3aed',
  }),
  Object.freeze({
    id:'opencode',
    name:'OpenCode',
    shortName:'OpenCode',
    category:'core',
    featured:false,
    protocol:'openai-completions',
    runtimeProtocol:'jsonl',
    commands:['opencode'],
    versionArgs:['--version'],
    description:'OpenCode 开源编程代理（run --format json + 隔离配置文件注入）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:false,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#2563eb',
  }),
  Object.freeze({
    id:'cursor',
    name:'Cursor Agent',
    shortName:'Cursor',
    category:'core',
    featured:false,
    protocol:'cursor',
    runtimeProtocol:'jsonl',
    commands:['cursor-agent','agent'],
    versionArgs:['--version'],
    description:'Cursor CLI Agent（stream-json 流式输出，支持原生登录或共享接口）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:false,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#0f172a',
  }),
  Object.freeze({
    id:'gemini',
    name:'Gemini CLI',
    shortName:'Gemini',
    category:'core',
    featured:false,
    protocol:'gemini',
    runtimeProtocol:'jsonl',
    commands:['gemini'],
    versionArgs:['--version'],
    description:'Google Gemini CLI（stream-json 流式 + 协议桥接共享 Key/URL）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:false,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#1d4ed8',
  }),
  Object.freeze({
    id:'copilot',
    name:'GitHub Copilot',
    shortName:'Copilot',
    category:'t3-ecosystem',
    featured:false,
    protocol:'acp',
    runtimeProtocol:'acp',
    commands:['copilot','github-copilot-cli'],
    acpArgs:['--acp'],
    versionArgs:['--version'],
    description:'GitHub Copilot CLI（ACP 协议 / 原生 Copilot 订阅）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:true,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#334155',
  }),
  Object.freeze({
    id:'kiro',
    name:'Kiro CLI',
    shortName:'Kiro',
    category:'t3-ecosystem',
    featured:false,
    protocol:'acp',
    runtimeProtocol:'acp',
    commands:['kiro-cli','kiro'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'Kiro CLI Agent（对标 T3 Code，标准 ACP JSON-RPC 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:true,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#9333ea',
  }),
  Object.freeze({
    id:'fx',
    name:'FX CLI',
    shortName:'FX',
    category:'t3-ecosystem',
    featured:false,
    protocol:'acp',
    runtimeProtocol:'acp',
    commands:['fx'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'FX Coding Agent（对标 T3 Code，标准 ACP JSON-RPC 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:true,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#0d9488',
  }),
  Object.freeze({
    id:'muse',
    name:'Muse Code',
    shortName:'Muse',
    category:'t3-ecosystem',
    featured:false,
    protocol:'acp',
    runtimeProtocol:'acp',
    commands:['muse'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'Muse Code Agent（对标 T3 Code，标准 ACP 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:true,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#be185d',
  }),
  Object.freeze({
    id:'antigravity',
    name:'Antigravity',
    shortName:'Antigravity',
    category:'t3-ecosystem',
    featured:false,
    protocol:'acp',
    runtimeProtocol:'acp',
    commands:['agy','antigravity'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'Google Antigravity CLI（对标 T3 Code，标准 ACP 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    supportsPersistentSession:false,
    supportsInteractiveApproval:true,
    supportsSteer:false,
    defaultEfforts:[],
    accent:'#0369a1',
  }),
]);

export const BUILTIN_HARNESS_MAP=new Map(BUILTIN_HARNESSES.map(h=>[h.id,h]));

const CLAUDE_DEFAULT_MODELS=Object.freeze([
  Object.freeze({id:'claude-sonnet-4-6',name:'Claude Sonnet 4.6',provider:'anthropic',efforts:['low','medium','high','max'],reasoning:true,isDefault:true}),
  Object.freeze({id:'claude-opus-4-6',name:'Claude Opus 4.6',provider:'anthropic',efforts:['low','medium','high','max'],reasoning:true}),
  Object.freeze({id:'claude-haiku-4-5',name:'Claude Haiku 4.5',provider:'anthropic',efforts:['low','medium','high'],reasoning:true}),
]);

const GEMINI_DEFAULT_MODELS=Object.freeze([
  Object.freeze({id:'gemini-2.5-pro',name:'Gemini 2.5 Pro',provider:'google',efforts:[],reasoning:true}),
  Object.freeze({id:'gemini-2.5-flash',name:'Gemini 2.5 Flash',provider:'google',efforts:[],reasoning:true,isDefault:true}),
]);

/**
 * Resolve effective execution auth mode (`'native'` or `'shared'`) given the configured mode (`'auto' | 'native' | 'shared'`).
 * - `'auto'` (default): BYOS-first — uses native CLI login/config whenever detected ready; otherwise transparently falls back to shared Key/URL bridge.
 */
export function resolveEffectiveAuthMode(configuredAuthMode,{nativeAuthReady=false,sharedReady=false,supportsNativeAuth=true}={}){
  if(!supportsNativeAuth)return 'shared';
  if(configuredAuthMode==='native')return 'native';
  if(configuredAuthMode==='shared')return 'shared';
  // 'auto' (smart mode)
  if(nativeAuthReady)return 'native';
  if(sharedReady)return 'shared';
  return 'native';
}

function isExecutableFile(filePath){
  try{
    const st=fs.statSync(filePath);
    if(!st.isFile())return false;
    if(process.platform!=='win32'){
      fs.accessSync(filePath,fs.constants.X_OK);
    }
    return true;
  }catch{
    return false;
  }
}

function extraSearchDirs(env=process.env){
  const home=os.homedir();
  if(process.platform==='win32'){
    const dirs=[
      env.APPDATA?path.join(env.APPDATA,'npm'):'',
      env.LOCALAPPDATA?path.join(env.LOCALAPPDATA,'cursor-agent'):'',
      env.LOCALAPPDATA?path.join(env.LOCALAPPDATA,'Programs','claude-code'):'',
      env.LOCALAPPDATA?path.join(env.LOCALAPPDATA,'Programs','opencode'):'',
      path.join(home,'.local','bin'),
      path.join(home,'.bun','bin'),
      path.join(home,'.cargo','bin'),
      path.join(home,'.opencode','bin'),
    ].filter(Boolean);
    return dirs;
  }
  return [
    path.join(home,'.local','bin'),
    path.join(home,'.bun','bin'),
    path.join(home,'.npm-global','bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
  ];
}

/**
 * Locate a CLI binary on PATH (and common user install locations).
 * On Windows prefers `.exe` or `.cmd` over `.ps1` so direct spawning works cleanly without shell quoting hazards.
 */
export function findCliBinary(commandOrPath,env=process.env){
  const raw=String(commandOrPath??'').trim();
  if(!raw)return null;
  const hasSep=raw.includes('/')||raw.includes('\\')||(process.platform==='win32'&&/^[a-zA-Z]:/.test(raw));
  const winExts=['.exe','.cmd','.bat','.com'];
  if(hasSep){
    if(isExecutableFile(raw))return path.resolve(raw);
    if(process.platform==='win32'&&!path.extname(raw)){
      for(const ext of winExts){
        const cand=raw+ext;
        if(isExecutableFile(cand))return path.resolve(cand);
      }
    }
    return null;
  }
  const pathEnv=env.PATH??env.Path??'';
  const dirs=[
    ...pathEnv.split(path.delimiter).map(s=>s.trim()).filter(Boolean),
    ...extraSearchDirs(env),
  ];
  const seen=new Set();
  for(const dir of dirs){
    const key=process.platform==='win32'?dir.toLowerCase():dir;
    if(seen.has(key))continue;
    seen.add(key);
    if(process.platform==='win32'){
      const hasExt=Boolean(path.extname(raw));
      const candidates=hasExt?[raw]:winExts.map(ext=>raw+ext);
      for(const name of candidates){
        const full=path.join(dir,name);
        if(isExecutableFile(full))return full;
      }
    }else{
      const full=path.join(dir,raw);
      if(isExecutableFile(full))return full;
    }
  }
  return null;
}

/**
 * Parse a Windows `.cmd` / `.bat` shim (npm / bun / custom wrapper) into direct `{ command, prefixArgs, env }`
 * so we can spawn with `shell: false` (eliminating cmd.exe escaping bugs on multiline/Chinese/JSON prompts
 * and allowing instant deterministic process termination).
 */
export function parseWindowsCmdShim(cmdPath,env=process.env,depth=0){
  if(depth>3||process.platform!=='win32'||!/\.(cmd|bat)$/i.test(cmdPath))return null;
  let text='';
  try{
    text=fs.readFileSync(cmdPath,'utf8');
  }catch{
    return null;
  }
  const dp0=path.dirname(cmdPath);
  const expand=str=>str
    .replace(/%~dp0\\?/gi,dp0+path.sep)
    .replace(/%dp0%\\?/gi,dp0+path.sep)
    .replace(/\\\\+/g,'\\');

  const extraEnv={};
  for(const line of text.split(/\r?\n/)){
    const m=line.match(/^\s*set\s+"([^"=\s]+)=([^"]*)"\s*$/i);
    if(m&&!/^(_prog|dp0|PATHEXT)$/i.test(m[1])){
      extraEnv[m[1]]=expand(m[2]);
    }
  }

  // Case 1: npm / bun JS shim: `"%_prog%"  "%dp0%\node_modules\...\cli.js" %*`
  const jsMatch=text.match(/"%_prog%"\s+"([^"]+\.(?:m?js|cjs))"\s+%\*/i);
  if(jsMatch){
    const scriptPath=path.normalize(expand(jsMatch[1]));
    if(fs.existsSync(scriptPath)){
      const wantsBun=/SET\s+"_prog=bun(?:\.exe)?"/i.test(text);
      const runtimeName=wantsBun?'bun':'node';
      const localBin=path.join(dp0,runtimeName+'.exe');
      const runtimeBin=isExecutableFile(localBin)
        ?localBin
        :(findCliBinary(runtimeName,env)??(runtimeName==='node'?process.execPath:null));
      if(runtimeBin){
        // Unwrap nested .cmd/.bat shims (e.g. omp.cmd -> bun.cmd -> bun.exe)
        if(/\.(cmd|bat)$/i.test(runtimeBin)){
          const nested=parseWindowsCmdShim(runtimeBin,env,depth+1);
          if(nested){
            return {
              command:nested.command,
              prefixArgs:[...nested.prefixArgs,scriptPath],
              env:{...nested.env,...extraEnv},
            };
          }
          return {
            command:env.ComSpec||'cmd.exe',
            prefixArgs:['/d','/s','/c',runtimeBin,scriptPath],
            env:extraEnv,
          };
        }
        return {command:runtimeBin,prefixArgs:[scriptPath],env:extraEnv};
      }
    }
  }

  // Case 2: Direct exe shim: `"%dp0%\...\claude.exe" %*` or `"D:\DEV\OpenCode\opencode.exe" %*`
  const exeMatch=text.match(/"([^"]+\.exe)"\s+%\*/i);
  if(exeMatch){
    const exePath=path.normalize(expand(exeMatch[1]));
    if(isExecutableFile(exePath)){
      return {command:exePath,prefixArgs:[],env:extraEnv};
    }
  }

  return null;
}

/**
 * Resolve the safest direct `{ command, prefixArgs, env, resolvedPath }` launch spec for a CLI.
 */
export function resolveCliLaunch(commandOrPath,env=process.env){
  const resolvedPath=findCliBinary(commandOrPath,env);
  if(!resolvedPath)return null;
  if(process.platform==='win32'&&/\.(cmd|bat)$/i.test(resolvedPath)){
    const unwrapped=parseWindowsCmdShim(resolvedPath,env);
    if(unwrapped){
      return {...unwrapped,resolvedPath};
    }
    return {
      command:env.ComSpec||'cmd.exe',
      prefixArgs:['/d','/s','/c',resolvedPath],
      env:{},
      resolvedPath,
      viaCmd:true,
    };
  }
  if(process.platform==='win32'&&/\.ps1$/i.test(resolvedPath)){
    return {
      command:'powershell.exe',
      prefixArgs:['-NoProfile','-ExecutionPolicy','Bypass','-File',resolvedPath],
      env:{},
      resolvedPath,
    };
  }
  return {command:resolvedPath,prefixArgs:[],env:{},resolvedPath};
}

function runCliCapture(launch,args,timeoutMs=4000,baseEnv=process.env){
  return new Promise(resolve=>{
    const env={...baseEnv,...launch.env};
    if(String(env.TERM??'').toLowerCase()==='dumb')delete env.TERM;
    let settled=false;
    const finish=val=>{if(!settled){settled=true;resolve(val);}};
    try{
      execFile(
        launch.command,
        [...launch.prefixArgs,...args],
        {env,timeout:timeoutMs,windowsHide:true,maxBuffer:512*1024},
        (err,stdout,stderr)=>{
          finish({
            ok:!err,
            stdout:String(stdout??''),
            stderr:String(stderr??''),
          });
        },
      );
    }catch{
      finish({ok:false,stdout:'',stderr:''});
    }
  });
}

function runVersionProbe(launch,versionArgs=['--version'],timeoutMs=4000,baseEnv=process.env){
  return runCliCapture(launch,versionArgs,timeoutMs,baseEnv).then(({ok,stdout,stderr})=>{
    const combined=`${stdout}\n${stderr}`.trim();
    const firstLine=combined.split(/\r?\n/).map(s=>s.trim()).find(Boolean)??'';
    if(!ok&&!firstLine)return {ok:false,version:''};
    const verMatch=firstLine.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z._-]+)?)/);
    return {ok:ok||Boolean(verMatch),version:verMatch?verMatch[1]:firstLine.slice(0,60)};
  });
}

/**
 * Short-lived JSONL RPC probe (used for `codex app-server`, `pi --mode rpc`, `omp --mode rpc` discovery).
 * Splits strictly on LF (`\n`) and kills the child cleanly as soon as target response IDs arrive or timeout hits.
 */
function runJsonlProbe(launch,args,requests,expectedIds,{timeoutMs=4200,baseEnv=process.env}={}){
  return new Promise(resolve=>{
    const env={...baseEnv,...launch.env};
    if(String(env.TERM??'').toLowerCase()==='dumb')delete env.TERM;
    const wanted=new Set(expectedIds.map(String));
    const responses=new Map();
    let settled=false;
    let buf='';
    let child=null;

    const done=()=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      if(child&&child.exitCode===null){
        try{child.stdin?.end();}catch{}
        if(process.platform==='win32'&&child.pid){
          try{execFile('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});}catch{}
        }
        try{child.kill('SIGTERM');}catch{}
      }
      resolve(responses);
    };

    const timer=setTimeout(done,timeoutMs);
    timer.unref?.();

    try{
      child=spawn(launch.command,[...launch.prefixArgs,...args],{
        env,
        stdio:['pipe','pipe','ignore'],
        shell:false,
        windowsHide:true,
      });
    }catch{
      done();
      return;
    }

    child.once('error',done);
    child.once('exit',done);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      buf+=chunk;
      let nl;
      while((nl=buf.indexOf('\n'))>=0){
        const raw=buf.slice(0,nl).replace(/\r$/,'').trim();
        buf=buf.slice(nl+1);
        if(!raw||!raw.startsWith('{'))continue;
        let msg;
        try{msg=JSON.parse(raw);}catch{continue;}
        const id=msg.id!==undefined?String(msg.id):'';
        if(id&&wanted.has(id)){
          responses.set(id,msg);
          if(responses.size>=wanted.size){
            done();
            return;
          }
        }
      }
    });

    try{
      for(const req of requests){
        child.stdin.write(JSON.stringify(req)+'\n');
      }
    }catch{
      done();
    }
  });
}

function readJsonFileSafe(filePath){
  try{
    if(!fs.existsSync(filePath))return null;
    return JSON.parse(fs.readFileSync(filePath,'utf8'));
  }catch{
    return null;
  }
}

function fileNonEmptySafe(filePath){
  try{
    return fs.existsSync(filePath)&&fs.statSync(filePath).size>2;
  }catch{
    return false;
  }
}

const VALID_EFFORTS=new Set(['off','none','minimal','low','medium','high','xhigh','max','auto']);

function normalizeModelEntry(raw,defaultEfforts=[]){
  if(!raw)return null;
  const id=String(raw.id||raw.model||raw.modelId||'').trim();
  if(!id||id==='unknown')return null;
  const provider=String(raw.provider||'').trim();
  const name=String(raw.displayName||raw.name||id).trim();
  let efforts=[];
  if(Array.isArray(raw.supportedReasoningEfforts)&&raw.supportedReasoningEfforts.length){
    efforts=raw.supportedReasoningEfforts.map(e=>typeof e==='string'?e:String(e?.reasoningEffort||e?.id||'')).filter(e=>VALID_EFFORTS.has(e));
  }else if(Array.isArray(raw.thinking?.efforts)&&raw.thinking.efforts.length){
    efforts=raw.thinking.efforts.map(String).filter(e=>VALID_EFFORTS.has(e));
  }else if(Array.isArray(raw.efforts)&&raw.efforts.length){
    efforts=raw.efforts.map(String).filter(e=>VALID_EFFORTS.has(e));
  }else if(raw.reasoning&&defaultEfforts.length){
    efforts=defaultEfforts.filter(e=>VALID_EFFORTS.has(e));
  }
  return {
    id,
    name,
    ...(provider?{provider}:{}),
    efforts:[...new Set(efforts)],
    reasoning:Boolean(raw.reasoning||efforts.length>0),
    ...(raw.isDefault?{isDefault:true}:{}),
  };
}

/**
 * Probe native CLI authentication readiness and dynamically discover available models + reasoning efforts.
 * Never reads or returns raw secrets — only structural readiness & safe catalog metadata.
 */
export async function probeHarnessAuthAndModels(def,launch,{env=process.env,timeoutMs=4200}={}){
  const home=os.homedir();
  const base={
    nativeAuthReady:false,
    nativeAuthSummary:'未检测到本机登录态',
    models:[],
    defaultModel:'',
  };
  if(!launch||def.id==='naumi')return base;

  if(def.id==='claude'){
    const out=await runCliCapture(launch,['auth','status'],timeoutMs,env);
    let parsed=null;
    try{
      const jsonStart=out.stdout.indexOf('{');
      if(jsonStart>=0)parsed=JSON.parse(out.stdout.slice(jsonStart));
    }catch{}
    const models=CLAUDE_DEFAULT_MODELS.map(m=>({...m}));
    if(parsed?.loggedIn){
      const method=parsed.authMethod==='oauth_token'?'Claude OAuth':(parsed.authMethod||'原生登录');
      return {
        nativeAuthReady:true,
        nativeAuthSummary:`已登录（${method}）`,
        models,
        defaultModel:'claude-sonnet-4-6',
      };
    }
    const settings=readJsonFileSafe(path.join(home,'.claude','settings.json'));
    const hasEnvAuth=Boolean(env.ANTHROPIC_API_KEY||env.ANTHROPIC_AUTH_TOKEN||settings?.env?.ANTHROPIC_API_KEY||settings?.env?.ANTHROPIC_AUTH_TOKEN);
    return {
      nativeAuthReady:hasEnvAuth,
      nativeAuthSummary:hasEnvAuth?'已配置本机 Anthropic Key':'未登录（可运行 claude login 或自动走共享 Key）',
      models,
      defaultModel:String(settings?.model||'claude-sonnet-4-6'),
    };
  }

  if(def.id==='codex'){
    const res=await runJsonlProbe(
      launch,
      ['app-server'],
      [
        {jsonrpc:'2.0',id:1,method:'initialize',params:{clientInfo:{name:'naumi-probe',version:'1.0'},capabilities:{experimentalApi:true}}},
        {jsonrpc:'2.0',method:'initialized',params:{}},
        {jsonrpc:'2.0',id:2,method:'model/list',params:{}},
        {jsonrpc:'2.0',id:3,method:'account/read',params:{}},
      ],
      ['2','3'],
      {timeoutMs,baseEnv:env},
    );
    const modelResp=res.get('2')?.result;
    const acctResp=res.get('3')?.result;
    const rawModels=Array.isArray(modelResp?.data)?modelResp.data:[];
    const models=rawModels
      .filter(m=>!m?.hidden)
      .map(m=>normalizeModelEntry(m,def.defaultEfforts))
      .filter(Boolean)
      .slice(0,80);

    // Detect Codex config.toml custom provider (e.g. model_provider = "..." with base_url)
    let codexCfgModel='';
    let hasCustomProvider=false;
    try{
      const cfgPath=path.join(env.CODEX_HOME||path.join(home,'.codex'),'config.toml');
      if(fs.existsSync(cfgPath)){
        const txt=fs.readFileSync(cfgPath,'utf8');
        const mm=txt.match(/^\s*model\s*=\s*"([^"]+)"/m);
        if(mm)codexCfgModel=mm[1].trim();
        hasCustomProvider=/^\s*model_provider\s*=\s*"[^"]+"/m.test(txt)||/\[model_providers\./.test(txt);
      }
    }catch{}

    const hasAccount=Boolean(acctResp?.account);
    const noOpenaiAuthRequired=acctResp?.requiresOpenaiAuth===false&&(hasCustomProvider||models.length>0||Boolean(env.OPENAI_API_KEY));
    const hasAuthFile=fileNonEmptySafe(path.join(env.CODEX_HOME||path.join(home,'.codex'),'auth.json'));
    const nativeAuthReady=hasAccount||noOpenaiAuthRequired||Boolean(env.OPENAI_API_KEY)||hasAuthFile;

    if(codexCfgModel&&!models.some(m=>m.id===codexCfgModel)){
      models.unshift({id:codexCfgModel,name:codexCfgModel,provider:'codex',efforts:[...def.defaultEfforts],reasoning:true,isDefault:true});
    }
    const defaultModel=codexCfgModel||models.find(m=>m.isDefault)?.id||models[0]?.id||'';
    let nativeAuthSummary='未登录（可运行 codex login 或自动走共享 Key）';
    if(hasAccount){
      nativeAuthSummary=`已登录 Codex 账号${acctResp.account?.planType?`（${acctResp.account.planType}）`:''}`;
    }else if(noOpenaiAuthRequired&&hasCustomProvider){
      nativeAuthSummary=`已配置本机 Codex Provider${defaultModel?`（${defaultModel}）`:''}`;
    }else if(nativeAuthReady){
      nativeAuthSummary='已配置本机 Codex 凭据';
    }
    return {nativeAuthReady,nativeAuthSummary,models,defaultModel};
  }

  if(def.id==='pi'||def.id==='omp'){
    const res=await runJsonlProbe(
      launch,
      ['--mode','rpc','--no-session'],
      [
        {id:'1',type:'get_state'},
        {id:'2',type:'get_available_models'},
      ],
      ['1','2'],
      {timeoutMs,baseEnv:env},
    );
    const stateData=res.get('1')?.data??null;
    const modelsData=res.get('2')?.data??null;
    const rawList=Array.isArray(modelsData?.models)?modelsData.models:(Array.isArray(modelsData)?modelsData:[]);
    const models=[];
    const seen=new Set();
    const pushModel=(m,isDefault=false)=>{
      const norm=normalizeModelEntry({...m,isDefault:isDefault||m?.isDefault},def.defaultEfforts);
      if(!norm)return;
      const key=`${norm.provider||''}/${norm.id}`;
      if(seen.has(key))return;
      seen.add(key);
      models.push(norm);
    };
    if(stateData?.model)pushModel(stateData.model,true);
    for(const m of rawList){
      if(models.length>=80)break;
      pushModel(m,false);
    }
    const activeModel=stateData?.model?.id&&stateData.model.id!=='unknown'?stateData.model:null;
    const nativeAuthReady=Boolean(activeModel||models.length>0);
    const defaultModel=activeModel
      ?(activeModel.provider&&def.id==='omp'?`${activeModel.provider}/${activeModel.id}`:activeModel.id)
      :(models[0]?.id||'');
    const nativeAuthSummary=nativeAuthReady
      ?`已配置本机模型${activeModel?`（${activeModel.provider?`${activeModel.provider}/`:''}${activeModel.id}）`:`（${models.length} 个可用）`}`
      :`未配置本机登录（可运行 ${def.id} /login 或自动走共享 Key）`;
    return {nativeAuthReady,nativeAuthSummary,models,defaultModel};
  }

  if(def.id==='gemini'){
    const hasOauth=fileNonEmptySafe(path.join(home,'.gemini','oauth_creds.json'));
    const hasKey=Boolean(env.GEMINI_API_KEY||env.GOOGLE_API_KEY);
    const nativeAuthReady=hasOauth||hasKey;
    return {
      nativeAuthReady,
      nativeAuthSummary:hasOauth?'已登录 Google OAuth':(hasKey?'已配置 GEMINI_API_KEY':'未检测到本机登录态（自动走共享 Key）'),
      models:GEMINI_DEFAULT_MODELS.map(m=>({...m})),
      defaultModel:'gemini-2.5-flash',
    };
  }

  if(def.id==='opencode'){
    const cfgPaths=[
      path.join(home,'.config','opencode','opencode.json'),
      path.join(env.APPDATA||path.join(home,'AppData','Roaming'),'opencode','opencode.json'),
    ];
    const hasCfg=cfgPaths.some(fileNonEmptySafe)||Boolean(env.OPENCODE_API_KEY||env.OPENAI_API_KEY||env.ANTHROPIC_API_KEY);
    return {
      nativeAuthReady:hasCfg,
      nativeAuthSummary:hasCfg?'已检测到本机 OpenCode 配置':'未检测到本机配置（自动走共享 Key）',
      models:[],
      defaultModel:'',
    };
  }

  if(def.id==='cursor'){
    const hasKey=Boolean(env.CURSOR_API_KEY||env.CURSOR_ACCESS_TOKEN)||fileNonEmptySafe(path.join(home,'.cursor','auth.json'));
    return {
      nativeAuthReady:hasKey,
      nativeAuthSummary:hasKey?'已检测到 Cursor 凭据':'未检测到本机登录态',
      models:[],
      defaultModel:'',
    };
  }

  return base;
}

/**
 * Probe one harness definition (built-in or custom ACP) to check installation, version, native auth, and models.
 */
export async function probeHarness(def,{binaryOverride='',env=process.env,timeoutMs=4200,skipRichProbe=false}={}){
  if(def.id==='naumi'){
    return {
      id:'naumi',
      installed:true,
      version:'built-in',
      resolvedPath:'builtin:dsh',
      nativeAuthReady:true,
      nativeAuthSummary:'内置引擎',
      models:[],
      defaultModel:'',
    };
  }
  const candidates=binaryOverride?.trim()
    ?[binaryOverride.trim()]
    :(def.commands??[]);
  for(const cand of candidates){
    const launch=resolveCliLaunch(cand,env);
    if(!launch)continue;
    const [verProbe,richProbe]=await Promise.all([
      runVersionProbe(launch,def.versionArgs??['--version'],timeoutMs,env),
      skipRichProbe
        ?Promise.resolve({nativeAuthReady:false,nativeAuthSummary:'',models:[],defaultModel:''})
        :probeHarnessAuthAndModels(def,launch,{env,timeoutMs}),
    ]);
    return {
      id:def.id,
      installed:true,
      version:verProbe.version||'',
      resolvedPath:launch.resolvedPath,
      commandUsed:cand,
      nativeAuthReady:Boolean(richProbe.nativeAuthReady),
      nativeAuthSummary:richProbe.nativeAuthSummary||'',
      models:Array.isArray(richProbe.models)?richProbe.models:[],
      defaultModel:richProbe.defaultModel||'',
    };
  }
  return {
    id:def.id,
    installed:false,
    version:'',
    resolvedPath:'',
    nativeAuthReady:false,
    nativeAuthSummary:'未安装',
    models:[],
    defaultModel:'',
  };
}

/**
 * Probe all harnesses (built-in + custom ACP agents) in parallel.
 */
export async function probeAllHarnesses(defs,{overrides={},env=process.env,timeoutMs=4200,skipRichProbe=false}={}){
  const entries=await Promise.all(defs.map(def=>probeHarness(def,{
    binaryOverride:overrides[def.id]?.binaryPath??'',
    env,
    timeoutMs,
    skipRichProbe,
  })));
  return new Map(entries.map(e=>[e.id,e]));
}
