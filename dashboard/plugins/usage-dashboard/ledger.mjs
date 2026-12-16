import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {isAbsolute,join} from 'node:path';
import {mkdirSync} from 'node:fs';
import {difference,keys} from './usage.mjs';

export function validStart(value,today) {
  if (value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) ||
      value < '0001-01-01' || value > today) return false;
  const at = Date.parse(value+'T00:00:00Z');
  return Number.isFinite(at) && new Date(at).toISOString().slice(0,10)===value;
}

// Durable facts (daily, progress) are independent of the rebuildable parser cache.
// Keys are full hashes. No raw chat, account or thread identifiers are persisted.
const schema=`
CREATE TABLE IF NOT EXISTS config(name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS daily(
  account TEXT, day TEXT, thread TEXT,
  total INTEGER NOT NULL, input INTEGER, cached INTEGER, output INTEGER, reasoning INTEGER,
  PRIMARY KEY(account,day,thread)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS progress(
  account TEXT, thread TEXT, epoch TEXT, high TEXT NOT NULL, uncertain INTEGER NOT NULL,
  PRIMARY KEY(account,thread,epoch)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS checkpoints(
  thread TEXT PRIMARY KEY, revision TEXT NOT NULL, identity TEXT NOT NULL,
  offset INTEGER NOT NULL, mtime TEXT NOT NULL, anchor TEXT NOT NULL, snapshot TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS readers(thread TEXT PRIMARY KEY, owner TEXT, expires INTEGER);
`;

export class Ledger {
  constructor(dataDir,zone=Intl.DateTimeFormat().resolvedOptions().timeZone) {
    if (dataDir) {
      if (!isAbsolute(dataDir)) throw new Error('data-directory');
      mkdirSync(dataDir,{recursive:true});
    }
    this.db=new DatabaseSync(dataDir ? join(dataDir,'usage.db') : ':memory:',{timeout:4000});
    this.persistent=Boolean(dataDir);
    this.statements=new Map();
    try {
      this.db.exec('PRAGMA busy_timeout=4000; PRAGMA synchronous=FULL;');
      if (dataDir) this.db.exec('PRAGMA journal_mode=WAL;');
      this.transaction(()=>{
        const version=this.db.prepare('PRAGMA user_version').get().user_version;
        if (version>1) throw new Error('newer-schema');
        if (!version) this.db.exec(schema+'PRAGMA user_version=1;');
        this.sql("INSERT OR IGNORE INTO config VALUES('zone',?)").run(zone);
      });
      // Keep the original calendar across restarts and time-zone changes.
      this.zone=this.sql("SELECT value FROM config WHERE name='zone'").get().value;
      this.format=new Intl.DateTimeFormat('sv-SE',{timeZone:this.zone,year:'numeric',month:'2-digit',day:'2-digit'});
    } catch(e) {
      this.close();
      throw e;
    }
  }

  sql(query) {
    if(!this.statements.has(query))this.statements.set(query,this.db.prepare(query));
    return this.statements.get(query);
  }

  close() {
    this.statements.clear();
    this.db.close();
  }

  theme() {
    const mode=this.sql("SELECT value FROM config WHERE name='theme'").get()?.value;
    return mode==='dark'||mode==='light'?mode:'auto';
  }

  setTheme(mode) {
    if(!['light','dark','auto'].includes(mode))return {error:'theme'};
    this.sql("INSERT OR REPLACE INTO config(name,value) VALUES('theme',?)").run(mode);
    return {theme:mode,persistent:this.persistent};
  }

  transaction(fn,{readOnly=false}={}) {
    this.db.exec(readOnly?'BEGIN':'BEGIN IMMEDIATE');
    try {
      const result=fn();
      this.db.exec('COMMIT');
      return result;
    } catch(e) {
      if(this.db.isTransaction)this.db.exec('ROLLBACK');
      throw e;
    }
  }

  checkpoint(key) {
    return this.sql('SELECT * FROM checkpoints WHERE thread=?').get(key);
  }

  // Claim only the file being parsed. Do not hold a write transaction over file I/O.
  // An expired claim can be recovered after a crash. A displaced owner cannot commit.
  claim(key,revision) {
    const owner=randomUUID(), now=Date.now();
    const result=this.sql(`INSERT INTO readers(thread,owner,expires)
      SELECT ?,?,? WHERE (SELECT revision FROM checkpoints WHERE thread=?) IS ?
      ON CONFLICT(thread) DO UPDATE SET owner=excluded.owner, expires=excluded.expires
      WHERE readers.expires<=? OR readers.expires>?`)
      .run(key,owner,now+15000,key,revision??null,now,now+30000);
    return result.changes ? owner : null;
  }

  release(key,owner) {
    return this.sql('DELETE FROM readers WHERE thread=? AND owner=?').run(key,owner).changes;
  }

