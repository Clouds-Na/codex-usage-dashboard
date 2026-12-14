import {readdirSync,watch} from 'node:fs';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {createZstdDecompress} from 'node:zlib';
import {Session,snapshot,threadFrom,threadPattern} from './usage.mjs';

const MAX_RECORD = 4*1024*1024;
const relevant = /"type"\s*:\s*"(?:token_count|task_started|task_complete|turn_started|turn_complete|turn_aborted|task_aborted)"/;
const empty = Buffer.alloc(0);

// Bound memory even for tool outputs or embedded images much larger than a usage event.
class Lines {
  constructor(session) {
    this.session = session;
    this.parts = [];
    this.bytes = 0;
    this.skip = false;
  }
  push(chunk) {
    let start = 0;
    while (start < chunk.length) {
      const next = chunk.indexOf(10,start);
      const part = chunk.subarray(start,next === -1 ? chunk.length : next);
      if (!this.skip) {
        this.bytes += part.length;
        if (this.bytes <= MAX_RECORD) this.parts.push(part);
        else {
          if (!this.session.header) throw new Error('large-header');
          this.skip = true;
          const prefix = (this.parts[0] || part).subarray(0,512).toString();
          if (relevant.test(prefix)) this.session.gap();
          this.parts = [];
        }
      }
      if (next === -1) return;
      this.finish();
      start = next+1;
    }
  }
  finish() {
    if (!this.skip && this.bytes) {
      const line = this.parts.length===1 ? this.parts[0] : Buffer.concat(this.parts);
      const prefix = line.subarray(0,512).toString('utf8');
      if (!this.session.header || relevant.test(prefix)) {
        try {
          this.session.accept(JSON.parse(line.toString('utf8').replace(/^\uFEFF/,'')));
        } catch (e) {
          if (!this.session.header) throw e;
          this.session.gap();
        }
      }
    }
    this.parts = [];
    this.skip = false;
    this.bytes = 0;
  }
}

async function tail(handle,end) {
  const n = Math.min(end,192);
  if (!n) return empty;
  const buf = Buffer.alloc(n);
  const {bytesRead} = await handle.read(buf,0,n,end-n);
  if (bytesRead!==n) throw new Error('truncated');
  return buf;
}

async function updateFile(entry, previous, detailed, metrics) {
  const {file,id,compressed} = entry;
  const handle = await open(file,'r');
  try {
    const stat = await handle.stat({bigint:true});
    const identity = [stat.dev,stat.ino,stat.birthtimeNs].join('-');
    const size = Number(stat.size);
    if (!stat.isFile() || !Number.isSafeInteger(size)) throw new Error('invalid-size');
    let state = previous;
    if (state?.file!==file || state.identity!==identity || (detailed && !state.session.detailed))
      state = null;
    if (state && size===state.size && stat.mtimeNs===state.mtimeNs) return state;
    if (state && (compressed || size<=state.size || !(await tail(handle,state.size)).equals(state.tail)))
      state = null;
    if (!state) {
      const session = new Session(id,detailed);
      state = {file,identity,size:0,session,lines:new Lines(session)};
      metrics.rebuilds++;
    }
    if (size > state.size) {
      const stream = handle.createReadStream({start:state.size,end:size-1,autoClose:false});
      const decoder = compressed ? createZstdDecompress() : stream;
      if (compressed) {
        stream.on('error',e=>decoder.destroy(e));
        stream.pipe(decoder);
      }
      try {
        for await (const chunk of decoder) state.lines.push(chunk);
        if (compressed) state.lines.finish();
      } finally {
        if (compressed) decoder.destroy();
      }
      metrics.bytes += size-state.size;
    }
    state.tail = compressed ? empty : await tail(handle,size);
    state.size = size;
    state.mtimeNs = stat.mtimeNs;
    return state;
  } finally {
    await handle.close();
  }
}

