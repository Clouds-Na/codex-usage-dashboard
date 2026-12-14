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
let from='2026-12-13';
const get=(end,date)=>{
  if(typeof date==='string')from=date;
  return {...snapshot(sample,[sample],end),watching:true,limited:false,readAt:Date.now(),
    history:{from,earliest:'2026-12-10',today:'2026-12-14',todayTotal:12756932,
      total:from==='2026-12-14'?12756932:from?35810943:127865302,zone:'Asia/Shanghai',sessions:24,persistent:true}};
};
const browser=await chromium.launch({channel:process.env.EDGE_CHANNEL||'msedge',headless:true});
const errors=[];
try {
  const page=await browser.newPage({viewport:{width:660,height:1020},reducedMotion:'reduce'});
  page.setDefaultTimeout(3500);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.url().startsWith('http'))errors.push(r.url())});
  await page.exposeFunction('fixture',get);
  await page.setContent('<body style="margin:0"><iframe style="width:100%;height:100vh;border:0;display:block"></iframe></body>');
  await page.evaluate(html=>{
    const child=document.querySelector('iframe');
    const send=payload=>child.contentWindow.postMessage({jsonrpc:'2.0',...payload},'*');
    window.calls=0;
    window.handle=send;
    window.addEventListener('message',async e=>{
      if(e.source!==child.contentWindow)return;
      const {id,method,params}=e.data;
      if(method==='ui/initialize')send({id,result:{hostContext:{theme:'light'}}});
      if(method==='ui/notifications/initialized')send({method:'ui/notifications/tool-result',params:{structuredContent:await window.fixture(0)}});
      if(method==='tools/call'){
        if(!['read_local_usage','set_usage_start'].includes(params.name))throw new Error(params.name);
        window.calls++;
        const data=await window.fixture(params.arguments.end,
          params.name==='set_usage_start'?params.arguments.start:null);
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
  assert.equal(await value('#period-total'),'35,810,943');
  await el('main').screenshot({path:join(dest,'仪表盘预览.png')});
  const selectDate=async date=>{
    await press('#period');
    if(date){await el('#start-date').fill(date);await press('#apply-date')}
    else await press('#all-dates');
    await el('#period-form').waitFor({state:'hidden'});
  };
  await selectDate('2026-12-14');
  assert.equal(await value('#period-total'),'12,756,932');
  assert.equal(await value('#total'),sum.toLocaleString('zh-CN'));
  await selectDate('');
  assert.equal(await value('#period-total'),'127,865,302');
  assert.equal(await value('#period-text'),'全部日期');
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
  await press('#period');
  for(const width of [300,360,380,425,530,540,640,800,1080]){
    await page.setViewportSize({width,height:815});
    // The summary's decorative pseudo-element is intentionally clipped. Check its actual content.
    const overflow=await el('body').evaluate(body=>[body,...body.querySelectorAll('.totals,.quota,.row,.metrics,.heading,.history-numbers>div,.period-inputs')]
      .filter(node=>node.scrollWidth-node.clientWidth>1).map(node=>[node.className,node.scrollWidth-node.clientWidth]));
    assert.deepEqual(overflow,[],width+'px content overflow: '+JSON.stringify(overflow));
  }
  await press('#details');await press('#help');await press('#period');
  await selectDate('2026-12-13');
  await page.evaluate(()=>window.anonymous=true);
  await press('#refresh');await el('#history-info').waitFor({state:'visible'});
  assert.equal(await el('#period').isVisible(),false);
  await page.evaluate(()=>window.anonymous=false);
  await press('#refresh');await el('#period').waitFor({state:'visible'});
  await page.setViewportSize({width:380,height:1050});
  await page.evaluate(()=>window.handle({method:'ui/notifications/host-context-changed',params:{theme:'dark'}}));
  assert.equal(await el('html').evaluate(e=>e.style.colorScheme),'dark');
  await el('main').screenshot({path:join(dest,'窄屏预览.png')});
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
  console.log('PASS: 9 widths, light/dark, quota switch, rounds, table, paging, conflict, expiration, auto-refresh, hide/resume, no external requests.');
} finally {
  await browser.close();
}
