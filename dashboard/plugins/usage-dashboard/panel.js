'use strict';
const $=id=>document.getElementById(id);
const fmt=new Intl.NumberFormat('zh-CN');
const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1});
const val=n=>n==null?'—':fmt.format(n);
const rate=u=>u?.input>0 && u.cached!=null && u.cached<=u.input ? 100*u.cached/u.input : null;
const pct=u=>rate(u)==null?'—':rate(u).toFixed(2)+'%';
const pad=n=>String(n).padStart(2,'0');
function stamp(ms,seconds=false) {
  if(!ms)return '—';
  const d=new Date(ms);
  const same=d.toDateString()===new Date().toDateString();
  return (same?'':(d.getMonth()+1)+'/'+d.getDate()+' ')+pad(d.getHours())+':'+pad(d.getMinutes())+(seconds?':'+pad(d.getSeconds()):'');
}
function countdown(ms){
  const s=Math.max(0,Math.ceil(ms/1000));
  if(s>=86400) return Math.floor(s/86400)+' 天 '+Math.floor(s%86400/3600)+' 小时';
  return pad(Math.floor(s/3600))+':'+pad(Math.floor(s%3600/60))+':'+pad(s%60);
}
function text(tag,value) {
  const node=document.createElement(tag);
  node.textContent=value;
  return node;
}
function metricLabel(turn){
  if(turn.state==='interrupted')return '已中断';
  if(turn.state==='unassigned')return '轮次不明';
  if(turn.partial)return '记录不全';
  return turn.state==='running'?'进行中':'';
}
const quotaKeys=['primary','secondary'];
const cards=quotaKeys.map(()=>{
  const card=$('window-card').content.firstElementChild.cloneNode(true);
  $('windows').append(card);
  return card;
});
let data=null, mode='used',scope='all',selected=null,end=0,auto=true;
let lastRender='',activeThread=null,offline=false;
function renderLimits(){
  if(!data)return;
  const now=Date.now();
  cards.forEach((card,i)=>{
    const w=data.limits[quotaKeys[i]];
    const expired=w?.resetsAt!=null && w.resetsAt<=now;
    const amount=(!w||expired)?null:mode==='used'?w.used:100-w.used;
    const minutes=w?.minutes;
    const title=!w?(i?'次级额度':'主要额度'):minutes===10080?'每周额度':
      minutes%1440===0?minutes/1440+' 天额度':minutes%60===0?minutes/60+' 小时额度':minutes+' 分钟额度';
    card.querySelector('h3').textContent=title;
    card.classList.toggle('unavailable',amount==null);
    card.classList.toggle('high',amount!=null && w.used>=90);
    const label=amount==null?'—':Number(amount.toFixed(1))+'%';
    const value=card.querySelector('b');
    value.textContent=label;
    value.classList.toggle('long',label.length>4);
    const arc=card.querySelector('.arc');
    arc.style.strokeDasharray=(amount||0)+' 100';
    arc.style.visibility=amount>0?'visible':'hidden';
    const time=card.querySelector('.countdown');
    time.textContent=!w?'暂无有效记录':expired?'已过期，待更新':!w.resetsAt?'重置时间未知':countdown(w.resetsAt-now)+' 后重置';
    card.querySelector('.stamp').textContent=w?stamp(w.at,true)+' 记录':'等待额度快照';
    card.title=w?'快照时间 '+new Date(w.at).toLocaleString('zh-CN')+
      (w.resetsAt?'\n重置时间 '+new Date(w.resetsAt).toLocaleString('zh-CN'):''):'';
    card.setAttribute('aria-label',title+' '+(mode==='used'?'已用':'剩余')+' '+label+' '+time.textContent);
  });
}
function group(id,key){
  for(const b of $(id).children)b.setAttribute('aria-pressed',String(b.dataset.key===key));
}
function focusedTurn(){
  return data.turns.find(t=>t.n===selected) || (scope==='turn'?data.latest:data.turns.at(-1));
}
function renderSummary(){
  const t=focusedTurn();
  const u=scope==='all'?data.total:scope==='last'?data.last:t?.usage;
  const name=scope==='turn' && selected?'第 '+t.n+' 轮':'最新一轮';
  $('scope').children[1].textContent=name;
  group('scope',scope);
  $('totals-label').textContent=(scope==='all'?'累计':scope==='last'?'最近调用':name)+' Token';
  for(const k of ['total','input','cached','output','reasoning']) $(k).textContent=val(u?.[k]);
  $('rate').textContent=pct(u);
  $('meter').firstElementChild.style.width=(rate(u)??0)+'%';
  $('meter').setAttribute('aria-label','缓存命中率 '+pct(u));
  let note='';
  if(!u)note=scope==='turn'&&t?.state==='running'?'本轮还没有用量记录。':'当前范围暂无有效用量记录。';
  else if(scope==='turn' && t.partial)note='本轮记录不完整，仅显示可核对的部分。';
  else if(scope==='all' && data.partial)note='部分轮次记录不完整。累计值取自最近一条有效记录。';
  $('summary-note').hidden=!note;
  $('summary-note').textContent=note;
}
function tooltip(t){
  const tip=$('tooltip');
  if(!t){tip.textContent='等待首轮记录';return;}
  tip.replaceChildren(text('span','第 '+t.n+' 轮'),text('b',val(t.usage?.total)+' Token'),text('span','· '+stamp(t.at)));
  if(metricLabel(t))tip.append(text('em',metricLabel(t)));
}
function choose(n) {
  if(selected===n){scope='all';selected=null;}
  else {scope='turn';selected=n;}
  renderSummary();
  highlight();
}
function highlight(){
  const current=focusedTurn();
  for(const b of document.querySelectorAll('[data-turn]')){
    b.setAttribute('aria-pressed',String(Number(b.dataset.turn)===current?.n));
  }
  tooltip(current);
}
function renderTurns(){
  const turns=data.turns, first=turns[0], last=turns.at(-1);
  $('rounds').textContent=data.turnCount+' 轮 · '+data.calls+' 条用量记录';
  $('range').textContent=first?'第 '+first.n+(first.n===last.n?'':' – '+last.n)+' 轮':'暂无轮次';
  $('older').disabled=!first||first.n<=1;
  $('newer').disabled=!last||last.n>=data.turnCount;
  $('details').disabled=!first;
  const max=Math.max(1,...turns.map(t=>t.usage?.total??0));
  $('max').textContent=max===1?'':compact.format(max);
  $('mid').textContent=max<2?'':compact.format(max/2);
  const bars=$('bars'),records=$('records');
  const focused=document.activeElement;
  const previous=focused?.dataset.turn, parent=focused?.parentElement;
  bars.replaceChildren();records.replaceChildren();
  for(const t of turns){
    const b=document.createElement('button');
    const value=t.usage?.total;
    const bar=document.createElement('i');
    bar.style.height=(value==null?0:100*value/max)+'%';
    b.className=value==null?'unknown':t.partial?'incomplete':'';
    b.append(bar);
    b.setAttribute('aria-label','第 '+t.n+' 轮 '+val(value)+' Token '+metricLabel(t));
    const row=document.createElement('button');
    row.className='row';
    const title=text('span','第 '+t.n+' 轮');
    title.append(text('small',stamp(t.at)+' '+metricLabel(t)));
    row.append(title,text('span',val(t.calls)),text('span',pct(t.usage)),text('b',val(value)));
    for(const node of [b,row]) {
      node.dataset.turn=t.n;
      node.onclick=()=>choose(t.n);
      node.onmouseenter=node.onfocus=()=>tooltip(t);
      node.onmouseleave=node.onblur=()=>tooltip(focusedTurn());
    }
    bars.append(b); records.prepend(row);
  }
  highlight();
  if(previous && (parent===bars||parent===records))
    Array.from(parent.children).find(b=>b.dataset.turn===previous)?.focus({preventScroll:true});
}