  save(key,owner,state,offset,anchor) {
    const session=state.session;
    const snapshot=session.serialize();
    return this.transaction(()=>{
      if (!this.release(key,owner)) return false;
      if (session.account) this.credit(session.account,key,session.pending);
      this.sql('INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?,?,?,?)')
        .run(key,owner,state.identity,offset,String(state.mtimeNs),anchor,snapshot);
      return true;
    });
  }

  credit(account,key,events) {
    const segments=new Map(), days=new Map();
    for (const {epoch,at,latest,baseline} of events) {
      if (!segments.has(epoch)) {
        const prev=this.sql('SELECT high,uncertain FROM progress WHERE account=? AND thread=? AND epoch=?')
          .get(account,key,epoch);
        segments.set(epoch,{high:prev ? JSON.parse(prev.high) : null, uncertain:prev?.uncertain??0});
      }
      const segment=segments.get(epoch);
      if (segment.high && latest.total<=segment.high.total) continue;
      const delta=difference(latest,segment.high);
      segment.high=latest;
      if (baseline) {
        segment.uncertain=1;
        continue;
      }
      const day=this.format.format(at);
      if (!days.has(day)) days.set(day,keys.map(()=>0));
      const amounts=days.get(day);
      // Preserve unknown breakdowns as NULL instead of treating missing fields as zero.
      keys.forEach((k,i)=>amounts[i]=amounts[i]==null || delta[k]==null ? null : amounts[i]+delta[k]);
    }
    for (const [day,amounts] of days)
      this.sql(`INSERT INTO daily VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(account,day,thread) DO UPDATE SET
        total=total+excluded.total, input=input+excluded.input,
        cached=cached+excluded.cached, output=output+excluded.output,
        reasoning=reasoning+excluded.reasoning`).run(account,day,key,...amounts);
    for (const [epoch,seg] of segments)
      this.sql('INSERT OR REPLACE INTO progress VALUES(?,?,?,?,?)')
        .run(account,key,epoch,JSON.stringify(seg.high),seg.uncertain);
  }

  summary(account,start,now=Date.now(),year) {
    const today=this.format.format(now);
    if (!account) return {error:'account'};
    if (start!==undefined && !validStart(start,today)) return {error:'date'};
    if (start!==undefined && !this.persistent) return {error:'storage'};
    // The summary and calendar must see the same data even if another panel writes.
    return this.transaction(()=>this.readHistory(account,start,today,year),{readOnly:start===undefined});
  }

  readHistory(account,start,today,year) {
    const name='start:'+account;
    if (start!==undefined) {
      this.sql('INSERT OR REPLACE INTO config VALUES(?,?)').run(name,start);
    }
    const from=this.sql('SELECT value FROM config WHERE name=?').get(name)?.value??'';
    // SUM skips NULLs. A missing breakdown invalidates only the affected range's rate.
    const {todayMissing,periodMissing,...result}=this.sql(`SELECT
      COALESCE(SUM(total) FILTER(WHERE day=:today),0) AS todayTotal,
      SUM(input) FILTER(WHERE day=:today) AS todayInput,
      SUM(cached) FILTER(WHERE day=:today) AS todayCached,
      MAX(input IS NULL OR cached IS NULL) FILTER(WHERE day=:today) AS todayMissing,
      COALESCE(SUM(total) FILTER(WHERE day>=:fromDay),0) AS total,
      SUM(input) FILTER(WHERE day>=:fromDay) AS input,
      SUM(cached) FILTER(WHERE day>=:fromDay) AS cached,
      MAX(input IS NULL OR cached IS NULL) FILTER(WHERE day>=:fromDay) AS periodMissing,
      MIN(day) AS earliest, COUNT(DISTINCT thread) FILTER(WHERE day>=:fromDay) AS sessions,
      EXISTS(SELECT 1 FROM progress WHERE account=:account AND uncertain=1) AS uncertain
      FROM daily WHERE account=:account AND day<=:today`).get({today,fromDay:from,account});
    if (todayMissing) result.todayInput=result.todayCached=null;
    if (periodMissing) result.input=result.cached=null;
    const currentYear=Number(today.slice(0,4));
    const firstYear=Number((from||result.earliest||today).slice(0,4));
    const selected=Number.isInteger(year)?Math.max(firstYear,Math.min(year,currentYear)):currentYear;
    const prefix=String(selected).padStart(4,'0');
    const lower=from>prefix+'-01-01'?from:prefix+'-01-01';
    const upper=selected===currentYear?today:prefix+'-12-31';
    const rows=this.sql(`SELECT day,SUM(total) AS tokens FROM daily
      WHERE account=? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day`).all(account,lower,upper);
    const activity={year:selected,firstYear,days:Object.fromEntries(rows.map(r=>[r.day,r.tokens]))};
    return {...result,activity,from,today,zone:this.zone,persistent:this.persistent};
  }
}