function discover(root) {
  const files = new Map();
  let incomplete = false;
  function visit(base, rank) {
    let items;
    try {items = readdirSync(base,{withFileTypes:true});}
    catch (e) {if (e.code!=='ENOENT') incomplete = true; return;}
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const file=join(base,item.name);
      if (item.isDirectory()) {visit(file,rank);continue;}
      if (!item.isFile()) continue;
      const m=/^rollout-.*-([0-9a-f-]{36})\.jsonl(\.zst)?$/i.exec(item.name);
      if (!m || !threadPattern.test(m[1])) continue;
      const id=m[1].toLowerCase(), compressed=!!m[2];
      const preference=rank+Number(compressed);
      if (!files.has(id) || files.get(id).preference>preference)
        files.set(id,{id,file,compressed,preference});
    }
  }
  visit(join(root,'sessions'),0);
  visit(join(root,'archived_sessions'),2);
  return {files,incomplete};
}

// Watchers only mark changes. The next visible-panel request drains the queue.
// The current file is always checked, all directories are reconciled periodically.
export class LogStore {
  constructor(root) {
    this.root=root;
    this.states=new Map();
    this.files=new Map();
    this.errors=new Map();
    this.watchers=new Map();
    this.changed=new Set();
    this.rescan=true;
    this.checked=0;
    this.queue=Promise.resolve();
    this.metrics={bytes:0,rebuilds:0,signals:0};
  }

  listen() {
    for (const dir of ['sessions','archived_sessions']) {
      if (this.watchers.has(dir)) continue;
      try {
        const w=watch(join(this.root,dir),{recursive:true,persistent:false},(event,name)=>{
          this.metrics.signals++;
          const fileId = name?.match(/-([a-f0-9-]{36})\.jsonl(?:\.zst)?$/i)?.[1]?.toLowerCase();
          if (event==='rename' || !fileId || !this.files.has(fileId)) this.rescan=true;
          else this.changed.add(fileId);
        });
        w.on('error',()=>{
          w.close();
          this.watchers.delete(dir);
          this.rescan=true;
        });
        this.watchers.set(dir,w);
      } catch { /* Missing directory or watcher unavailable. Periodic reconciliation still works. */ }
    }
    clearTimeout(this.idle);
    this.idle=setTimeout(()=>this.close(),90000);
    this.idle.unref();
  }

  close() {
    clearTimeout(this.idle);
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    this.rescan=true;
  }

  read(meta,options={}) {
    const {error,id}=threadFrom(meta);
    if (error) return Promise.resolve({error});
    const task=this.queue.then(()=>this.refresh(id,options));
    this.queue=task.catch(()=>{});
    return task;
  }

  async refresh(id,{force=false,end=0}={}) {
    this.listen();
    const scan=force || this.rescan || !this.files.has(id) || Date.now()-this.checked>=20000;
    const changed=this.changed;
    this.changed=new Set();
    if (scan) {
      this.rescan=false;
      const {files,incomplete}=discover(this.root);
      this.files=files;
      this.incomplete=incomplete;
      this.checked=Date.now();
      for (const map of [this.states,this.errors])
        for (const key of map.keys()) if (!files.has(key)) map.delete(key);
    }
    if (!this.files.has(id)) return {error:this.incomplete?'unreadable':'not-found'};
    const targets=scan ? new Set([id,...this.files.keys()]) : new Set([id,...changed]);
    // Limit file descriptors and decompression buffers on large collections.
    const iterator=targets.values();
    const worker=async()=>{
      for (const key of iterator) {
        const entry=this.files.get(key);
        if (!entry) continue;
        try {
          const value=await updateFile(entry,this.states.get(key),key===id,this.metrics);
          this.states.set(key,value);
          this.errors.delete(key);
        } catch (e) {
          this.states.delete(key);
          this.errors.set(key,e.message==='header-mismatch'?'mismatch':'unreadable');
          if (e.code==='ENOENT') this.rescan=true;
        }
      }
    };
    await Promise.all(Array.from({length:Math.min(targets.size,4)},worker));
    const session=this.states.get(id)?.session;
    if (!session?.header) return {error:this.errors.get(id) || 'pending'};
    const data=snapshot(session,Array.from(this.states.values(),s=>s.session),end);
    return {...data,limited:this.incomplete||this.errors.size>0,
      watching:this.watchers.has('sessions'), readAt:Date.now()};
  }
}
