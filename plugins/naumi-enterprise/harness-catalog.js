import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';

/**
 * Built-in Multi-Harness Catalog (aligned with T3 Code's full provider roster + OMP + Gemini + Custom ACP).
 * Every external harness defaults to `authMode: 'shared'` so ONE shared Key + Base URL works everywhere.
 */
export const BUILTIN_HARNESSES=Object.freeze([
  Object.freeze({
    id:'naumi',
    name:'Naumi 原生',
    shortName:'Naumi',
    category:'builtin',
    protocol:'native',
    commands:[],
    description:'内置深度协作引擎，直接复用 Naumi 工具、权限、插件与模型链路',
    supportsSharedAuth:true,
    supportsNativeAuth:false,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#4f46e5',
  }),
  Object.freeze({
    id:'claude',
    name:'Claude Code',
    shortName:'Claude',
    category:'core',
    protocol:'anthropic-messages',
    commands:['claude'],
    versionArgs:['--version'],
    description:'Anthropic 官方 Claude Code CLI（stream-json 实时流式 + 会话续接）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#d97706',
  }),
  Object.freeze({
    id:'codex',
    name:'Codex CLI',
    shortName:'Codex',
    category:'core',
    protocol:'openai-responses',
    commands:['codex'],
    versionArgs:['--version'],
    description:'OpenAI 官方 Codex CLI（exec --json 实时流式 + 沙箱策略 + 续接）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#059669',
  }),
  Object.freeze({
    id:'pi',
    name:'Pi',
    shortName:'Pi',
    category:'core',
    protocol:'openai-completions',
    commands:['pi'],
    versionArgs:['--version'],
    description:'Pi Coding Agent（--mode json 隔离配置自动注入共享模型与密钥）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#0284c7',
  }),
  Object.freeze({
    id:'omp',
    name:'OMP (Oh My Pi)',
    shortName:'OMP',
    category:'core',
    protocol:'openai-completions',
    commands:['omp'],
    versionArgs:['--version'],
    description:'Oh My Pi 增强版 CLI（LSP / 多工具 / 隔离配置自动注入共享模型）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#7c3aed',
  }),
  Object.freeze({
    id:'opencode',
    name:'OpenCode',
    shortName:'OpenCode',
    category:'core',
    protocol:'openai-completions',
    commands:['opencode'],
    versionArgs:['--version'],
    description:'OpenCode 开源编程代理（run --format json + 隔离配置文件注入）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#2563eb',
  }),
  Object.freeze({
    id:'cursor',
    name:'Cursor Agent',
    shortName:'Cursor',
    category:'core',
    protocol:'cursor',
    commands:['cursor-agent','agent'],
    versionArgs:['--version'],
    description:'Cursor CLI Agent（stream-json 流式输出，支持共享接口或原生登录）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#0f172a',
  }),
  Object.freeze({
    id:'gemini',
    name:'Gemini CLI',
    shortName:'Gemini',
    category:'core',
    protocol:'gemini',
    commands:['gemini'],
    versionArgs:['--version'],
    description:'Google Gemini CLI（stream-json 流式 + 协议桥接共享 Key/URL）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#1d4ed8',
  }),
  Object.freeze({
    id:'copilot',
    name:'GitHub Copilot',
    shortName:'Copilot',
    category:'t3-ecosystem',
    protocol:'acp',
    commands:['copilot','github-copilot-cli'],
    acpArgs:['--acp'],
    versionArgs:['--version'],
    description:'GitHub Copilot CLI（ACP 协议 / 原生 Copilot 订阅）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#334155',
  }),
  Object.freeze({
    id:'kiro',
    name:'Kiro CLI',
    shortName:'Kiro',
    category:'t3-ecosystem',
    protocol:'acp',
    commands:['kiro-cli','kiro'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'Kiro CLI Agent（对标 T3 Code，标准 ACP JSON-RPC 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#9333ea',
  }),
  Object.freeze({
    id:'fx',
    name:'FX CLI',
    shortName:'FX',
    category:'t3-ecosystem',
    protocol:'acp',
    commands:['fx'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'FX Coding Agent（对标 T3 Code，标准 ACP JSON-RPC 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#0d9488',
  }),
  Object.freeze({
    id:'muse',
    name:'Muse Code',
    shortName:'Muse',
    category:'t3-ecosystem',
    protocol:'acp',
    commands:['muse'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'Muse Code Agent（对标 T3 Code，标准 ACP 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#be185d',
  }),
  Object.freeze({
    id:'antigravity',
    name:'Antigravity',
    shortName:'Antigravity',
    category:'t3-ecosystem',
    protocol:'acp',
    commands:['agy','antigravity'],
    acpArgs:['acp'],
    versionArgs:['--version'],
    description:'Google Antigravity CLI（对标 T3 Code，标准 ACP 协议）',
    supportsSharedAuth:true,
    supportsNativeAuth:true,
    supportsResume:true,
    supportsWorktree:true,
    accent:'#0369a1',
  }),
]);

export const BUILTIN_HARNESS_MAP=new Map(BUILTIN_HARNESSES.map(h=>[h.id,h]));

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

function runVersionProbe(launch,versionArgs=['--version'],timeoutMs=4000){
  return new Promise(resolve=>{
    const env={...process.env,...launch.env};
    // Codex refuses TERM=dumb even on some subcommands; ensure clean non-dumb TERM
    if(String(env.TERM??'').toLowerCase()==='dumb')delete env.TERM;
    let settled=false;
    const finish=val=>{if(!settled){settled=true;resolve(val);}};
    try{
      execFile(
        launch.command,
        [...launch.prefixArgs,...versionArgs],
        {env,timeout:timeoutMs,windowsHide:true,maxBuffer:128*1024},
        (err,stdout,stderr)=>{
          const combined=`${stdout??''}\n${stderr??''}`.trim();
          const firstLine=combined.split(/\r?\n/).map(s=>s.trim()).find(Boolean)??'';
          if(err&&!firstLine){
            finish({ok:false,version:''});
            return;
          }
          // Extract clean version string (e.g. 2.1.358, 0.180.0, 1.8.0, 18.1.19, 2026.10.01-e373342)
          const verMatch=firstLine.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z._-]+)?)/);
          finish({ok:!err||Boolean(verMatch),version:verMatch?verMatch[1]:firstLine.slice(0,60)});
        },
      );
    }catch{
      finish({ok:false,version:''});
    }
  });
}

