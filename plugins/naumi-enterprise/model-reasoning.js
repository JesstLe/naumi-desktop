import fs from 'node:fs';
import {getSupportedThinkingLevels} from '@earendil-works/pi-ai';
import {getBuiltinModels} from '@earendil-works/pi-ai/providers/all';

export const reasoningSpecs=JSON.parse(fs.readFileSync(new URL('./official-reasoning-specs.json',import.meta.url),'utf8'));
export const reasoningLevels=['off','minimal','low','medium','high','xhigh','max'];
const SUPPORTED_APIS=new Set(['anthropic-messages','openai-responses','openai-completions']);
const VENDOR_PREFIX_RE=/^(?:openai|anthropic|deepseek|z-ai|zai|moonshotai|kimi-coding|minimax|google|x-ai|xai|xiaomi|inclusionai|ant-ling|qwen)\//i;
const CLAUDE_DOT_VERSION_RE=/^(claude-(?:fable|mythos|opus|sonnet|haiku)-\d+)\.(\d+)$/i;
const CANONICAL_PI_PROVIDERS=['anthropic','openai','deepseek','zai','kimi-coding','moonshotai','minimax','google','xai','xiaomi','ant-ling','openrouter'];

const fail=code=>{throw Object.assign(Error(code),{code,status:400});};

const exactSpecMap=new Map();
const lowerSpecMap=new Map();
for(const spec of reasoningSpecs.models){
 exactSpecMap.set(spec.id,spec);
 lowerSpecMap.set(spec.id.toLowerCase(),spec);
}

let builtinReasoningIndex=null;
function getBuiltinReasoningIndex(){
 if(builtinReasoningIndex)return builtinReasoningIndex;
 const index=new Map();
 for(const provider of CANONICAL_PI_PROVIDERS){
  let models=[];
  try{models=getBuiltinModels(provider)??[];}catch{continue;}
  for(const model of models){
   if(!model?.id||!model.reasoning||!model.thinkingLevelMap)continue;
   const levels=getSupportedThinkingLevels(model);
   const efforts={};
   for(const level of levels){
    const mapped=model.thinkingLevelMap?.[level];
    if(mapped===null)continue;
    efforts[level]=typeof mapped==='string'?mapped:(level==='off'?'none':level);
   }
   if(!Object.keys(efforts).some(k=>k!=='off'))continue;
   const entry={
    id:model.id,
    efforts,
    anthropicMode:model.compat?.forceAdaptiveThinking===true?'adaptive':'budget',
    ...(model.compat?.supportsTemperature===false?{supportsTemperature:false}:{}),
   };
   const key=model.id.toLowerCase();
   if(!index.has(key))index.set(key,entry);
   const stripped=canonicalModelId(model.id).toLowerCase();
   if(stripped&&!index.has(stripped))index.set(stripped,entry);
  }
 }
 builtinReasoningIndex=index;
 return index;
}

/**
 * Normalize ONLY known upstream vendor namespace prefixes (e.g. `deepseek/deepseek-v4.1-flash`,
 * `z-ai/glm-5.3-flash`, `anthropic/claude-fable-5.2`) into canonical upstream model IDs.
 * Never strips arbitrary model suffixes (`-uncensored`, `[1M]`, etc.).
 */
export function canonicalModelId(id){
 if(typeof id!=='string')return '';
 let value=id.trim();
 if(!value)return '';
 value=value.replace(VENDOR_PREFIX_RE,'');
 const claudeDot=value.match(CLAUDE_DOT_VERSION_RE);
 if(claudeDot)value=`${claudeDot[1]}-${claudeDot[2]}`;
 return value;
}

function findOfficialSpec(id){
 if(typeof id!=='string'||!id.trim())return null;
 const raw=id.trim();
 const direct=exactSpecMap.get(raw)??lowerSpecMap.get(raw.toLowerCase());
 if(direct)return direct;
 const canonical=canonicalModelId(raw);
 if(!canonical||canonical===raw)return null;
 return exactSpecMap.get(canonical)??lowerSpecMap.get(canonical.toLowerCase())??null;
}

