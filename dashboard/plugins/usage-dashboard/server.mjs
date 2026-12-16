import {readFileSync} from 'node:fs';
import {join,resolve,basename} from 'node:path';
import {homedir} from 'node:os';
import {createInterface} from 'node:readline';
import {LogStore} from './logs.mjs';

// Installed stdio plugins sometimes have no CODEX_HOME environment variable.
const cache = resolve(import.meta.dirname,'../../..');
const home = process.env.CODEX_HOME ||
  (basename(cache)==='cache' && basename(resolve(cache,'..'))==='plugins'
    ? resolve(cache,'../..') : join(homedir(),'.codex'));
const {version}=JSON.parse(readFileSync(join(import.meta.dirname,'plugin.json'),'utf8'));
const uri='ui://usage-dashboard/panel-'+version+'.html';
const mimeType='text/html;profile=mcp-app';
const resource={uri,name:'额度消耗仪表盘',mimeType};
const annotations={readOnlyHint:true,destructiveHint:false,openWorldHint:false};
const activityYear={type:'integer',minimum:1,maximum:9999,description:'热力图显示年份，默认当年'};
const themeModes=['auto','light','dark'];
const tools=[
  {
    name:'open_usage_dashboard',title:'额度消耗仪表盘',
    description:'查看本地记录的额度快照及本会话的 Token 消耗。',
    inputSchema:{type:'object',properties:{},additionalProperties:false},annotations,
    _meta:{ui:{resourceUri:uri,visibility:['app']},'openai/ui':{entrypoints:[{type:'thread'}]}}
  },
  {
    name:'read_local_usage',title:'更新本地用量',
    description:'读取当前面板所属会话的新增用量。end 指定查看到第几轮，0 为最新。',
    inputSchema:{type:'object',properties:{
      force:{type:'boolean'},end:{type:'integer',minimum:0},year:activityYear
    },additionalProperties:false},annotations,
    _meta:{ui:{visibility:['app']}}
  },
  {
    name:'set_usage_start',title:'保存本机统计起点',
    description:'在本机保存当前账户的起始日期，空字符串表示全部历史。',
    inputSchema:{type:'object',properties:{start:{type:'string',maxLength:10},
      end:{type:'integer',minimum:0},year:activityYear},required:['start'],additionalProperties:false},
    annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false,idempotentHint:true},
    _meta:{ui:{visibility:['app']}}
  },
  {
    name:'set_dashboard_theme',title:'保存仪表盘主题',
    description:'设置本机仪表盘的外观，auto 跟随 Codex。',
    inputSchema:{type:'object',properties:{theme:{type:'string',enum:themeModes}},
      required:['theme'],additionalProperties:false},
    annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false,idempotentHint:true},
    _meta:{ui:{visibility:['app']}}
  }
];

export function panelHTML() {
  const load=file=>readFileSync(join(import.meta.dirname,file),'utf8');
  return load('panel.html').replace('/* STYLES */',()=>load('panel.css'))
    .replace('/* ACTIVITY */',()=>load('activity.js'))
    .replace('/* SCRIPT */',()=>load('panel.js'));
}

export function createService(root=home,options={}) {
  const store=new LogStore(root,options);
  async function route(method,p={}) {
    switch (method) {
      case 'initialize': return {
        protocolVersion:['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(p.protocolVersion)
          ? p.protocolVersion : '2025-11-25',
        serverInfo:{name:'usage-dashboard',version}, capabilities:{tools:{},resources:{}}
      };
      case 'ping': return {};
      case 'tools/list': return {tools};
      case 'resources/list': return {resources:[resource]};
      case 'resources/templates/list': return {resourceTemplates:[]};
      case 'resources/read':
        if(p.uri===uri) return {contents:[{uri,mimeType,text:panelHTML()}]};
        break;
      case 'tools/call': {
        if (!tools.some(t=>t.name===p.name)) break;
        const args=p.arguments??{};
        const isOpen=p.name===tools[0].name;
        const end=isOpen?0:args.end??0;
        if(!Number.isSafeInteger(end)||end<0)break;
        const year=isOpen?undefined:args.year;
        if(year!==undefined&&(!Number.isInteger(year)||year<1||year>9999))break;
        const saving=p.name==='set_usage_start';
        if (saving && typeof args.start!=='string') break;
        const appearance=p.name==='set_dashboard_theme';
        if(appearance&&!themeModes.includes(args.theme))break;
        const data=await store.read(p._meta,appearance?{theme:args.theme}:
          {force:isOpen||args.force===true,end,year,start:saving ? args.start : undefined});
        return {structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]};
      }
      default: throw Object.assign(new Error('Method not found'),{code:-32601});
    }
    throw Object.assign(new Error('Invalid parameters'),{code:-32602});
  }
  return {route,close:()=>store.close()};
}

if (import.meta.main) {
  const service=createService(home,{dataDir:process.env.PLUGIN_DATA});
  for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
    let req;
    try { req=JSON.parse(line); } catch {continue;}
    if(req?.id==null||!req.method)continue;
    const reply={jsonrpc:'2.0',id:req.id};
    try {reply.result=await service.route(req.method,req.params);}
    catch(e) {
      reply.error={code:[-32601,-32602].includes(e.code)?e.code:-32603,message:'Request unavailable'};
    }
    process.stdout.write(JSON.stringify(reply)+'\n');
  }
  service.close();
}