/**
 * Probe one harness definition (built-in or custom ACP) to check whether its CLI is installed and its version.
 */
export async function probeHarness(def,{binaryOverride='',env=process.env,timeoutMs=4000}={}){
  if(def.id==='naumi'){
    return {
      id:'naumi',
      installed:true,
      version:'built-in',
      resolvedPath:'builtin:dsh',
    };
  }
  const candidates=binaryOverride?.trim()
    ?[binaryOverride.trim()]
    :(def.commands??[]);
  for(const cand of candidates){
    const launch=resolveCliLaunch(cand,env);
    if(!launch)continue;
    const probe=await runVersionProbe(launch,def.versionArgs??['--version'],timeoutMs);
    return {
      id:def.id,
      installed:true,
      version:probe.version||'',
      resolvedPath:launch.resolvedPath,
      commandUsed:cand,
    };
  }
  return {
    id:def.id,
    installed:false,
    version:'',
    resolvedPath:'',
  };
}

/**
 * Probe all harnesses (built-in + custom ACP agents) in parallel.
 */
export async function probeAllHarnesses(defs,{overrides={},env=process.env,timeoutMs=4000}={}){
  const entries=await Promise.all(defs.map(def=>probeHarness(def,{
    binaryOverride:overrides[def.id]?.binaryPath??'',
    env,
    timeoutMs,
  })));
  return new Map(entries.map(e=>[e.id,e]));
}
