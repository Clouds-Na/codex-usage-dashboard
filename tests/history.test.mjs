import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,readFileSync,rmSync,realpathSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {zstdCompressSync} from 'node:zlib';
import {LogStore} from '../dashboard/plugins/usage-dashboard/logs.mjs';
import {Ledger,validStart} from '../dashboard/plugins/usage-dashboard/ledger.mjs';
import {createService} from '../dashboard/plugins/usage-dashboard/server.mjs';
import {meta,message,line,count,round,idA,idB,idC} from './fixtures.mjs';

const A={threadId:idA},B={threadId:idB},C={threadId:idC};
const zone='Asia/Shanghai';
const t0=Date.parse('2025-12-13T23:59:59+08:00');
const t1=t0+1000;
const start='2025-12-14';
function setup(t) {
  const parent=realpathSync(tmpdir());
  const root=mkdtempSync(join(parent,'usage-history-'));
  const folder=join(root,'sessions','2025','12','13');
  const archive=join(root,'archived_sessions'), dataDir=join(root,'data');
  for (const dir of [folder,archive]) mkdirSync(dir,{recursive:true});
  const file=(id,dir=folder)=>join(dir,'rollout-test-'+id+'.jsonl');
  const stores=[];
  const open=()=>{const s=new LogStore(root,{dataDir,zone});stores.push(s);return s};
  t.after(()=>{
    for(const s of stores)s.close();
    if(dirname(root)===parent && realpathSync(root)===root)rmSync(root,{recursive:true,maxRetries:4});
  });
  return {root,archive,dataDir,file,open,stores};
}

test('350 万, midnight boundary, date change, deletion, archive, restore, then 355 万',async t=>{
  const {file,open,archive}=setup(t);
  const a=meta(idA)+round(1000000,1000000,t0)+round(1200000,200000,t1);
  const b=meta(idB)+round(2000000,2000000,t0)+round(2300000,300000,t1);
  writeFileSync(file(idA),a);writeFileSync(file(idB),b);
  const s=open();
  const data=await s.read(A);
  const summary=at=>s.ledger.summary(s.states.get(idA).session.account,undefined,at);
  assert.equal(data.total.total,1200000);
  assert.equal(data.history.total,3500000);
  assert.equal(summary(t0).todayTotal,3000000);
  assert.equal(summary(t1).todayTotal,500000);
  assert.equal(summary(t1+86400000).todayTotal,0);
  assert.equal((await s.read(B,{start})).history.total,500000);
  assert.equal((await s.read(A,{start:'2025-02-30'})).error,'date');
  assert.equal((await s.read(A)).history.from,start);
  const other=open();
  assert.equal((await other.read(B)).history.total,500000);
  assert.equal(other.metrics.bytes,0);
  assert.equal((await other.read(B,{start:''})).history.total,3500000);
  unlinkSync(file(idB));
  assert.equal((await s.read(A,{force:true})).history.total,3500000);
  const zst=file(idB,archive)+'.zst';
  writeFileSync(zst,zstdCompressSync(Buffer.from(b)));
  assert.equal((await s.read(A,{force:true})).history.total,3500000);
  writeFileSync(file(idB),b+round(2350000,50000,t1+1000));
  const after=await s.read(A,{force:true});
  assert.equal(after.history.total,3550000);
  assert.equal(after.history.sessions,2);
  assert.equal(after.total.total,1200000);
  const amounts=s.ledger.db.prepare('SELECT SUM(input) i,SUM(output) o,SUM(cached) c,SUM(reasoning) r FROM daily').get();
  assert.equal(amounts.i+amounts.o,3550000);
  assert.equal(amounts.c,2485000);
  assert.ok(amounts.r>0);
});

