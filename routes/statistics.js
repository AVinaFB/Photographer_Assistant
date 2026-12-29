const express=require('express');
const db=require('../db');
const router=express.Router();
const periods=['week','month','season','year'];
const iso=d=>d.toISOString().slice(0,10);
const day=(y,m,d=1)=>new Date(Date.UTC(y,m,d));
const addDays=(d,n)=>day(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()+n);
const addMonths=(d,n)=>day(d.getUTCFullYear(),d.getUTCMonth()+n);
const months=['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'];
const fmt=(d,options)=>d.toLocaleDateString('ru-RU',{...options,timeZone:'UTC'});
function range(mode,date){
 const y=date.getUTCFullYear(),m=date.getUTCMonth();
 let start,end,prev;
 if(mode==='week'){start=addDays(date,-((date.getUTCDay()+6)%7));end=addDays(start,7);prev=addDays(start,-7);}
 else if(mode==='month'){start=day(y,m);end=addMonths(start,1);prev=addMonths(start,-1);}
 else if(mode==='season'){start=day(y,Math.floor((m+1)/3)*3-1);end=addMonths(start,3);prev=addMonths(start,-3);}
 else{start=day(y,0);end=addMonths(start,12);prev=addMonths(start,-12);}
 return {start,end,prev};
}
function heading(mode,start,end){
 if(mode==='week')return fmt(start,{day:'numeric',month:'short',year:'numeric'})+' — '+fmt(addDays(end,-1),{day:'numeric',month:'short',year:'numeric'});
 if(mode==='month')return months[start.getUTCMonth()]+' '+start.getUTCFullYear();
 if(mode==='year')return String(start.getUTCFullYear());
 const m=start.getUTCMonth(),s={11:'Зима',2:'Весна',5:'Лето',8:'Осень'}[m];
 return s+' '+start.getUTCFullYear()+(m===11?' / '+end.getUTCFullYear():'');
}
function buckets(mode,start,end){
 const rows=[];
 for(let d=start;d<end;){
  let next=mode==='week'?addDays(d,1):mode==='month'?addDays(d,7):addMonths(d,1);
  if(next>end)next=end;
  const label=mode==='week'?fmt(d,{weekday:'short',day:'numeric'}):mode==='month'?d.getUTCDate()+'–'+addDays(next,-1).getUTCDate():months[d.getUTCMonth()].slice(0,3);
  rows.push({start:iso(d),end:iso(next),label,revenue:0,count:0});d=next;
 }
 return rows;
}
const sum=rows=>({count:rows.length,closed:rows.filter(r=>r.status==='closed').length,revenue:rows.reduce((n,r)=>n+(r.status==='closed'?Number(r.total_price):0),0)});
router.get('/',async(req,res,next)=>{
 try{
  const mode=periods.includes(req.query.period)?req.query.period:'month';
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const input=typeof req.query.date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(req.query.date)?req.query.date:today;
  let date=new Date(input+'T00:00:00Z');
  if(!Number.isFinite(date.getTime())||iso(date)!==input||date.getUTCFullYear()<1900||date.getUTCFullYear()>9998)date=new Date(today+'T00:00:00Z');
  const {start,end,prev}=range(mode,date);
  const {rows}=await db.query(`SELECT o.shooting_date::text AS date,o.status,o.total_price,k.name AS category,o.category_id
  FROM orders o JOIN portfolios p ON p.portfolio_id=o.portfolio_id JOIN categories k ON k.category_id=o.category_id
  WHERE p.photographer_id=$1 AND o.shooting_date >= $2::date AND o.shooting_date < $3::date`,[req.session.user.id,iso(prev),iso(end)]);
  const current=rows.filter(r=>r.date>=iso(start)&&r.date<iso(end)),previous=rows.filter(r=>r.date<iso(start));
  const totals=sum(current),prior=sum(previous),series=buckets(mode,start,end);
  const grouped=new Map(),statusCounts={new:0,confirmed:0,in_progress:0,closed:0,cancelled:0};
  for(const r of current){
   const b=series.find(x=>r.date>=x.start&&r.date<x.end);
   if(b){b.count++;if(r.status==='closed')b.revenue+=Number(r.total_price);}
   if(Object.hasOwn(statusCounts,r.status))statusCounts[r.status]++;
   if(!grouped.has(r.category_id))grouped.set(r.category_id,{name:r.category,count:0,revenue:0});
   const g=grouped.get(r.category_id);g.count++;if(r.status==='closed')g.revenue+=Number(r.total_price);
  }
  const categories=[...grouped.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'ru'));
  res.render('statistics-v2',{active:'statistics',mode,date:iso(start),today,heading:heading(mode,start,end),previousDate:iso(prev),nextDate:iso(end),totals,prior,series,categories,statusCounts});
 }catch(e){next(e);}
});
module.exports=router;
module.exports.range=range;module.exports.buckets=buckets;