function lookupBuiltinReasoning(id){
 if(typeof id!=='string'||!id.trim())return null;
 const index=getBuiltinReasoningIndex();
 const raw=id.trim().toLowerCase();
 const direct=index.get(raw);
 if(direct)return direct;
 const canonical=canonicalModelId(id).toLowerCase();
 return canonical?index.get(canonical)??null:null;
}

export function reasoningSpec(id,api){
 if(!SUPPORTED_APIS.has(api))return null;
 const spec=findOfficialSpec(id);
 if(!spec)return null;
 const mode=api==='anthropic-messages'?(spec.anthropicMode??'adaptive'):'native';
 return {...spec,mode};
}

export function validateEfforts(value){
 if(value===false)return false;
 if(!value||typeof value!=='object'||Array.isArray(value)||!Object.keys(value).some(k=>k!=='off'))fail('MODEL_REASONING_INVALID');
 const out={};
 for(const [k,v]of Object.entries(value)){
  if(!reasoningLevels.includes(k)||!(typeof v==='string'&&v.length>0&&v.length<=40&&/^[a-z0-9_-]+$/.test(v)||k==='off'&&v===null))fail('MODEL_REASONING_INVALID');
  out[k]=v;
 }
 return out;
}

/**
 * Convert validated `reasoningEfforts` into an explicit pi-ai `thinkingLevelMap`
 * matching dsh-llm-pi-ai's `resolveModelReasoning` contract.
 */
export function effortsToThinkingLevelMap(efforts){
 const map={};
 for(const level of reasoningLevels){
  const wire=efforts[level];
  if(wire===undefined)map[level]=null;
  else if(wire!==null)map[level]=wire;
 }
 return map;
}

/**
 * Supported selectable reasoning levels for a resolved pi-ai model descriptor.
 * Returns empty array for non-reasoning models so callers can distinguish disabled vs active.
 */
export function supportedThinkingLevels(model){
 if(!model?.reasoning)return [];
 return getSupportedThinkingLevels(model);
}

/**
 * Resolve exact upstream-aligned reasoning metadata (`reasoning`, `thinkingLevelMap`, protocol-safe
 * `compat`, and `preserveReasoningDefault`) for a managed/account/bundled model route.
 *
 * Precedence:
 * 1. Explicit `route.model.thinkingLevelMap`
 * 2. Explicit `route.model.reasoningEfforts` (`false` or effort map)
 * 3. Explicit `route.model.reasoning === false` (honored as disabled)
 * 4. Official upstream spec (`official-reasoning-specs.json`) matched by `route.wireModel || route.model.id`
 * 5. Built-in `@earendil-works/pi-ai` exact canonical catalog fallback
 * 6. Unrecognized model fallback (preserves declared boolean `reasoning` without guessing)
 */
