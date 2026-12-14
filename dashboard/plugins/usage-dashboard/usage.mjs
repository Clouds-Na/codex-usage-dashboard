import {createHash} from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
export const fingerprint = id => digest(id).slice(0,12);
export const threadPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function threadFrom(meta) {
  const id = meta?.threadId ?? meta?.thread_id;
  if (id == null) return {error:'missing'};
  if (typeof id !== 'string' || !threadPattern.test(id) ||
      (meta.thread_id != null && meta.thread_id !== id)) return {error:'conflict'};
  return {id:id.toLowerCase()};
}

function number(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const keys = ['total','input','cached','output','reasoning'];
function usage(value) {
  if (number(value?.total_tokens) == null) return null;
  const input = number(value.input_tokens);
  const cached = number(value.cached_input_tokens);
  return {
    total:value.total_tokens, input,
    cached: input != null && cached <= input ? cached : null,
    output:number(value.output_tokens), reasoning:number(value.reasoning_output_tokens)
  };
}

function difference(end, start) {
  const result = {};
  for (const key of keys) {
    const before = start ? start[key] : 0;
    result[key] = end[key] != null && before != null ? number(end[key]-before) : null;
  }
  if (result.input == null || result.cached > result.input) result.cached = null;
  return result;
}

function recordLimits(target, limits, at) {
  if (!at || !limits || (limits.limit_id && limits.limit_id !== 'codex')) return;
  for (const key of ['primary','secondary']) {
    const w = limits[key];
    if (!Number.isFinite(w?.used_percent) || w.used_percent < 0 || w.used_percent > 100 ||
        !(number(w.window_minutes) > 0) || at < (target[key]?.at ?? 0)) continue;
    target[key] = {at, used:w.used_percent, minutes:w.window_minutes,
      resetsAt:number(w.resets_at) > 0 ? w.resets_at*1000 : null};
  }
}

export class Session {
  constructor(id, detailed) {
    this.id = id;
    this.detailed = detailed;
    this.header = false;
    this.limits = {};
    this.account = null;
    this.total = null;
    this.last = null;
    this.lastAt = null;
    this.turns = [];
    this.calls = 0;
    this.partial = false;
    this.active = null;
    this.turnId = null;
    this.historyGap = false;
  }

  gap() {
    this.partial = true;
    if (this.active) this.active.partial = true;
    else this.historyGap = true;
  }

  start(payload, at, implicit=false) {
    if (this.active) {
      this.active.state = 'interrupted';
      this.gap();
    }
    this.turnId = payload.turn_id;
    this.active = {
      n:this.turns.length+1, at, calls:0, usage:null,
      state:implicit ? 'unassigned' : 'running', partial:implicit || this.historyGap
    };
    this.historyGap = false;
    this.turns.push(this.active);
  }

  accept(row) {
    const p = row?.payload;
    if (!this.header) {
      if (row?.type !== 'session_meta' || (p?.id ?? p?.session_id)?.toLowerCase() !== this.id)
        throw new Error('header-mismatch');
      this.header = true;
      // Never merge unattributed logs from different sessions.
      const account = p.creator_account_id, user = p.creator_user_id;
      if (typeof account === 'string' && account && typeof user === 'string' && user)
        this.account = digest(JSON.stringify([account,user]));
      return;
    }
    if (row?.type !== 'event_msg' || !p) return;
    const at = Date.parse(row.timestamp) || null;
    if (p.type === 'token_count') recordLimits(this.limits, p.rate_limits, at);
    if (!this.detailed) return;
    if (p.type === 'task_started' || p.type === 'turn_started') {
      if (this.active && p.turn_id && this.turnId === p.turn_id) return;
      this.start(p,at);
    } else if (['task_complete','turn_complete','turn_aborted','task_aborted'].includes(p.type)) {
      if (!this.active) return;
      if (this.turnId && p.turn_id && this.turnId !== p.turn_id) return this.gap();
      this.active.state = p.type.endsWith('aborted') ? 'interrupted' : 'done';
      if (!this.active.usage || this.active.state === 'interrupted') this.gap();
      this.active = null;
      this.turnId = null;
    } else if (p.type === 'token_count') {
      const latest = usage(p.info?.total_token_usage);
      if (!latest) {
        // A quota-only notification is allowed to have no usage info.
        if (p.info) this.gap();
        return;
      }
      const prior = this.total;
      const delta = difference(latest,prior);
      this.total = latest;
      if (delta.total === 0) return;
      this.lastAt = at;
      if (!this.active) this.start({},at,true);
      const turn = this.active;
      if (delta.total == null) {
        // A reset breaks continuity. Never attribute the new baseline to a turn.
        this.last = null;
        turn.usage = null;
        this.gap();
        return;
      }
      const last = usage(p.info.last_token_usage);
      this.last = last;
      if (!last || last.total !== delta.total || !at || turn.state === 'unassigned') this.gap();
      if (turn.usage) {
        for (const key of keys) {
          turn.usage[key] = turn.usage[key] == null || delta[key] == null
            ? null : turn.usage[key]+delta[key];
        }
      } else turn.usage = delta;
      turn.calls++;
      this.calls++;
    }
  }
}

export const PAGE_SIZE=16;
export function snapshot(current, others, end=0) {
  const limits = {...current.limits};
  if (current.account) {
    for (const other of others) {
      if (other.account !== current.account) continue;
      for (const key of ['primary','secondary']) {
        if (other.limits[key]?.at > (limits[key]?.at ?? 0)) limits[key] = other.limits[key];
      }
    }
  }
  const stop = end>0 ? Math.min(current.turns.length,end) : current.turns.length;
  return {
    thread:fingerprint(current.id), total:current.total, last:current.last, lastAt:current.lastAt,
    limits, scope:current.account ? 'account' : 'thread',
    calls:current.calls, turnCount:current.turns.length, latest:current.turns.at(-1) ?? null,
    turns:current.turns.slice(Math.max(0,stop-PAGE_SIZE),stop), pageSize:PAGE_SIZE,
    partial:current.partial
  };
}
