import {LlmError} from '@deepseek-ai/dsh-llm';
const safeId=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value)?value:null;
const RETRYABLE_FAILURE_CODES=new Set(['EMPTY_RESPONSE','MODEL_RATE_LIMITED','MODEL_UPSTREAM_UNAVAILABLE','MODEL_CONNECTION_UNKNOWN','ACCOUNT_MODEL_REFRESH_TIMEOUT','ACCOUNT_MODEL_UNAVAILABLE','ACCOUNT_MODEL_PROVISION_FAILED']);
export function classifyModelFailure(error){
 const chain=[];for(let e=error,n=0;e&&n<6;e=e.cause,n++)chain.push(e);const text=chain.map(e=>String(e.message??'')).join('\n').slice(0,32768),codes=chain.map(e=>e.code??e.failure?.code),status=chain.map(e=>e.status??e.failure?.status).find(Number.isInteger)??(Number(text.match(/(?:^|\s)([45]\d\d)(?=\s|:|\{|$)/)?.[1]??text.match(/"(?:status|error_code)"\s*:\s*"?([45]\d\d)/)?.[1])||undefined);
 const requestId=safeId(chain.map(e=>e.failure?.requestId??e.requestId).find(Boolean))??safeId(text.match(/request[ _-]?id["']?\s*[:=]\s*["']?(\d{14}[a-zA-Z0-9_-]*)/i)?.[1]),rayId=safeId(text.match(/"ray_id"\s*:\s*"([a-f0-9-]+)"/i)?.[1]);let code,message,outcome;
 const offloadImages=chain.map(e=>e.failure?.offloadImages??e.offloadImages).find(x=>Number.isSafeInteger(x)&&x>0);
 if(codes.includes('ABORTED')||chain.some(e=>e.name==='AbortError'))return{code:'ABORTED',message:'请求已停止。',outcome:'CANCELLED_UNKNOWN',requestId,rayId};
 const accountCode=codes.find(c=>typeof c==='string'&&c.startsWith('ACCOUNT_MODEL_'));
 if(accountCode){
  code=accountCode;
  outcome='NOT_SENT';
  if(accountCode==='ACCOUNT_MODEL_LOGIN_REQUIRED')message='企业账号登录态已失效，请重新登录。';
  else if(accountCode==='ACCOUNT_MODEL_ACCOUNT_DISABLED')message='当前企业账号已停用，请联系管理员。';
  else if(accountCode==='ACCOUNT_MODEL_REFRESH_TIMEOUT')message='模型凭据刷新超时，稍后将重试。';
  else if(accountCode==='ACCOUNT_MODEL_UNAVAILABLE'||accountCode==='ACCOUNT_MODEL_PROVISION_FAILED')message='模型配置服务暂时繁忙，稍后将重试。';
  else message='模型配置状态异常，请检查账号连接后重试。';
 }
 else if(codes.includes('MODEL_TRACE_UNAVAILABLE')){code='MODEL_TRACE_UNAVAILABLE';message='本地请求记录暂不可用，本次尚未发送。';outcome='NOT_SENT';}
 else if(codes.includes('IMAGE_OFFLOAD_REQUIRED')){code='IMAGE_OFFLOAD_REQUIRED';message='当前会话附带的图片超过单次请求上限，原会话已保留。';outcome='NOT_SENT';}
 else if(/model_not_found|no available channel/i.test(text)){code='MODEL_CHANNEL_UNAVAILABLE';message='当前模型暂无可用渠道，请在当前会话选择可用模型后重试。';outcome='REJECTED';}
 else if(status===402||codes.includes('insufficient_credits')){code='MODEL_INSUFFICIENT_CREDITS';message='模型账户积分或余额不足，请核对可用额度。';outcome='REJECTED';}
 else if(status===429||codes.some(c=>['RATE_LIMIT','RATE_LIMITED','QUOTA_EXCEEDED'].includes(c))){code='MODEL_RATE_LIMITED';message='当前模型暂时繁忙或触发限流，请稍后重试。';outcome='REJECTED_TEMPORARY';}
 else if(status===401||status===403||codes.some(c=>['AUTH','AUTHENTICATION_FAILED','UNAUTHORIZED','FORBIDDEN','INVALID_CREDENTIAL'].includes(c))){code='MODEL_AUTH_FAILED';message='当前连接凭据或模型访问权限异常，请检查授权。';outcome='REJECTED';}
 else if(status>=500||/origin_bad_gateway|overload/i.test(text)||codes.includes('SERVER')){code='MODEL_UPSTREAM_UNAVAILABLE';message='模型上游服务暂时不可用'+(status?'（'+status+'）':'')+'，请稍后重试。';outcome='UNKNOWN';}
 else if(codes.includes('CONTEXT_WINDOW_EXCEEDED')){code='CONTEXT_WINDOW_EXCEEDED';message='历史内容超过当前模型的上下文容量，原会话已保留。';outcome='REJECTED';}
 else if(codes.includes('MAX_TOKENS')){code='MAX_TOKENS';message='上游输出被截断，原会话已保留。';outcome='COMPLETED_PARTIAL';}
 else if(codes.includes('EMPTY_RESPONSE')){code='EMPTY_RESPONSE';message='模型本次未返回有效内容，请稍后重试。';outcome='UNKNOWN';}
 else if(codes.some(c=>['TIMEOUT','NETWORK','CONNECTION_ERROR','TRANSPORT','MODEL_STREAM_INCOMPLETE','STREAM_CLOSED'].includes(c))||chain.some(e=>e.name==='TypeError'||e.name==='TimeoutError')||/aborted due to timeout|timed?\s*out|econnreset|econnrefused|etimedout|socket hang up|other side closed|terminated|premature close/i.test(text)){code='MODEL_CONNECTION_UNKNOWN';message='模型连接中断或超时，请稍后重试。';outcome='UNKNOWN';}
 else if(status===413||/payload too large|request body too large|length limit exceeded/i.test(text)){code='MODEL_REQUEST_TOO_LARGE';message='单次请求体超过模型上限，请减少单次输入内容或附件后重试。';outcome='REJECTED';}
 else if(status===400||codes.includes('INVALID_REQUEST')){code='MODEL_INVALID_REQUEST';message='模型请求参数或消息格式被拒绝，原会话已保留。';outcome='REJECTED';}
 else{code='MODEL_REQUEST_FAILED';message='模型请求未完成，请查看任务记录。';outcome='UNKNOWN';}
 const retryMs=chain.map(e=>e.providerRetryAfterMs??e.failure?.providerRetryAfterMs).find(x=>Number.isFinite(x)&&x>0)??(Number(text.match(/"retry_after"\s*:\s*(\d+)/)?.[1])*1000);
 const suffix=RETRYABLE_FAILURE_CODES.has(code)?' 未切换模型。':' 本次未自动重发或切换模型。';
 return{code,message:message+suffix,outcome,status,requestId,rayId,...code==='IMAGE_OFFLOAD_REQUIRED'&&offloadImages?{offloadImages}:{},...Number.isFinite(retryMs)&&retryMs>0&&retryMs<=86400000?{retryAfterMs:retryMs}:{}};
}
export function publicModelFailure(error,reference){const f=classifyModelFailure(error);return new LlmError(f.message+' 诊断编号：'+reference,f.code,{...f.status?{status:f.status}:{},...f.retryAfterMs?{providerRetryAfterMs:f.retryAfterMs}:{},...f.offloadImages?{offloadImages:f.offloadImages}:{},requestId:reference});}