test('restart restores turns, UTF-8 fragment, offsets and daily progress without saving private text',async t=>{
  const {file,open,dataDir}=setup(t);
  const secret='do-not-store-this-chat';
  const header=meta(idA)+message('task_started',{turn_id:secret},t0)+count(100,100,null,t0);
  const incomplete=Buffer.from(count(120,20,null,t1).replace('"info"', '"text":"中文","info"'));
  const cut=incomplete.indexOf('中')+1;
  writeFileSync(file(idA),header);
  appendFileSync(file(idA),incomplete.subarray(0,cut));
  const first=open();assert.equal((await first.read(A)).history.total,100);
  first.close();
  appendFileSync(file(idA),incomplete.subarray(cut));
  const second=open();
  const d=await second.read(A);
  assert.equal(d.history.total,120);
  assert.equal(d.latest.calls,2);
  assert.equal(second.metrics.bytes,incomplete.length);
  const add=message('task_complete',{turn_id:secret},t1+10)+message('user_message',{message:secret});
  appendFileSync(file(idA),add);
  assert.equal((await second.read(A)).latest.state,'done');
  second.close();
  const third=open();assert.equal((await third.read(A)).history.total,120);
  assert.equal(third.metrics.bytes,0);
  third.close();
  const bytes=readFileSync(join(dataDir,'usage.db'));
  for(const raw of [idA,secret,'中文','creator_user_id'])assert.equal(bytes.includes(raw),false);
});

test('account isolation, anonymous sessions, inherited balances, rollback, repeated and stale files',async t=>{
  const {file,open}=setup(t);
  const data=meta(idA)+round(100,100,t0)+round(100,100,t0)+round(120,20,t1);
  writeFileSync(file(idA),data);
  writeFileSync(file(idB),meta(idB,'demo','different')+round(400,400,t1));
  writeFileSync(file(idC),meta(idC,null,null)+round(500,500,t1));
  const s=open();
  assert.equal((await s.read(A,{start})).history.total,20);
  assert.equal((await s.read(B)).history.total,400);
  assert.equal((await s.read(B)).history.from,'');
  assert.equal((await s.read(C)).history.error,'account');
  assert.equal((await s.read(C,{start})).error,'account');
  const sub=line({type:'session_meta',payload:{...JSON.parse(meta(idC)).payload,parent_thread_id:idA}});
  writeFileSync(file(idC),sub+round(80,10,t1)+round(95,15,t1+100));
  assert.equal((await s.read(C)).history.total,35);
  assert.equal((await s.read(A,{start:''})).history.total,135);
  writeFileSync(file(idA),meta(idA)+round(50,50,t0));
  assert.equal((await s.read(A)).history.total,135);
  const reset=data+round(20,20,t1+1000)+round(50,30,t1+2000);
  writeFileSync(file(idA),reset);
  assert.equal((await s.read(A)).history.total,165);
  s.ledger.db.exec('DELETE FROM checkpoints');
  s.close();
  const fresh=open();
  assert.equal((await fresh.read(A)).history.total,165);
  assert.equal((await fresh.read(A)).history.uncertain,1);
});

test('late replay of an older snapshot does not create another reset segment',async t=>{
  const {file,open}=setup(t);
  const first=count(100,100,null,t0), second=count(120,20,null,t1);
  writeFileSync(file(idA),meta(idA)+first+second);
  const s=open();
  assert.equal((await s.read(A)).history.total,120);
  appendFileSync(file(idA),first+second+count(150,30,null,t1+1000));
  const data=await s.read(A);
  assert.equal(data.history.total,150);
  assert.equal(data.calls,3);
});

test('a stale reader cannot overwrite a new owner after a crash',async t=>{
  const {file,dataDir,open}=setup(t);
  writeFileSync(file(idA),meta(idA)+round(100,100,t0));
  const store=open();
  await store.read(A);
  const ledger=store.ledger;
  const {thread,revision}=ledger.db.prepare('SELECT thread,revision FROM checkpoints').get();
  const former=ledger.claim(thread,revision);
  assert.ok(former);
  ledger.db.exec('UPDATE readers SET expires=0');
  const fresh=new Ledger(dataDir,zone);
  try {
    const current=fresh.claim(thread,revision);
    assert.ok(current);
    assert.equal(ledger.save(thread,former,store.states.get(idA),0,''),false);
    assert.equal(fresh.release(thread,current),1);
  } finally {fresh.close()}
});

