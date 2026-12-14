export const idA='00000000-0000-4000-8000-00000000000a';
export const idB='00000000-0000-4000-8000-00000000000b';
export const idC='00000000-0000-4000-8000-00000000000c';
export const line=o=>JSON.stringify(o)+'\n';
export const meta=(id,account='demo',user='owner')=>line({
  type:'session_meta',payload:{id,creator_account_id:account,creator_user_id:user}
});
export const message=(type,payload={},at=Date.now())=>line({
  timestamp:new Date(at).toISOString(),type:'event_msg',payload:{type,...payload}
});
export function amount(n) {
  const output_tokens=Math.floor(n/10);
  return {total_tokens:n,input_tokens:n-output_tokens,cached_input_tokens:Math.floor(n*.7),
    output_tokens,reasoning_output_tokens:Math.floor(output_tokens/3)};
}
export const count=(n,delta,rate_limits,at)=>message('token_count',{
  info:{total_token_usage:amount(n),last_token_usage:amount(delta)},rate_limits
},at);
export const limit=(used_percent,window_minutes=300,reset=Date.now()+600000)=>
  ({used_percent,window_minutes,resets_at:Math.floor(reset/1000)});
export function round(n,delta,at=Date.now(),limits=undefined){
  return message('task_started',{turn_id:String(n)},at-1000)+count(n,delta,limits,at)+
    message('task_complete',{turn_id:String(n)},at);
}
