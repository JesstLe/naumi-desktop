import {z} from 'zod';
import {appendPluginRecord,pluginRecordOf} from '@deepseek-ai/dsh-session';
import {defineTool} from '@deepseek-ai/dsh-tools';
import * as filesystemSkills from '@deepseek-ai/dsh-skill-filesystem';
import {fileURLToPath} from 'node:url';
import {AgencyCatalog} from './agency-agents-catalog.js';
export const AGENCY_ROLE_EVENT='plugin:naumi/agency-role';
const roleId=z.string().regex(/^[a-z0-9][a-z0-9-]{0,140}$/),hash=z.string().regex(/^[a-f0-9]{64}$/);
const recordSchema=z.object({sessionId:z.string().min(1),revision:z.number().int().positive(),roleId:roleId.nullable(),roleSHA256:hash.nullable(),sourceCommit:z.string().regex(/^[a-f0-9]{40}$/),updatedAt:z.string().datetime()}).strict().refine(v=>(v.roleId===null)===(v.roleSHA256===null));
const stateSchema=z.object({sessionId:z.string(),revision:z.number().int().nonnegative(),roleId:roleId.nullable(),roleSHA256:hash.nullable(),sourceCommit:z.string().nullable(),updatedAt:z.string().nullable(),failure:z.string().optional()});
export const agencyRoleProjection={key:'naumiAgencyRole',stateVersion:1,stateSchema,init:header=>({sessionId:header.id,revision:0,roleId:null,roleSHA256:null,sourceCommit:null,updatedAt:null}),apply(state,event){const record=pluginRecordOf(event);if(record?.type!==AGENCY_ROLE_EVENT||record.data?.sessionId!==state.sessionId||state.failure)return state;const p=recordSchema.safeParse(record.data);return p.success&&p.data.revision===state.revision+1?p.data:{...state,failure:'AGENCY_ROLE_RECORD_INVALID'};},wire:{viewSchema:stateSchema,view:v=>v}};
export function createAgencyService(ctx,projection,catalog=new AgencyCatalog()){
 const lanes=new Map(),pending=new Set();let closed=false;
 const valid=agent=>{if(closed)throw Error('AGENCY_SERVICE_CLOSED');if(!agent||ctx.agents.get(agent.id)!==agent)throw Error('AGENCY_CALLER_REQUIRED');return agent;};
 const state=agent=>{const s=projection.stateOf(valid(agent).session);if(s.failure)throw Error(s.failure);return s;};
 const active=agent=>{const s=state(agent);if(s.roleId===null)return null;const role=catalog.read(s.roleId);if(role.sha256!==s.roleSHA256||role.sourceCommit!==s.sourceCommit)throw Error('AGENCY_SELECTION_STALE');return role;};
 return {
  catalog,
  async current(agent){await ctx.sessions.flush(valid(agent).session);pending.delete(agent.id);const s=state(agent);try{const r=active(agent);return {...s,available:true,role:r?{id:r.id,name:r.name,department:r.department}:null};}catch(e){return {...s,available:false,error:e.message,role:null};}},
  context(agent){try{if(pending.has(agent.id))return 'Agency role persistence is PENDING. Read current to reconcile before claiming the new role is active.';const role=active(agent);return role?`Selected Agency role: ${role.name} (${role.id}). This is task-method guidance, not a new identity, model, permission, external account, or tool grant. Preserve the current user task and actual Bot identity. Do not claim the template's hypothetical memories, experience or metrics as observed facts. Use only available native tools and approved actions.\n\n${role.body}`:'';}catch{return 'The saved Agency role is unavailable or changed. Preserve the task and base capabilities; inspect naumi_agency_agents current and explicitly select a verified role before claiming it is active.';}},
  update(agent,args,{signal}={}){
   valid(agent);if(!Number.isSafeInteger(args.expectedRevision)||args.expectedRevision<0)throw Error('AGENCY_REVISION_REQUIRED');const requested=args.action==='clear'?null:args.roleId;if(requested!==null&&!roleId.safeParse(requested).success)throw Error('AGENCY_ROLE_NOT_FOUND');
   const operation=async()=>{signal?.throwIfAborted();await ctx.sessions.flush(valid(agent).session);pending.delete(agent.id);signal?.throwIfAborted();const before=state(agent);if(before.revision!==args.expectedRevision)throw Error('AGENCY_REVISION_CONFLICT');const role=requested===null?null:catalog.read(requested);if(before.roleId===requested&&(role===null||before.roleSHA256===role.sha256&&before.sourceCommit===role.sourceCommit))return this.current(agent);
    const record=recordSchema.parse({sessionId:agent.session.id,revision:before.revision+1,roleId:requested,roleSHA256:role?.sha256??null,sourceCommit:catalog.pin.commit,updatedAt:new Date().toISOString()});pending.add(agent.id);appendPluginRecord(agent.session,AGENCY_ROLE_EVENT,record);await ctx.sessions.flush(agent.session);pending.delete(agent.id);return this.current(agent);
   };
   const run=(lanes.get(agent.id)??Promise.resolve()).then(operation),tail=run.catch(()=>{});lanes.set(agent.id,tail);return run.finally(()=>{if(lanes.get(agent.id)===tail)lanes.delete(agent.id);});
  },
  async close(){closed=true;await Promise.all([...lanes.values()]);},
 };
}
export function createAgencyTool(service){return defineTool({name:'naumi_agency_agents',description:'Use the bundled Agency Agents Chinese expert-role library. search returns paged names/descriptions; read loads one complete role for the current task or for an existing native subagent prompt. current reads this exact session selection and revision. activate/clear require current expectedRevision and only change this session task-method context, never model, permissions, tools or Bot identity. No automatic team creation, execution or external calls. After uncertain persistence, read current before any further change.',parameters:{action:{type:'string',enum:['search','read','current','activate','clear'],required:true},query:{type:'string'},department:{type:'string'},offset:{type:'integer'},limit:{type:'integer'},roleId:{type:'string'},expectedRevision:{type:'integer'}},output:{schema:{type:'json'},render:(_a,v)=>[{type:'text',text:JSON.stringify(v)}]},execute:(args,exec)=>{exec.signal?.throwIfAborted();switch(args.action){case'search':return service.catalog.search(args);case'read':return service.catalog.read(args.roleId);case'current':return service.current(exec.agent);case'activate':case'clear':return service.update(exec.agent,args,{signal:exec.signal});default:throw Error('AGENCY_ACTION_INVALID');}}});}
export function installAgencyAgents(ctx,{catalog}={}){return ctx.inject(['agents','sessions','sessionProjections','tools','systemPrompt','skills'],async scope=>{
 const projection=await scope.sessionProjections.register(agencyRoleProjection),service=createAgencyService(scope,projection,catalog),installed=new Map();
 scope.plugin(filesystemSkills,{providerName:'naumi-agency-agents',includeDefaultRoots:false,watch:false,customSkillDirs:[],bundledSkillDir:fileURLToPath(new URL('./agency-skills/',import.meta.url))});
 const install=agent=>{if(installed.has(agent))return;const ds=[];try{ds.push(agent.ctx.tools.register(createAgencyTool(service)));ds.push(agent.ctx.systemPrompt.context({name:'naumi:agency-role',order:agent.ctx.systemPrompt.getContextOrder('TEAM_IDENTITY')+2,required:true,interpolate:false,text:()=>service.context(agent)}));installed.set(agent,()=>ds.reverse().forEach(d=>d()));}catch(e){ds.reverse().forEach(d=>d());throw e;}};
 // Creation is a serial/bailing native event. Install before optional listeners
 // which may return a value, and never return our disposer from this listener.
 scope.on('agent/created',({agent})=>{install(agent);},{prepend:true});scope.on('agent/disposed',({agent})=>{installed.get(agent)?.();installed.delete(agent);});for(const agent of scope.agents.list())install(agent);
 scope.effect(()=>async()=>{for(const dispose of installed.values())dispose();installed.clear();await service.close();});
});}
