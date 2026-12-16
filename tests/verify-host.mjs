// Local protocol integration. No turns, account requests or reads of the user's chat history.
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,rmSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,resolve,dirname} from 'node:path';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const lab = fileURLToPath(new URL('../dashboard/',import.meta.url));
const home = mkdtempSync(join(lab,'.usage-host-check-'));
const env = {...process.env,CODEX_HOME:home};
const cli = process.platform==='win32'?'codex.exe':'codex';
const options = {env,cwd:home,windowsHide:true};
const add = (...args)=>JSON.parse(execFileSync(cli,['plugin',...args,'--json'],{...options,encoding:'utf8',timeout:30000}));
let host;
let serial=0;
const pending=new Map();
function rpc(method,params) {
  return new Promise((resolve,reject)=>{
    const id=++serial;
    const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Timeout: '+method))},30000);
    pending.set(id, (result,error)=>{clearTimeout(timer);error?reject(new Error(method+' '+JSON.stringify(error))):resolve(result)});
    host.stdin.write(JSON.stringify({method,id,params})+'\n');
  });
}
const finger = id=>createHash('sha256').update(id).digest('hex').slice(0,12);
try {
  const market = add('marketplace','add',lab);
  const installed=add('add','usage-dashboard@'+market.marketplaceName);
  console.log('Installed in disposable profile:',installed.pluginId,installed.version);
  // Prevent startup model prewarming from reaching an external service.
  host = spawn(cli,['app-server','--stdio','-c','openai_base_url="http://127.0.0.1:1/v1"'],options);
  host.stderr.on('data',b=>{if(/ERROR|WARN|failed/i.test(b.toString())) console.error(b.toString().slice(0,400))});
  host.on('exit',code=>{for(const callback of pending.values()) callback(null,'host exit '+code)});
  createInterface({input:host.stdout}).on('line',line=>{
    const msg=JSON.parse(line);
    if (msg.method) {
      if (msg.id!=null) host.stdin.write(JSON.stringify({id:msg.id,error:{code:-32601,message:'No client handlers'}})+'\n');
      if(/mcp.*(?:status|startup)/i.test(msg.method)&&msg.params?.error)console.error(msg.params.error);
      return;
    }
    pending.get(msg.id)?.(msg.result,msg.error);
    pending.delete(msg.id);
  });
  const init=await rpc('initialize',{clientInfo:{name:'usage_lab',title:'Local Panel Lab',version:'0.1.0'},capabilities:{experimentalApi:true}});
  host.stdin.write(JSON.stringify({method:'initialized'})+'\n');
  console.log('Host:',init.userAgent?.split(' ')[0]);

  const ids=[],files=[];
  const dir=join(home,'sessions','fixture');
  mkdirSync(dir,{recursive:true});
  function event(type,info) {
    return JSON.stringify({type:'event_msg',timestamp:new Date().toISOString(),payload:{type,info}})+'\n';
  }
  function record(total,delta){
    const usage=n=>({input_tokens:n-1,cached_input_tokens:0,output_tokens:1,total_tokens:n});
    return event('token_count',{total_token_usage:usage(total),last_token_usage:usage(delta)});
  }
  for(const count of [100,200]){
    const {thread}=await rpc('thread/start',{cwd:home,ephemeral:true,approvalPolicy:'never',sandbox:'read-only'});
    assert.ok(thread.id);
    ids.push(thread.id);
    const file=join(dir,'rollout-fixture-'+thread.id+'.jsonl');
    files.push(file);
    writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:thread.id,
      creator_account_id:'demo',creator_user_id:'test'}})+'\n'+event('task_started')+record(count,count));
  }
  assert.notEqual(ids[0],ids[1]);
  const status=await rpc('mcpServerStatus/list',{threadId:ids[0]});
  const row=status.data.find(r=>Object.values(r.tools??{}).some(t=>t.name==='open_usage_dashboard'));
  if (!row) console.error('MCP discovery:',status.data.map(r=>[r.name,r.runtimeStatus,Object.keys(r.tools??{})]));
  assert.ok(row,'No panel tool discovered');
  const entry=Object.values(row.tools).find(t=>t.name==='open_usage_dashboard');
  assert.equal(entry._meta['openai/ui'].entrypoints[0].type,'thread');
  console.log('Thread entrypoint:',row.name);
  const res=await rpc('mcpServer/resource/read',{threadId:ids[0],server:row.name,uri:entry._meta.ui.resourceUri});
  assert.match(res.contents[0].mimeType,/profile=mcp-app/);
  assert.ok(res.contents[0].text.includes('ui/initialize'));
  assert.ok(res.contents[0].text.includes('id="today-rate"'));
  assert.ok(res.contents[0].text.includes('id="period-rate"'));
  assert.ok(res.contents[0].text.includes('id="heat-grid"'));
  assert.ok(res.contents[0].text.includes('id="theme-toggle"'));
  assert.ok(res.contents[0].text.includes('function createActivity('));
  console.log('HTML resource OK');
  const call=async (i,tool='open_usage_dashboard',args={})=>{
    const raw=await rpc('mcpServer/tool/call',{threadId:ids[i],server:row.name,tool,arguments:args});
    const out=raw.structuredContent??JSON.parse(raw.content[0].text);
    if(tool==='set_dashboard_theme')return out;
    assert.equal(out.thread,finger(ids[i]));
    console.log(i?'B':'A',tool,out.total.total);
    return out;
  };
  const first=await call(0);
  assert.equal(first.theme,'auto');
  assert.deepEqual(await call(0,'set_dashboard_theme',{theme:'dark'}),{theme:'dark',persistent:true});
  assert.equal(first.total.total,100);
  assert.equal(first.history.total,300);
  assert.deepEqual([first.history.input,first.history.cached],[298,0]);
  assert.equal(first.history.activity.days[first.history.today],300);
  assert.equal(first.history.persistent,true,'Codex must supply PLUGIN_DATA');
  const saved=await call(0,'set_usage_start',{start:'2000-01-01'});
  assert.equal(saved.history.from,'2000-01-01');
  const second=await call(1);
  assert.equal(second.theme,'dark');
  assert.equal((await call(1,'set_dashboard_theme',{theme:'auto'})).theme,'auto');
  assert.equal(second.total.total,200);
  assert.equal(second.history.from,'2000-01-01');
  const past=await call(1,'read_local_usage',{year:2000});
  assert.deepEqual(past.history.activity,{year:2000,firstYear:2000,days:{}});
  assert.equal(past.history.total,300);
  appendFileSync(files[0],record(137,37));
  const [a,b]=await Promise.all([call(0,'read_local_usage',{force:false,end:0}),call(1,'read_local_usage',{force:true,end:0})]);
  assert.equal(b.total.total,200);
  assert.equal(a.total.total,137);
  assert.equal(a.last.total,37);
  assert.equal(a.turns[0].calls,2);
  const updated=(await call(0)).history;
  assert.deepEqual([updated.total,updated.input,updated.cached],[337,335,0]);
  assert.equal(updated.activity.days[updated.today],337);
  assert.equal((await call(1)).history.total,337);
  assert.ok(existsSync(join(home,'plugins','data','agent-plugins',
    createHash('sha256').update(market.marketplaceName).update(Buffer.from([0])).update('usage-dashboard').digest('hex'),'usage.db')));
  console.log('PASS: A/B/A, HTML, shared PLUGIN_DATA, theme and start date, concurrent append. No UI switch simulated.');
} finally {
  if(host && host.exitCode==null) {
    host.stdin.end();
    await new Promise(done=>{
      const stop=setTimeout(()=>host.kill(),3000);
      host.once('exit',()=>{clearTimeout(stop);done()});
    });
  }
  // Only the unique temporary profile created by this test may be removed.
  if(dirname(resolve(home))===resolve(lab) && existsSync(home))
    rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
