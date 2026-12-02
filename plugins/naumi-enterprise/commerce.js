import {fileURLToPath} from 'node:url';
import * as filesystemSkills from '@deepseek-ai/dsh-skill-filesystem';
import {defineTool} from '@deepseek-ai/dsh-tools';
import {CommerceRuntime,COMMERCE_ACTIONS} from './commerce-runtime.js';
export function createCommerceTool(runtime,caller=a=>a){return defineTool({name:'naumi_commerce',description:'Use bundled naumi-taobao-ask-everyone/naumi-tmall-review-monitor skills first. Account-local question validation/receipt ledger and review CSV/JSON import/history only. This tool NEVER publishes questions or visits websites. Online work uses the existing naumi_browser after an explicit task and, for every question batch, user confirmation. Acquire a same-account browser batch before online operations; release only the original batch after stopping/observing actual state. Busy is not queued, never steal. No cookies or keys. Unknown submissions must be recorded unknown and never replayed.',parameters:{action:{type:'string',enum:COMMERCE_ACTIONS,required:true},input:{type:'string'},itemId:{type:'string'},items:{type:'string'},question:{type:'string'},status:{type:'string'},receipt:{type:'string'},reviewLimit:{type:'number'},operationId:{type:'string'},kind:{type:'string'}},output:{schema:{type:'json'},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},execute:(args,exec)=>runtime.perform(caller(exec.agent),args,exec.signal)});}
export function installCommerceSkills(ctx,{home=process.env.DSH_HOME}={}){
 return ctx.inject(['skills','tools','workingDirectory','agentTeams'],scope=>{
  filesystemSkills.apply(scope,{providerName:'naumi-commerce',includeDefaultRoots:false,watch:false,customSkillDirs:[],bundledSkillDir:fileURLToPath(new URL('./commerce-skills',import.meta.url))});
  const runtime=new CommerceRuntime({home,workingDirectory:(agent,signal)=>scope.workingDirectory.ensure(agent,signal??new AbortController().signal)});
  const caller=agent=>{const member=scope.agentTeams.tryMembership(agent);if(!member||member.role!=='lead')throw Error('COMMERCE_LEAD_REQUIRED');return member.root;};
  scope.effect(()=>scope.tools.register(createCommerceTool(runtime,caller),{when:({agent})=>scope.agentTeams.tryMembership(agent)?.role==='lead'}));scope.effect(()=>()=>runtime.close());
 });
}