export function resolveAccountModelReasoning(route){
 const model=route?.model??{};
 const api=route?.api;
 const lookupId=route?.wireModel||model.id;

 const buildCompat=(spec,existingCompat)=>{
  const next=existingCompat?{...existingCompat}:undefined;
  if(api==='anthropic-messages'&&spec){
   const out=next??{};
   if(spec.mode==='adaptive'&&out.forceAdaptiveThinking===undefined)out.forceAdaptiveThinking=true;
   if(spec.supportsTemperature===false&&out.supportsTemperature===undefined)out.supportsTemperature=false;
   return Object.keys(out).length?out:undefined;
  }
  return next;
 };

 if(model.thinkingLevelMap&&typeof model.thinkingLevelMap==='object'&&!Array.isArray(model.thinkingLevelMap)){
  const spec=reasoningSpec(lookupId,api);
  const compat=buildCompat(spec,model.compat);
  return {
   reasoning:model.reasoning??true,
   thinkingLevelMap:{...model.thinkingLevelMap},
   ...(compat?{compat}:{}),
   preserveReasoningDefault:true,
  };
 }

 if(model.reasoningEfforts===false){
  return {
   reasoning:false,
   ...(model.compat?{compat:{...model.compat}}:{}),
   preserveReasoningDefault:false,
  };
 }

 if(model.reasoningEfforts&&typeof model.reasoningEfforts==='object'){
  const validated=validateEfforts(model.reasoningEfforts);
  const spec=reasoningSpec(lookupId,api);
  const compat=buildCompat(spec,model.compat);
  return {
   reasoning:true,
   thinkingLevelMap:effortsToThinkingLevelMap(validated),
   ...(compat?{compat}:{}),
   preserveReasoningDefault:true,
  };
 }

 if(model.reasoning===false){
  return {
   reasoning:false,
   ...(model.compat?{compat:{...model.compat}}:{}),
   preserveReasoningDefault:false,
  };
 }

 const official=reasoningSpec(lookupId,api);
 const builtin=!official?lookupBuiltinReasoning(lookupId):null;
 const spec=official??(builtin&&SUPPORTED_APIS.has(api)?{...builtin,mode:api==='anthropic-messages'?(builtin.anthropicMode??'adaptive'):'native'}:null);
 if(spec){
  const compat=buildCompat(spec,model.compat);
  return {
   reasoning:true,
   thinkingLevelMap:effortsToThinkingLevelMap(spec.efforts),
   ...(compat?{compat}:{}),
   preserveReasoningDefault:true,
  };
 }

 return {
  reasoning:model.reasoning??false,
  ...(model.compat?{compat:{...model.compat}}:{}),
  preserveReasoningDefault:false,
 };
}

export function configureReasoning(input,configured,api){
 const next={...configured};
 delete next.reasoningPreset;
 delete next.reasoningMode;
 let efforts,mode,spec=null;
 if(input.reasoningPreset==='inherit'){delete next.reasoningEfforts;return next;}
 if(input.reasoningPreset==='disabled')efforts=false;
 if(input.reasoningPreset==='official'){
  spec=reasoningSpec(input.id,api);
  if(!spec)fail('MODEL_REASONING_UNVERIFIED');
  efforts=spec.efforts;
  mode=spec.mode;
 }
 if(input.reasoningEfforts!==undefined){
  if(input.reasoningPreset&&input.reasoningPreset!=='custom')fail('MODEL_REASONING_INVALID');
  efforts=validateEfforts(input.reasoningEfforts);
  mode=input.reasoningMode;
 }
 if(efforts!==undefined)next.reasoningEfforts=structuredClone(efforts);
 if(mode==='adaptive'){
  if(api!=='anthropic-messages')fail('MODEL_REASONING_PROTOCOL');
  next.compat={...next.compat,forceAdaptiveThinking:true,...(spec?.supportsTemperature===false?{supportsTemperature:false}:{})};
 }
 if(mode==='budget'||mode==='native'){
  if(mode==='budget'&&api!=='anthropic-messages'||mode==='native'&&api==='anthropic-messages')fail('MODEL_REASONING_PROTOCOL');
  if(next.compat&&Object.hasOwn(next.compat,'forceAdaptiveThinking')){
   next.compat={...next.compat};
   delete next.compat.forceAdaptiveThinking;
  }
 }
 return next;
}

export function reasoningView(model,api){
 const declared=model.reasoningEfforts;
 return {
  ...declared===undefined?{}:{reasoningEfforts:structuredClone(declared)},
  reasoningMode:api==='anthropic-messages'?(model.compat?.forceAdaptiveThinking?'adaptive':'budget'):'native',
  reasoningOfficial:reasoningSpec(model.id,api),
 };
}

export function validateDefault(profile,level){
 if(level===undefined||level===null)return;
 for(const m of profile.models??[]){
  const efforts=m.reasoningEfforts;
  if(!efforts||!Object.hasOwn(efforts,level))fail('MODEL_REASONING_DEFAULT_UNSUPPORTED');
 }
}
