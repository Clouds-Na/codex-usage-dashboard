import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {zstdCompressSync} from 'node:zlib';
import {LogStore} from '../dashboard/plugins/usage-dashboard/logs.mjs';
import {fingerprint} from '../dashboard/plugins/usage-dashboard/usage.mjs';
import {createService} from '../dashboard/plugins/usage-dashboard/server.mjs';
import {idA,idB,idC,meta,message,count,limit,round} from './fixtures.mjs';

const A={threadId:idA,thread_id:idA}, B={thread_id:idB};
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'usage-test-'));
  const dir=join(root,'sessions','2026','12','14');
  const archive=join(root,'archived_sessions');
  mkdirSync(dir,{recursive:true});mkdirSync(archive);
  const path=(id,base=dir)=>join(base,'rollout-test-'+id+'.jsonl');
  const store=new LogStore(root);
  t.after(()=>{
    store.close();
    if(dirname(resolve(root))===resolve(tmpdir()))rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  return {path,store,root,archive};
}
test('host metadata and file header must agree, no fallback to active thread',async t=>{
  const {path,store}=setup(t);
  writeFileSync(path(idA),meta(idB));
  assert.equal((await store.read({})).error,'missing');
  assert.equal((await store.read({...A,thread_id:idB})).error,'conflict');
  assert.equal((await store.read(A)).error,'mismatch');
  assert.equal((await store.read(B)).error,'not-found');
});
test('duplicate cumulative snapshots, interruption, reset and recovery',async t=>{
  const {path,store}=setup(t);
  writeFileSync(path(idA),meta(idA)+round(100,100)+message('task_started')+count(100,100)+
    count(130,30)+count(160,30)+message('turn_aborted')+round(20,20)+round(50,30));
  const data=await store.read(A);
  assert.equal(data.total.total,50);
  assert.equal(data.last.total,30);
  assert.equal(data.partial,true);
  assert.deepEqual(data.turns.map(v=>v.usage?.total),[100,60,undefined,30]);
  assert.deepEqual(data.turns.map(v=>v.partial),[false,true,true,false]);
  assert.equal(data.turns[1].state,'interrupted');
  assert.equal(data.calls,4);
  assert.equal(data.turns[1].usage.cached,42);
});
test('primary and secondary have independent timestamps and matching user + account',async t=>{
  const {path,store}=setup(t);
  const at=Date.now();
  writeFileSync(path(idA),meta(idA)+round(150,150,at,{primary:limit(12),secondary:limit(33,10080)}));
  writeFileSync(path(idB),meta(idB)+round(500,500,at+1000,{primary:limit(16),secondary:limit(110)})+
    message('token_count',{rate_limits:{primary:limit(91),limit_id:'other'}},at+2000));
  writeFileSync(path(idC),meta(idC,'demo','else')+round(200,200,at+5000,{primary:limit(99)}));
  const data=await store.read(A);
  assert.equal(data.total.total,150);
  assert.equal(data.limits.primary.used,16);
  assert.equal(data.limits.secondary.used,33);
  assert.equal((await store.read({threadId:idC})).limits.primary.used,99);
  writeFileSync(path(idA),meta(idA,null,null)+round(100,100));
  const unknown=await store.read(A);
  assert.equal(unknown.scope,'thread');
  assert.deepEqual(unknown.limits,{});
});
test('unfinished UTF-8 line, very large unrelated line, append and truncate',async t=>{
  const {path,store}=setup(t);
  const f=path(idA);
  const chunk=Buffer.from(count(300,200).replace('"info"', '"text":"中文","info"'));
  const split=chunk.indexOf('中')+1;
  writeFileSync(f,meta(idA)+message('task_started')+count(100,100)+
    message('user_message',{message:'a'.repeat(5*1024*1024)}));
  appendFileSync(f,chunk.subarray(0,split));
  assert.equal((await store.read(A)).total.total,100);
  const n=store.metrics.bytes;
  appendFileSync(f,chunk.subarray(split));
  const data=await store.read(A);
  assert.equal(data.total.total,300);
  assert.equal(data.calls,2);
  assert.equal(data.latest.state,'running');
  assert.equal(store.metrics.bytes-n,chunk.length-split);
  assert.equal(store.metrics.rebuilds,1);
  await store.read(A,{force:true});
  assert.equal(store.metrics.bytes-n,chunk.length-split);
  writeFileSync(f,meta(idA)+round(40,40));
  assert.equal((await store.read(A)).total.total,40);
  assert.equal(store.metrics.rebuilds,2);
});
test('compressed archive, duplicate preferred plain, corrupt archive is reported',async t=>{
  const {path,store,archive}=setup(t);
  const zst=path(idA,archive)+'.zst';
  writeFileSync(zst,zstdCompressSync(Buffer.from((meta(idA)+round(1234,1234)).trimEnd())));
  assert.equal((await store.read(A)).latest.state,'done');
  assert.equal((await store.read(A)).total.total,1234);
  writeFileSync(path(idA),meta(idA)+round(2200,2200));
  assert.equal((await store.read(A,{force:true})).total.total,2200);
  assert.equal(store.files.size,1);
  renameSync(path(idA),path(idA,archive));
  assert.equal((await store.read(A,{force:true})).total.total,2200);
  writeFileSync(path(idB)+'.zst','invalid');
  assert.equal((await store.read(B,{force:true})).error,'unreadable');
  assert.equal((await store.read(A)).limited,true);
});
test('directory watcher notices B while A stays active, unread changes reconcile after idle',async t=>{
  const {path,store}=setup(t);
  const now=Date.now();
  writeFileSync(path(idA),meta(idA)+round(100,100,now,{primary:limit(21)}));
  writeFileSync(path(idB),meta(idB)+round(200,200,now-2000));
  assert.equal((await store.read(A)).watching,true);
  const delta=round(240,40,now+5000,{primary:limit(27)});
  const bytes=store.metrics.bytes;
  appendFileSync(path(idB),delta);
  for(let i=0;i<100&&!store.metrics.signals;i++)await wait(20);
  assert.ok(store.metrics.signals>0);
  const current=await store.read(A);
  assert.equal(current.limits.primary.used,27);
  assert.equal(current.total.total,100);
  assert.equal(store.metrics.bytes-bytes,Buffer.byteLength(delta));
  store.close();
  appendFileSync(path(idB),round(400,160,now+8000,{primary:limit(28)}));
  assert.equal((await store.read(A)).limits.primary.used,28);
  const [first,second]=await Promise.all([store.read(A),store.read(B)]);
  assert.deepEqual([first.total.total,second.total.total],[100,400]);
});
test('pagination and app tools only use the ID supplied by the host',async t=>{
  const {root,path}=setup(t);
  writeFileSync(path(idA),meta(idA)+message('user_message',{message:'private text'})+
    Array.from({length:37},(_,i)=>round((i+1)*10,10)).join(''));
  const service=createService(root);
  t.after(()=>service.close());
  const call=(args)=>service.route('tools/call',{name:'read_local_usage',_meta:A,arguments:args});
  const result=await call({threadId:idB});
  assert.doesNotMatch(JSON.stringify(result),/private text|00000000-0000-4000-8000-|owner/);
  assert.equal(result.structuredContent.thread,fingerprint(idA));
  assert.equal(result.structuredContent.turns[0].n,22);
  assert.equal((await call({end:21})).structuredContent.turns[0].n,6);
  assert.equal((await call({end:5})).structuredContent.turns.length,5);
  await assert.rejects(call({end:-5}),{code:-32602});
});
test('incomplete or missing usage stays unknown, not zero',async t=>{
  const {path,store}=setup(t);
  writeFileSync(path(idA),'');
  assert.equal((await store.read(A)).error,'pending');
  appendFileSync(path(idA),meta(idA)+message('task_started')+'{"type":"event_msg","payload":{"type":"token_count",\n'+
    message('token_count',{info:null,rate_limits:{primary:limit(0)}})+message('task_complete'));
  const data=await store.read(A);
  assert.equal(data.limits.primary.used,0);
  assert.equal(data.total,null);
  assert.equal(data.latest.usage,null);
  assert.equal(data.latest.partial,true);
});
