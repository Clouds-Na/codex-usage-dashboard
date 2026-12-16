import {createRequire} from 'node:module';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {panelHTML} from '../dashboard/plugins/usage-dashboard/server.mjs';
import {Session,snapshot} from '../dashboard/plugins/usage-dashboard/usage.mjs';
import {idA,meta,limit,round} from './fixtures.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const dest=join(import.meta.dirname,'..','docs');
mkdirSync(dest,{recursive:true});
const sample=new Session(idA,true);
const now=Date.now();
const totals=[65940,105720,47390,148150,42300,81920,115110,60050,95430,178500,115470,241720,184630,52360,115820,148760,97310,214340,153470];
let sum=0;
const limits={primary:limit(61,300,now+7777000),secondary:limit(27,10080,now+391500000)};
const source=meta(idA)+totals.map((n,i)=>round(sum+=n,n,now-(totals.length-1-i)*120000,limits)).join('');
for (const line of source.trim().split('\n')) sample.accept(JSON.parse(line));
// Deterministic demo dates only. The preview never opens a real account or database.
const historyDays={'2024-02-29':400000,'2025-02-28':13000000};
let seed=873;
const random=()=>((seed=seed*16807%2147483647)/2147483647);
for(let ms=Date.UTC(2026,0,1);ms<Date.UTC(2026,11,13);ms+=86400000){
  const date=new Date(ms);
  if(random()<(date.getUTCDay()%6===0 ? 0.62 : 0.22))continue;
  const busy=[2,6,9,10].includes(date.getUTCMonth());
  historyDays[date.toISOString().slice(0,10)]=Math.ceil(random()**2*(busy?42000000:8500000));
}
Object.assign(historyDays,{'2026-01-01':999999,'2026-01-02':1000000,'2026-01-03':5000000,
  '2026-01-04':10000000,'2026-01-05':30000000,'2026-12-13':23054011,'2026-12-14':12756932});
