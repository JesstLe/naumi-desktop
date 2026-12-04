import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {stageEmbeddedModels} from '../desktop/scripts/stage-embedded-models.mjs';
import {BundledModels} from '../plugins/naumi-enterprise/bundled-models.js';
import {createAccountAdapter} from '../plugins/naumi-enterprise/account-models.js';

function fixture(){
 const id='m-'+('a'.repeat(24)),provider='naumi-account-'+id,ref='NAUMI_BUNDLED_'+('A'.repeat(24));
 return {version:2,mode:'bundled-release',revision:'fixture-fable-1m',providers:{[provider]:{displayName:'Naumi',api:'openai-completions',baseURL:'https://fixture.example/v1',apiKeyEnv:ref,models:[{id,name:'claude fable5.2',contextWindow:128000,maxTokens:16384,input:['text','image']}]}},wireModels:{[provider]:'claude-fable-5-2'},refs:{[ref]:'fixture-only'}};
}
test('staging persists exact 1M for Fable and hashes the effective resource without changing the source input',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'naumi-fable-1m-'));
 try{
  fs.mkdirSync(path.join(dir,'defaults'));const input=path.join(dir,'input.json'),v=fixture();fs.writeFileSync(input,JSON.stringify(v));const before=fs.readFileSync(input),pin=stageEmbeddedModels(dir,input,{bundled:true}),bytes=fs.readFileSync(path.join(dir,'defaults/bundled-models.json')),actual=JSON.parse(bytes),provider=Object.keys(v.providers)[0];
  assert.equal(actual.providers[provider].models[0].contextWindow,1000000);
  const expected=structuredClone(v);expected.providers[provider].models[0].contextWindow=1000000;expected.providers[provider].models[0].maxTokens=128000;assert.deepEqual(actual,expected);
  assert.equal(pin.sha256,createHash('sha256').update(bytes).digest('hex'));assert(before.equals(fs.readFileSync(input)));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('native Fable catalog uses 1M with the same opaque selection and no implicit output ceiling or network call',async()=>{
 const v=fixture(),before=structuredClone(v),provider=Object.keys(v.providers)[0],client=new BundledModels(v),route=client.value.routes[0],selected={provider,model:route.model.id};let selections=0;
 client.select({model:{current:()=>selected,select:()=>selections++}});
 const adapter=createAccountAdapter({get:()=>undefined},client),info=await adapter.resolveModel(provider,selected.model);
 assert.equal(info.context.contextWindow,1000000);assert.equal(info.defaultMaxTokens,undefined);assert.equal(selections,0);assert.deepEqual(v,before);assert.equal(route.wireModel,'claude-fable-5-2');assert.equal(route.model.maxTokens,128000);assert.deepEqual(route.model.input,['text','image']);
});
test('the override matches the exact bundled wire route rather than display names or other models',async()=>{
 for(const wire of ['claude-fable-5-2-other','gpt-6.2-astra','deepseek/deepseek-v4.1-flash']){const v=fixture(),provider=Object.keys(v.providers)[0];v.wireModels[provider]=wire;const client=new BundledModels(v);assert.equal(client.value.routes[0].model.contextWindow,128000);}
 const v=fixture(),provider=Object.keys(v.providers)[0];v.providers[provider].models[0].name='Renamed Fable';assert.equal(new BundledModels(v).value.routes[0].model.contextWindow,1000000);
});
