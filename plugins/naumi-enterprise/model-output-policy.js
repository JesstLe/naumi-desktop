// Native model capacity remains truthful for context planning. Only an implicit
// answer ceiling is omitted; explicit caller budgets (including compaction) stay.
export const OUTPUT_POLICY='provider-default';
export const OUTPUT_TOKEN_FIELDS=['max_tokens','max_completion_tokens','max_output_tokens'];
export function providerOutputOptions(api,options,policy){
 if(policy!==OUTPUT_POLICY||options?.maxTokens!==undefined||!['openai-completions','openai-responses'].includes(api))return options;
 const original=options?.onPayload;
 return {...options,onPayload:async(payload,model)=>{
  const candidate=await original?.(payload,model)??payload;
  if(!candidate||typeof candidate!=='object'||Array.isArray(candidate))throw Error('MODEL_OUTPUT_PAYLOAD_INVALID');
  const result={...candidate};for(const field of OUTPUT_TOKEN_FIELDS)delete result[field];return result;
 }};
}
