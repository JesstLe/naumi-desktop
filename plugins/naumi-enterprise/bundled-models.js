import fs from 'node:fs';
import {bundledModelCapacity} from './bundled-model-capacity.js';
import {appendPluginRecord} from '@deepseek-ai/dsh-session';
import {ModelRequestTrace} from './model-request-trace.js';
import {installModelClient,sanitizeReasoningSelection} from './account-models.js';
export class BundledModels{
 constructor(value,{home}={}){value=bundledModelCapacity(value);this.mode='bundled';this.revision=value.revision;this.recovery=value.recovery;this.retired=value.recovery?.retired??[];this.keys=new Map();this.value={revision:1,routes:Object.entries(value.providers).map(([provider,p])=>{this.keys.set(provider,value.refs[p.apiKeyEnv]);return {id:p.models[0].id,provider,group:'Naumi',api:p.api,baseURL:p.baseURL,wireModel:value.wireModels[provider],model:p.models[0]};})};this.trace=new ModelRequestTrace({home,client:this});}
 async refresh(){return this.value;}
 allowed(v){return !!v&&this.value.routes.some(r=>r.provider===v.provider&&r.model.id===v.model);}
 resolveSelection(v){if(this.allowed(v))return v;const retired=this.retired.find(r=>r.provider===v?.provider&&r.model===v?.model),same=this.value.routes.find(r=>r.model.id===v?.model),fallback=this.recovery?.fallback;if(retired)return {...retired.replacement};if(same)return{provider:same.provider,model:same.model.id};if(fallback)return{...fallback};const first=this.value.routes[0];return{provider:first.provider,model:first.model.id};}
 select(agent){const current=agent.model.current();if(this.allowed(current)){const cleaned=sanitizeReasoningSelection(this.value.routes,current);if(cleaned!==current)agent.model.select(cleaned);return;}const selected=this.resolveSelection(current),retired=this.retired.find(r=>r.provider===current?.provider&&r.model===current?.model);agent.model.select(selected);if(retired&&agent.session?.append)appendPluginRecord(agent.session,'plugin:naumi/model-retirement',{version:1,revision:this.revision,fromName:retired.name,toName:this.value.routes.find(r=>r.provider===selected.provider&&r.model.id===selected.model).model.name,reason:'retired',historyPreserved:true});}
 close(){this.trace.close();}
 resolveApiKey(provider){const key=this.keys.get(provider);if(!key)throw Error('BUNDLED_MODEL_CREDENTIAL_MISSING');return key;}
}
export function installBundledModels(ctx,{config=process.env.NAUMI_BUNDLED_MODELS_CONFIG,home=process.env.DSH_HOME}={}){
 if(!config)return;if(process.env.NAUMI_ACCOUNT_MODELS_CONFIG||process.env.NAUMI_ACCOUNT_MODELS_TOKEN||process.env.NAUMI_MODEL_POLICY)throw Error('BUNDLED_MODEL_CONTROL_CONFLICT');delete process.env.NAUMI_BUNDLED_MODELS_CONFIG;
 if(fs.lstatSync(config).isSymbolicLink()||fs.statSync(config).size>524288)throw Error('BUNDLED_MODEL_CONFIG_INVALID');const v=JSON.parse(fs.readFileSync(config));if(v.version!==2||v.mode!=='bundled-release'||!v.providers||!v.refs||!v.wireModels)throw Error('BUNDLED_MODEL_CONFIG_INVALID');
 return ctx.inject(['llm','agents','agentDefaultModel'],scope=>installModelClient(scope,new BundledModels(v,{home}),'naumiBundledModels'));
}