test('an interrupted transaction rolls back daily rows, progress and cursor',async t=>{
  const {file,open}=setup(t);
  writeFileSync(file(idA),meta(idA)+round(100,100,t0));
  const s=open();
  await s.read(A);
  const db=s.ledger.db;
  const cursor=db.prepare('SELECT revision FROM checkpoints').get().revision;
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON checkpoints BEGIN SELECT RAISE(ABORT,'interrupt'); END;");
  appendFileSync(file(idA),round(125,25,t1));
  assert.ok((await s.read(A)).error);
  assert.equal(db.prepare('SELECT sum(total) AS n FROM daily').get().n,100);
  assert.equal(db.prepare('SELECT revision FROM checkpoints').get().revision,cursor);
  db.exec('DROP TRIGGER stop');
  assert.equal((await s.read(A)).history.total,125);
  assert.equal((await s.read(A)).history.total,125);
});

test('different OS processes share first scan and append, including a closed panel thread',async t=>{
  const {file,root,dataDir,open}=setup(t);
  const data=[idA,idB,idC].map((id,i)=>meta(id)+round(100,100,t0)+message('user_message',{message:'x'.repeat(100000+i)}));
  const bytes=data.reduce((n,r,i)=>{writeFileSync(file([idA,idB,idC][i]),r);return n+Buffer.byteLength(r)},0);
  const moduleUrl=new URL('../dashboard/plugins/usage-dashboard/logs.mjs',import.meta.url).href;
  const cmd=`import {LogStore} from '${moduleUrl}';
    const [root,dataDir,threadId]=process.argv.slice(1);
    const s=new LogStore(root,{dataDir,zone:'Asia/Shanghai'});
    const d=await s.read({threadId});
    console.log(JSON.stringify({n:d.history.total,bytes:s.metrics.bytes,limited:d.limited}));s.close();`;
  const run=async id=>JSON.parse((await promisify(execFile)(process.execPath,
    ['--input-type=module','-e',cmd,root,dataDir,id],{windowsHide:true})).stdout);
  const race=async(n,size)=>{
    const results=await Promise.all([run(idA),run(idB),run(idA)]);
    for(const r of results){assert.equal(r.limited,false);assert.equal(r.n,n)}
    assert.equal(results.reduce((v,r)=>v+r.bytes,0),size);
  };
  await race(300,bytes);
  const changes=[round(120,20,t1),round(130,30,t1),round(105,5,t1)];
  changes.forEach((r,i)=>appendFileSync(file([idA,idB,idC][i]),r));
  await race(355,changes.reduce((n,v)=>n+Buffer.byteLength(v),0));
  const s=open();assert.equal((await s.read(A)).history.total,355);
  assert.equal(s.metrics.bytes,0);
});

test('only the settings tool can change the date, scope comes from the host',async t=>{
  const {file,root,dataDir,stores}=setup(t);
  writeFileSync(file(idA),meta(idA)+round(100,100,t0)+round(120,20,t1));
  const service=createService(root,{dataDir,zone});stores.push(service);
  const call=async(name,args)=>(await service.route('tools/call',{name,_meta:A,arguments:args})).structuredContent;
  assert.equal((await call('read_local_usage',{start})).history.total,120);
  assert.equal((await call('set_usage_start',{start})).history.total,20);
  assert.equal((await call('set_usage_start',{start:'9999-12-31'})).error,'date');
  assert.equal((await call('set_usage_start',{start:''})).history.total,120);
  assert.equal(validStart('2024-02-29','2024-03-01'),true);
  assert.equal(validStart('2024-02-30','2024-03-01'),false);
  const transient=new Ledger();
  assert.equal(transient.summary('demo',start).error,'storage');
  transient.close();
});