const activity=createActivity({$,text,pad,val,onYear:year=>refresh(false,undefined,year)});
function dateHint(message,invalid=false) {
  $('date-hint').textContent=message;
  $('date-hint').classList.toggle('invalid',invalid);
}
function renderCacheRate(id,label,usage,total) {
  const badge=$(id);
  const value=pct(usage);
  const available=rate(usage)!=null;
  const detail=available
    ? '缓存命中 '+val(usage.cached)+' Token\n输入合计 '+val(usage.input)+' Token'
    : total===0||usage.input===0?'暂无输入 Token':'输入或缓存命中记录不完整';
  badge.textContent=value;
  badge.classList.toggle('unavailable',!available);
  badge.setAttribute('aria-label',label+'缓存命中率 '+value+'\n'+detail);
}
function renderHistory(h) {
  const available=h && !h.error;
  activity.render(available?h:null);
  $('period').hidden=!available || !h.persistent;
  $('history-numbers').hidden=!available;
  const hint=!available?'这份日志缺少账户信息，无法安全合并其他会话。':
    !h.persistent?'未取得插件数据目录。当前为临时统计，退出后不保留。':
    !h.earliest?'尚未找到可统计的用量。':'';
  $('history-info').hidden=!hint;
  $('history-info').textContent=hint;
  if ($('period').hidden) showEditor(false);
  $('history-detail').textContent='';
  if(!available)return;
  $('period-text').textContent=h.from?'自 '+h.from.replaceAll('-','/')+' 起':'全部日期';
  $('period').setAttribute('aria-label','累计起点 · '+$('period-text').textContent);
  $('today-total').textContent=val(h.todayTotal);
  $('period-total').textContent=val(h.total);
  renderCacheRate('today-rate','今日',{input:h.todayInput,cached:h.todayCached},h.todayTotal);
  renderCacheRate('period-rate','累计',h,h.total);
  $('history-numbers').classList.toggle('long',Math.max(h.todayTotal,h.total)>=100000000);
  $('history-detail').textContent='今日按 '+h.zone+' 的零点划分。累计范围内有 '+h.sessions+
    ' 个会话。'+(h.earliest?'最早记录于 '+h.earliest+'。':'')+
    (h.uncertain?'部分日志有继承用量、计数重置或时间缺失，无法核实的起始量未计入。':'');
  $('start-date').max=h.today;
}
function showEditor(open) {
  $('period-form').hidden=!open;
  $('period').setAttribute('aria-expanded',String(open));
  if(open) {
    const h=data.history;
    $('start-date').value=h.from||h.earliest||h.today;
    dateHint('按 '+h.zone+' 统计，起点适用于累计用量、累计缓存命中率和活动热力图。');
    $('start-date').focus();
  }
}
function dateBusy(busy) {
  for (const id of ['start-date','apply-date','all-dates','period','refresh'])
    $(id).disabled=busy;
}
const issues={
  storage:['未能打开统计数据库','请检查 Codex 的插件数据目录权限或稍后重试。原始日志未改动。'],
  missing:['没有收到会话标识','请在已存在的本地对话中打开此面板。'],
  conflict:['会话标识不一致','已停止显示旧数据，请在当前对话中重新打开面板。'],
  mismatch:['日志与当前会话不匹配','请确认本地记录完整后重试。'],
  'not-found':['尚未找到会话记录','新对话有日志后会自动更新。仅支持本机保存的会话。'],
  unreadable:['暂时无法读取日志','请检查本地记录是否可用，然后刷新。'],
  pending:['等待写入会话记录','读取到完整记录后将自动显示。'],
  service:['暂时无法连接插件','请刷新重试。首次安装后，旧会话可能需要重启 Codex。']
};
function error(code) {
  offline=true;
  if(code==='service'&&data) {
    $('notice').hidden=false;
    $('notice').textContent='更新失败，正在显示上次读取的数据。请点击刷新重试。';
    return;
  }
  data=null;lastRender='';selected=null;end=0;scope='all';
  $('empty').hidden=false;
  $('content').hidden=true;
  $('notice').hidden=true;
  document.querySelector('.loading').hidden=true;
  const [title,hint]=issues[code]??issues.service;
  $('empty-title').textContent=title;
  $('empty-hint').textContent=hint;
}
function toolData(result){
  if(result?.structuredContent)return result.structuredContent;
  try{return JSON.parse(result.content[0].text)}catch{return null}
}
function receive(result,requestId=0){
  const d=toolData(result);
  if(!d)return error('service');
  if(d?.error)return error(d.error);
  if(!d?.thread||!Array.isArray(d.turns)||!d.limits)return error('service');
  if(activeThread && activeThread!==d.thread)return error('conflict');
  activeThread=d.thread;offline=false;
  // A refresh started before a theme change may still contain the old preference.
  if(!themeWrite&&!localTheme&&requestId>=lastThemeChange&&d.theme)applyTheme(d.theme);
  const {readAt,...stable}=d;
  const revision=JSON.stringify(stable);
  data=d;
  $('empty').hidden=true;$('content').hidden=false;
  const notices=[];
  if(d.limited)notices.push('部分本地日志读取失败，跨会话统计或额度快照可能滞后。');
  if(!d.watching)notices.push('文件监听暂不可用，已改用定时检查。');
  $('notice').hidden=notices.length===0;
  $('notice').textContent=notices.join(' ');
  $('updated').textContent='本地读取 · '+stamp(readAt,true);
  if(lastRender===revision)return;
  lastRender=revision;
  if(selected && !d.turns.some(t=>t.n===selected)){selected=null;scope='all'}
  $('quota-title').textContent=d.scope==='account'?'账户额度':'本会话额度快照';
  $('local-detail').textContent='会话指纹 '+d.thread+' · 最近用量 '+stamp(d.lastAt,true)+
    (d.scope==='thread'?'。缺少可核对的账户信息，仅使用本会话快照。':'。');
  renderHistory(d.history);renderLimits();renderSummary();renderTurns();
}

