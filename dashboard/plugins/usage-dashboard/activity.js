'use strict';

function createActivity({$,text,pad,val,onYear}) {
  const grid=$('heat-grid'), tip=$('heat-tip'), card=$('activity-card');
  const prev=$('year-prev'), next=$('year-next');
  const levels=[1,1_000_000,5_000_000,10_000_000,30_000_000];
  let cells=[], year, first, last, current, hovered, focused, previous;

  function build(selected) {
    year=selected;
    cells=[];
    hovered=focused=current=null;
    tip.hidden=true;
    const fragment=document.createDocumentFragment();
    function axis(label,cls) {
      const node=text('span',label);
      node.className=cls;
      node.setAttribute('aria-hidden','true');
      fragment.append(node);
    }
    axis('','month');
    for(let d=1;d<=31;d++)axis([1,5,10,15,20,25,31].includes(d)?d:'','day-label');
    const leap=year%4===0&&(year%100!==0||year%400===0);
    const lengths=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
    lengths.forEach((length,m)=>{
      axis((m+1)+'月','month');
      for(let d=1;d<=length;d++){
        const cell=document.createElement('button');
        cell.type='button';
        cell.tabIndex=-1;
        cell.dataset.day=String(year).padStart(4,'0')+'-'+pad(m+1)+'-'+pad(d);
        fragment.append(cell);
        cells.push(cell);
      }
    });
    grid.replaceChildren(fragment);
    previous=null;
    $('activity-year').textContent=year+' 年';
  }

  function describe(cell) {
    const [y,m,d]=cell.dataset.day.split('-');
    return y+'年'+Number(m)+'月'+Number(d)+'日'+(cell.hasAttribute('aria-current')?' · 今天':'');
  }

  function showTip() {
    const cell=hovered||focused;
    tip.hidden=!cell||card.hidden;
    if(tip.hidden)return;
    tip.firstElementChild.textContent=describe(cell);
    tip.lastElementChild.textContent=cell.dataset.value;
    const x=cell.offsetLeft+(cell.offsetWidth-tip.offsetWidth)/2;
    tip.style.left=Math.max(5,Math.min(x,card.clientWidth-tip.offsetWidth-5))+'px';
    const above=cell.getBoundingClientRect().top>tip.offsetHeight+8;
    tip.style.top=(above?cell.offsetTop-tip.offsetHeight-6:cell.offsetTop+cell.offsetHeight+6)+'px';
  }

  function tabStop(cell) {
    if(current)current.tabIndex=-1;
    current=cell;
    cell.tabIndex=0;
  }

  grid.onpointerover=e=>{
    if(e.target.dataset.day){hovered=e.target;showTip()}
  };
  grid.onpointerout=e=>{
    if(e.target===hovered){hovered=null;showTip()}
  };
  grid.addEventListener('focusin',e=>{
    focused=e.target;
    tabStop(focused);
    showTip();
  });
  grid.addEventListener('focusout',()=>{focused=null;showTip()});
  grid.onclick=e=>{
    if(e.target.dataset.day){e.target.focus();focused=e.target;showTip()}
  };
  grid.onkeydown=e=>{
    if(e.key==='Escape'){hovered=focused=null;showTip();return}
    const cell=e.target;
    const index=cells.indexOf(cell);
    const month=cell.dataset.day.slice(0,7);
    const day=Number(cell.dataset.day.slice(-2));
    let target;
    switch(e.key) {
      case 'ArrowLeft': target=cells[index-1];break;
      case 'ArrowRight': target=cells[index+1];break;
      case 'ArrowUp':
      case 'ArrowDown': {
        const m=Number(month.slice(-2))+(e.key==='ArrowUp'?-1:1);
        const row=cells.filter(b=>Number(b.dataset.day.slice(5,7))===m);
        target=row[Math.min(day,row.length)-1];
        break;
      }
      case 'Home': target=cells[index-day+1];break;
      case 'End': target=cells.findLast(b=>b.dataset.day.startsWith(month));break;
      default:return;
    }
    e.preventDefault();
    hovered=null;
    target?.focus();
  };
  window.addEventListener('resize',showTip);
  prev.onclick=()=>onYear(year-1);
  next.onclick=()=>onYear(year+1);
  $('activity-toggle').onclick=()=>{
    card.hidden=!card.hidden;
    $('year-nav').hidden=card.hidden;
    $('activity-toggle').setAttribute('aria-expanded',String(!card.hidden));
    hovered=focused=null;
    showTip();
  };

  function busy(pending) {
    prev.disabled=pending||year<=first;
    next.disabled=pending||year>=last;
  }
  function render(h) {
    const activity=h?.activity;
    $('activity').hidden=!activity;
    if(!activity){hovered=focused=previous=null;tip.hidden=true;return}
    if(year!==activity.year)build(activity.year);
    first=activity.firstYear;
    last=Number(h.today.slice(0,4));
    busy(false);
    const start=h.from||h.earliest||h.today;
    const sameRange=previous?.start===start&&previous.today===h.today;
    let active=0, latest=null;
    for(const cell of cells){
      const date=cell.dataset.day, n=activity.days[date]??0;
      if(n>0){active++;latest=cell}
      if(sameRange&&(previous.days[date]??0)===n)continue;
      const level=date<start?'before':date>h.today?'future':String(levels.filter(v=>n>=v).length);
      const value=level==='before'?'不在统计范围内':level==='future'?'尚未到来':val(n)+' Token';
      cell.dataset.level=level;
      cell.dataset.value=value;
      if(date===h.today)cell.setAttribute('aria-current','date');
      else cell.removeAttribute('aria-current');
      cell.setAttribute('aria-label',describe(cell)+'，'+value);
    }
    if(!current||(!sameRange&&!focused))tabStop(grid.querySelector('[aria-current]')||latest||cells[0]);
    previous={start,today:h.today,days:activity.days};
    $('activity-count').textContent='活跃 '+active+' 天';
    showTip();
  }
  return {render,busy};
}