const sumSince=from=>Object.entries(historyDays).reduce((sum,[day,n])=>day>=from?sum+n:sum,0);
const initial='2026-01-01';
let from=initial;
const get=(end,date,requestedYear)=>{
  if(typeof date==='string')from=date;
  const today={total:12756932,input:12000000,cached:11443200};
  const firstYear=from?Number(from.slice(0,4)):2024;
  const year=Math.max(firstYear,Math.min(requestedYear??2026,2026));
  const days=Object.fromEntries(Object.entries(historyDays).filter(([day])=>day>=from&&day.startsWith(year+'-')));
  const total=sumSince(from),input=Math.floor(total*.97);
  const period=from==='2026-12-14'?today:{total,input,cached:Math.round(input*(from ? 0.9629 : 0.94))};
  return {...snapshot(sample,[sample],end),watching:true,limited:false,readAt:Date.now(),
    history:{from,earliest:'2024-02-29',activity:{year,firstYear,days},today:'2026-12-14',todayTotal:today.total,
      todayInput:today.input,todayCached:today.cached,...period,zone:'Asia/Shanghai',sessions:24,persistent:true}};
};
const browser=await chromium.launch({channel:process.env.EDGE_CHANNEL||'msedge',headless:true});
const errors=[];
try {
  const page=await browser.newPage({viewport:{width:660,height:1480},reducedMotion:'reduce'});
  page.setDefaultTimeout(3500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url().startsWith('http'))errors.push(r.url())});
  await page.exposeFunction('fixture',get);
  await page.setContent('<body style="margin:0"><iframe style="width:100%;height:100vh;border:0;display:block"></iframe></body>');
  await page.evaluate(html=>{
    const child=document.querySelector('iframe');
    const send=payload=>child.contentWindow.postMessage({jsonrpc:'2.0',...payload},'*');
    window.calls=0;
    window.savedTheme='auto';
    window.opens=0;
    window.handle=send;
    window.addEventListener('message',async e=>{
      if(e.source!==child.contentWindow)return;
      const {id,method,params}=e.data;
      if(method==='ui/initialize')send({id,result:{hostContext:{theme:'light'}}});
      if(method==='ui/notifications/initialized'){
        const data=await window.fixture(0);
        send({method:'ui/notifications/tool-result',params:{structuredContent:{...data,theme:window.savedTheme}}});
        window.opens++;
      }
      if(method==='tools/call'){
        if(params.name==='set_dashboard_theme'){
          if(window.failTheme)return send({id,error:{code:-32603,message:'unavailable'}});
          window.savedTheme=params.arguments.theme;
          return send({id,result:{structuredContent:{theme:window.savedTheme,persistent:true}}});
        }
        if(!['read_local_usage','set_usage_start'].includes(params.name))throw new Error(params.name);
        window.calls++;
        const data=await window.fixture(params.arguments.end,
          params.name==='set_usage_start'?params.arguments.start:null,params.arguments.year);
        data.theme=window.savedTheme;
        Object.assign(data.history,window.historyOverrides);
        if(window.anonymous)data.history={error:'account'};
        if(window.expire)data.limits={primary:{...data.limits.primary,resetsAt:100}};
        if(window.conflict)data.thread='different';
        send({id,result:{structuredContent:data}});
      }
    });
    child.srcdoc=html;
  },panelHTML());
  const view=page.frameLocator('iframe');
  const el=s=>view.locator(s);
  const press=s=>el(s).click();
  const value=s=>el(s).innerText();
  await el('#content').waitFor({state:'visible'});
  assert.equal(await value('#total'),sum.toLocaleString('zh-CN'));
  assert.equal(await el('#bars button').count(),16);
  assert.equal(await value('.quota:first-child b'),'61%');
  assert.equal(await value('#today-total'),'12,756,932');
  assert.equal(await value('#period-total'),sumSince(initial).toLocaleString('zh-CN'));
  assert.equal(await value('#today-rate'),'95.36%');
  assert.equal(await value('#period-rate'),'96.29%');
  await el('main').screenshot({path:join(dest,'仪表盘预览.png')});
  const scheme=()=>el('html').evaluate(e=>e.style.colorScheme);
  const hostTheme=async theme=>page.evaluate(theme=>window.handle({
    method:'ui/notifications/host-context-changed',params:{theme}}),theme);
  const saved=mode=>page.waitForFunction(mode=>window.savedTheme===mode,mode);
  const iconOpacity=id=>el(id).evaluate(e=>Number(getComputedStyle(e).opacity));
  const motion=async dark=>{
    const {duration,frames}=await el('html').evaluate(root=>{
      const doc=root.ownerDocument;
      const css=selector=>getComputedStyle(doc.querySelector(selector));
      const sample=()=>({
        x:doc.querySelector('.theme-thumb').getBoundingClientRect().x,
        sun:Number(css('#sun').opacity),moon:Number(css('#moon').opacity),
        bg:css('body').backgroundColor,card:css('.quota').backgroundColor,
        ring:css('.arc').stroke,heat:css('#heat-grid [data-level="3"]').backgroundColor,
        gradient:css('.history-card').backgroundImage
      });
      const frames=[sample()];
      doc.getElementById('theme-toggle').click();
      const animation=doc.getAnimations().find(a=>a.transitionProperty==='--night');
      const duration=animation.effect.getTiming().duration;
      animation.pause();
      for(const fraction of [.25,.4,.75]){
        animation.currentTime=duration*fraction;
        frames.push(sample());
      }
      animation.finish();
      frames.push(sample());
      return {duration,frames};
    });
    assert.ok(duration>=400&&duration<=600);
    const [first,,middle,,last]=frames;
    assert.equal(last.moon,Number(dark));
    assert.equal(last.sun,Number(!dark));
    assert.ok(middle.sun>0&&middle.moon>0);
    assert.ok(Math.abs(first.x-last.x)>18);
    for(let i=1;i<frames.length;i++)assert.ok(dark?frames[i].x>frames[i-1].x:frames[i].x<frames[i-1].x);
    for(const key of ['bg','card','ring','heat','gradient']){
      assert.equal(new Set(frames.map(f=>f[key])).size,5,key+' should change throughout the slide');
    }
    assert.equal(await el('#theme-toggle').getAttribute('aria-checked'),String(dark));
  };
  assert.equal(await scheme(),'light');
  assert.equal(await el('header select,header .theme-options').count(),0);
  assert.equal(await el('#theme-toggle + #refresh svg').count(),1);
  assert.match(await el('#theme-toggle').getAttribute('title'),/正在跟随 Codex/);
  assert.equal(await iconOpacity('#sun'),1);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await motion(true);
  await saved('dark');
  assert.equal(await scheme(),'dark');
  assert.equal(await iconOpacity('#moon'),1);
  await hostTheme('light');
  assert.equal(await scheme(),'dark');
  await page.evaluate(()=>{const frame=document.querySelector('iframe');frame.srcdoc=frame.srcdoc});
  await page.waitForFunction(()=>window.opens===2);
  await el('#content').waitFor({state:'visible'});
  assert.equal(await scheme(),'dark');
  assert.equal(await el('html').evaluate(e=>e.getAnimations().length),0,'restoring a preference should be immediate');
  await hostTheme('dark');
  await motion(false);
  await saved('light');
  assert.equal(await scheme(),'light');
  assert.equal(await iconOpacity('#sun'),1);
  const reversal=await el('html').evaluate(root=>{
    const doc=root.ownerDocument,button=doc.getElementById('theme-toggle');
    const thumb=doc.querySelector('.theme-thumb');
    const left=()=>thumb.getBoundingClientRect().x;
    const animation=()=>doc.getAnimations().find(a=>a.transitionProperty==='--night');
    const start=left();
    button.click();
    const forward=animation();
    forward.pause();
    forward.currentTime=forward.effect.getTiming().duration*.4;
    const before=left();
    button.click();
    const after=left();
    animation().finish();
    return {start,before,after,end:left()};
  });
  assert.ok(reversal.before>reversal.start+5);
  assert.ok(Math.abs(reversal.before-reversal.after)<1,'rapid reversal must not jump');
  assert.equal(reversal.end,reversal.start);
  await page.emulateMedia({reducedMotion:'reduce'});
  await el('#theme-toggle').click({modifiers:['Shift']});
  await saved('auto');
  assert.equal(await scheme(),'dark');
  assert.equal(await iconOpacity('#moon'),1);
  assert.equal(await el('html').evaluate(e=>e.getAnimations().length),0);
  await hostTheme('light');
  assert.equal(await scheme(),'light');
  const tipText=badge=>el(badge).evaluate(e=>getComputedStyle(e,'::after').content);
  await el('#today-rate').hover();
  assert.match(await tipText('#today-rate'),/今日缓存命中率 95\.36%.*11,443,200 Token.*12,000,000 Token/s);
  await page.mouse.move(1,1);
  assert.equal(await tipText('#today-rate'),'none');
  await el('#today-rate').focus();
  await page.keyboard.press('Tab');
  assert.match(await tipText('#period-rate'),/累计缓存命中率 96\.29%.*缓存命中 .* Token.*输入合计 .* Token/s);
  const selectDate=async date=>{
    await press('#period');
    if(date){await el('#start-date').fill(date);await press('#apply-date')}
    else await press('#all-dates');
    await el('#period-form').waitFor({state:'hidden'});
  };
  const day=date=>el('[data-day="'+date+'"]');
  const level=date=>day(date).getAttribute('data-level');
  const navigate=async (button,year)=>{
    await press('#year-'+button);
    await el('#activity-year').filter({hasText:year+' 年'}).waitFor();
  };
  assert.equal(await el('#heat-grid button').count(),365);
  assert.equal(await el('#year-prev').isDisabled(),true);
  assert.equal(await el('#year-next').isDisabled(),true);
  assert.equal(await day('2026-02-29').count(),0);
  for(let n=1;n<=5;n++)assert.equal(await level('2026-01-0'+n),String(n));
  assert.equal(await level('2026-12-15'),'future');
  assert.equal(await day('2026-12-14').getAttribute('aria-current'),'date');
  await day('2026-12-14').hover();
  assert.match(await value('#heat-tip'),/2026年12月14日.*12,756,932 Token/s);
  await page.mouse.move(1,1);
  await press('#activity-toggle');
  assert.equal(await el('#activity-card').isVisible(),false);
  await press('#activity-toggle');
  assert.equal(await el('#activity-card').isVisible(),true);
  await selectDate('2026-12-14');
  assert.equal(await level('2026-12-13'),'before');
  assert.equal(await value('#activity-count'),'活跃 1 天');
  assert.equal(await value('#period-total'),'12,756,932');
  assert.equal(await value('#period-rate'),'95.36%');
  assert.equal(await value('#today-rate'),'95.36%');
  assert.equal(await value('#total'),sum.toLocaleString('zh-CN'));
  await selectDate('');
  assert.equal(await value('#period-total'),sumSince('').toLocaleString('zh-CN'));
  assert.equal(await value('#period-text'),'全部日期');
  assert.equal(await value('#period-rate'),'94.00%');
  assert.equal(await value('#today-rate'),'95.36%');
  await navigate('prev',2025);
  assert.equal(await level('2025-02-27'),'0');
  await navigate('prev',2024);
  assert.equal(await el('#heat-grid button').count(),366);
  assert.equal(await level('2024-02-29'),'1');
  assert.equal(await day('2024-02-30').count(),0);
  assert.equal(await day('2024-04-31').count(),0);
  await day('2024-01-31').focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await el('#heat-grid :focus').getAttribute('data-day'),'2024-02-29');
  assert.match(await value('#heat-tip'),/400,000 Token/);
  await page.keyboard.press('ArrowRight');
  assert.equal(await el('#heat-grid :focus').getAttribute('data-day'),'2024-03-01');
  await page.keyboard.press('Escape');
  assert.equal(await el('#heat-tip').isVisible(),false);
  await press('#refresh');
  await el('#refresh.busy').waitFor({state:'hidden'});
  assert.equal(await value('#activity-year'),'2024 年');
  assert.equal(await value('#period-total'),sumSince('').toLocaleString('zh-CN'));
  await navigate('next',2025);
  await navigate('next',2026);
  await press('#mode [data-key=left]');
  assert.equal(await value('.quota:first-child b'),'39%');
  await press('#bars [data-turn="9"]');
  assert.equal(await value('#total'),totals[8].toLocaleString('zh-CN'));
  await press('#scope [data-key=last]');
  assert.equal(await value('#total'),totals.at(-1).toLocaleString('zh-CN'));
  await press('#auto');
  assert.equal(await value('#auto'),'已暂停');
  await press('#older');
  await el('#bars [data-turn="1"]').waitFor();
  assert.equal(await el('#bars button').count(),3);
  await press('#newer');
  await el('#bars [data-turn="19"]').waitFor();
  await press('#details');
  await press('#records [data-turn="16"]');
  assert.equal(await value('#total'),totals[15].toLocaleString('zh-CN'));
  await press('#help');
  const override=async values=>{
    await page.evaluate(v=>{window.historyOverrides=v},values);
    await press('#refresh');
    await el('#refresh.busy').waitFor({state:'hidden'});
  };
  const daily=get().history.activity;
  const newDays={...daily.days,'2026-12-14':30000001};
  await override({activity:{...daily,days:newDays},todayTotal:30000001});
  assert.equal(await level('2026-12-14'),'5');
  assert.match(await day('2026-12-14').getAttribute('aria-label'),/30,000,001 Token/);
  // Exercise a ten-digit total and the widest possible percentage at the breakpoint.
  await override({total:1023456789,input:1000000000,cached:1000000000});
  assert.equal(await level('2026-12-14'),'4');
  assert.equal(await value('#period-rate'),'100.00%');
  await press('#period');
  for(const width of [300,360,380,425,480,481,530,540,600,640,800,1080]){
    await page.setViewportSize({width,height:815});
    // The summary's decorative pseudo-element is intentionally clipped. Check its actual content.
    const overflow=await el('body').evaluate(body=>[body,...body.querySelectorAll('header,.controls,.brand,.totals,.quota,.row,.metrics,.heading,.history-numbers>div,.history-value,.period-inputs,#heat-grid,#activity-card')]
      .filter(node=>node.scrollWidth-node.clientWidth>1).map(node=>[node.id||node.className,node.scrollWidth-node.clientWidth]));
    assert.deepEqual(overflow,[],width+'px content overflow: '+JSON.stringify(overflow));
    assert.ok(await el('h1').evaluate(h=>h.offsetHeight<34),width+'px title wrap');
    assert.ok(await el('#auto').evaluate(b=>b.offsetHeight<30),width+'px status wrap');
    const positions=await el('.history-value').evaluateAll(rows=>rows.map(row=>{
      const [n,b]=Array.from(row.children,e=>e.getBoundingClientRect());
      return {beside:b.left>=n.right,below:b.top>=n.bottom};
    }));
    for(const p of positions)assert.ok(width>480?p.beside:p.below,width+'px badge placement');
    const positionsByDay=await el('#heat-grid button').evaluateAll(cells=>{
      const rects=cells.map(cell=>cell.getBoundingClientRect());
      return [new Set(rects.map(r=>r.x)).size,new Set(rects.map(r=>r.y)).size];
    });
    assert.deepEqual(positionsByDay,[31,12],width+'px month/day alignment');
    for(const date of ['2026-01-01','2026-12-31']){
      await day(date).hover();
      const tip=await el('#heat-tip').boundingBox();
      assert.ok(tip.x>=0 && tip.x+tip.width<=width,width+'px tooltip placement');
    }
    await page.mouse.move(1,1);
  }
  await press('#details');await press('#help');await press('#period');
  await override({});
  await selectDate(initial);
  await page.evaluate(()=>window.anonymous=true);
  await press('#refresh');await el('#history-info').waitFor({state:'visible'});
  assert.equal(await el('#period').isVisible(),false);
  assert.equal(await el('#activity').isVisible(),false);
  await page.evaluate(()=>window.anonymous=false);
  await press('#refresh');await el('#period').waitFor({state:'visible'});
  await page.setViewportSize({width:380,height:1450});
  await press('#theme-toggle');
  await saved('dark');
  assert.equal(await scheme(),'dark');
  assert.equal(await value('#auto'),'已暂停');
  assert.equal(await value('#total'),totals[15].toLocaleString('zh-CN'));
  await page.mouse.move(1,1);
  await el('main').screenshot({path:join(dest,'窄屏预览.png')});
  await page.evaluate(()=>window.failTheme=true);
  await press('#theme-toggle');
  await el('#theme-notice').waitFor({state:'visible'});
  assert.equal(await scheme(),'light');
  await page.evaluate(()=>window.failTheme=false);
  await el('#theme-toggle').click({modifiers:['Shift']});
  await el('#theme-notice').waitFor({state:'hidden'});
  await hostTheme('dark');
  assert.equal(await scheme(),'dark');
  await override({todayInput:0,todayCached:0,input:null,cached:null});
  assert.equal(await value('#today-rate'),'—');
  assert.equal(await value('#period-rate'),'—');
  assert.match(await el('#period-rate').getAttribute('aria-label'),/不完整/);
  await override({todayCached:0,input:34000000,cached:34000000});
  assert.equal(await value('#today-rate'),'0.00%');
  assert.equal(await value('#period-rate'),'100.00%');
  await override({});
  assert.equal(await value('#period-rate'),'96.29%');
  await page.evaluate(()=>window.expire=true);
  await press('#refresh');
  await el('.quota:first-child.unavailable').waitFor();
  assert.equal(await value('.quota:first-child b'),'—');
  assert.equal(await value('.quota:last-child b'),'—');
  await page.evaluate(()=>window.conflict=true);
  await press('#refresh');
  await el('#empty').waitFor();
  assert.equal(await value('#empty-title'),'会话标识不一致');
  await page.evaluate(()=>{window.conflict=false;window.expire=false;});
  await press('#auto');
  await el('#content').waitFor({state:'visible'});
  const before=await page.evaluate(()=>window.calls);
  // Simulate the visibility signals from the already verified desktop host.
  const visibility=hidden=>el('body').evaluate((body,hidden)=>{
    const doc=body.ownerDocument;
    Object.defineProperty(doc,'hidden',{configurable:true,value:hidden});
    doc.dispatchEvent(new Event('visibilitychange'));
  },hidden);
  await visibility(true);
  await page.waitForTimeout(5300);
  assert.equal(await page.evaluate(()=>window.calls),before);
  await visibility(false);
  await page.waitForFunction(n=>window.calls===n+1,before,{timeout:1500});
  await page.waitForFunction(n=>window.calls>n+1,before,{timeout:7000});
  assert.deepEqual(errors,[]);
  console.log('PASS: 12 widths, theme animation, reversal, reduced motion, calendar, leap years, cache rates, hover and keyboard, range changes, quota switch, rounds, table, paging, conflict, expiration, auto-refresh, hide/resume, no external requests.');
} finally {
  await browser.close();
}