// Only the parent MCP host may provide results. No session identifier is accepted from the page.
let seq=0, ready=false, closed=false, inflight=null, timer=0, initId=0;
function send(payload){parent.postMessage({jsonrpc:'2.0',...payload},'*')}
function schedule(delay=5000){
  clearTimeout(timer);
  if(auto&&!closed&&!document.hidden&&ready)timer=setTimeout(()=>refresh(false),delay);
}
function finish(){
  if(inflight?.saving)dateBusy(false);
  if(inflight?.changingYear||inflight?.saving)activity.busy(false);
  clearTimeout(inflight?.timeout);
  inflight=null;
  $('refresh').classList.remove('busy');
}
function refresh(force=true,start,year) {
  if(closed||document.hidden)return;
  if(!ready){init();return}
  const saving=start!==undefined,changingYear=year!==undefined;
  if(inflight&&((!force&&!changingYear)||inflight.saving))return;
  clearTimeout(timer);finish();
  const id=++seq;
  if(saving||changingYear)activity.busy(true);
  if(saving){dateBusy(true);dateHint('正在保存…')}
  if(force)$('refresh').classList.add('busy');
  const timeout=setTimeout(()=>{
    if(inflight?.id!==id)return;
    finish();
    if(saving)dateHint('未收到保存结果，请刷新后确认。',true);
    else error('service');
    schedule(10000);
  },20000);
  inflight={id,timeout,saving,changingYear};
  const params=saving?{name:'set_usage_start',arguments:{start,end}}:
    {name:'read_local_usage',arguments:{force,end}};
  const h=data?.history;
  // Leave the current year implicit so the calendar follows a New Year's rollover.
  if(!changingYear&&h?.activity&&h.activity.year<Number(h.today.slice(0,4)))year=h.activity.year;
  if(year!==undefined)params.arguments.year=year;
  send({id,method:'tools/call',params});
}
const systemDark=matchMedia('(prefers-color-scheme: dark)');
const themeButton=$('theme-toggle');
let themeMode='auto',hostTheme,themeWrite=null,lastThemeChange=0,localTheme=false;
function applyTheme(mode=themeMode,animate=!!data){
  themeMode=mode==='dark'||mode==='light'?mode:'auto';
  const system=systemDark.matches?'dark':'light';
  const scheme=themeMode==='auto'?(hostTheme||system):themeMode;
  const dark=scheme==='dark';
  const root=document.documentElement;
  // Restore the initial preference without playing a transition on every panel open.
  if(animate)root.classList.add('theme-ready');
  root.style.colorScheme=scheme;
  root.style.setProperty('--night',dark?'1':'0');
  themeButton.setAttribute('aria-checked',String(dark));
  const label=dark?'切换为浅色':'切换为深色';
  themeButton.title=label+(themeMode==='auto'?' · 正在跟随 Codex':' · Shift + 点击恢复跟随 Codex');
}
function theme(ctx){
  if(ctx?.theme==='light'||ctx?.theme==='dark')hostTheme=ctx.theme;
  applyTheme();
}
systemDark.addEventListener('change',()=>applyTheme());
function finishTheme(saved){
  clearTimeout(themeWrite.timeout);
  themeWrite=null;
  localTheme=!saved;
  $('theme-notice').hidden=saved;
  $('theme-notice').textContent=saved?'':'主题已切换，未能保存到本机。仅本次面板生效。';
}
function chooseTheme(mode){
  applyTheme(mode,true);
  const id=++seq;
  lastThemeChange=id;
  clearTimeout(themeWrite?.timeout);
  themeWrite={id,timeout:setTimeout(()=>finishTheme(false),8000)};
  send({id,method:'tools/call',params:{name:'set_dashboard_theme',arguments:{theme:mode}}});
}
themeButton.onclick=event=>{
  const next=themeButton.getAttribute('aria-checked')==='true'?'light':'dark';
  chooseTheme(event.shiftKey?'auto':next);
};
function init(){
  initId=++seq;
  send({id:initId,method:'ui/initialize',params:{protocolVersion:'2026-01-26',
    appInfo:{name:'usage-dashboard',version:'2.1.0'},appCapabilities:{}}});
  clearTimeout(timer);
  timer=setTimeout(()=>{if(!ready)error('service')},12000);
}
window.addEventListener('message',event=>{
  if(event.source!==parent || event.data?.jsonrpc!=='2.0' || closed)return;
  const msg=event.data;
  if(msg.method==='ui/resource-teardown'){
    closed=true;finish();clearTimeout(timer);clearInterval(tick);
    clearTimeout(themeWrite?.timeout);
    send({id:msg.id,result:{}});return;
  }
  if(themeWrite&&msg.id===themeWrite.id){
    const saved=toolData(msg.result);
    finishTheme(!msg.error&&!msg.result?.isError&&saved?.theme===themeMode&&saved.persistent===true);
    return;
  }
  if(msg.method==='ui/notifications/host-context-changed'){theme(msg.params);return}
  if(msg.method==='ui/notifications/tool-result'){
    if(!data&&!inflight)receive(msg.params);
    if(ready&&!inflight)schedule();
    return;
  }
  if(msg.id===initId&&!ready){
    clearTimeout(timer);
    if(msg.error)return error('service');
    ready=true;theme(msg.result?.hostContext);
    themeButton.disabled=false;
    send({method:'ui/notifications/initialized',params:{}});
    schedule(data?5000:1000);return;
  }
  if(!inflight||msg.id!==inflight.id)return;
  const saving=inflight.saving;
  finish();
  if(saving && (msg.error || msg.result?.isError || msg.result?.structuredContent?.error==='date'))
    dateHint('未能保存，请检查日期后重试。',true);
  else if(msg.error||msg.result?.isError)error('service');
  else {
    if(saving)showEditor(false);
    receive(msg.result,msg.id);
  }
  schedule(offline?10000:5000);
});
$('refresh').onclick=()=>refresh(true);
$('period').onclick=()=>showEditor($('period-form').hidden);
$('period-form').onsubmit=e=>{
  e.preventDefault();
  if($('start-date').value)refresh(true,$('start-date').value);
};
$('all-dates').onclick=()=>refresh(true,'');
$('period-form').onkeydown=e=>{
  if(e.key==='Escape'&&!inflight?.saving){showEditor(false);$('period').focus()}
};
$('auto').onclick=()=>{
  auto=!auto; $('auto').setAttribute('aria-pressed',String(auto));
  $('auto').title=auto?'暂停自动刷新':'恢复自动刷新';
  $('auto').querySelector('span').textContent=auto?'自动更新':'已暂停';
  if(auto)refresh(true);else clearTimeout(timer);
};
$('mode').onclick=e=>{
  if(!e.target.dataset.key)return;
  mode=e.target.dataset.key;group('mode',mode);renderLimits();
};
$('scope').onclick=e=>{
  if(!e.target.dataset.key)return;
  scope=e.target.dataset.key;selected=null;
  if(scope==='turn'&&end){end=0;refresh(true)}
  renderSummary();highlight();
};
function page(to) {
  selected=null;scope='all';end=to;refresh(true);
}
$('older').onclick=()=>page(data.turns[0].n-1);
$('newer').onclick=()=>{
  const to=data.turns.at(-1).n+data.pageSize;
  page(to>=data.turnCount?0:to);
};
function toggle(button,box){
  $(box).hidden=!$(box).hidden;
  $(button).setAttribute('aria-expanded',String(!$(box).hidden));
}
$('details').onclick=()=>{
  toggle('details','table');
  $('details').firstElementChild.textContent=$('table').hidden?'展开明细':'收起明细';
};
$('help').onclick=()=>toggle('help','explain');
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){clearTimeout(timer);finish();}
  else {renderLimits();if(auto||!ready)refresh(true)}
});
window.addEventListener('pageshow',e=>{if(e.persisted&&auto)refresh(true)});
const tick=setInterval(()=>{if(!document.hidden)renderLimits()},1000);
init();
