// Bundled capacity policy; not a claim that a third-party channel has no lower limit.
// Source: https://platform.claude.com/docs/en/models/fable-5-2/overview (2026-12-04).
export function bundledModelCapacity(value){
 if(value?.version!==2||value.mode!=='bundled-release')return value;
 let providers=value.providers;
 for(const [id,provider] of Object.entries(value.providers??{})){
  if(value.wireModels?.[id]!=='claude-fable-5-2')continue;
  const models=provider.models.map(model=>({...model,contextWindow:1000000,maxTokens:128000}));
  if(providers===value.providers)providers={...providers};
  providers[id]={...provider,models};
 }
 return providers===value.providers?value:{...value,providers};
}
