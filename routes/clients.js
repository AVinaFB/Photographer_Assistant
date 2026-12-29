const express=require('express');
const db=require('../db');
const router=express.Router();
const owner=req=>req.session.user.id;
const statuses=['new','confirmed','in_progress','closed','cancelled'];
const valid=x=>/^\d{1,10}$/.test(String(x))&&Number(x)>0&&Number(x)<=2147483647;
const clean=x=>typeof x==='string'?x.trim():'';
const fail=message=>Object.assign(new Error(message),{friendly:true});
const note=(req,res,message,type='success',url='/clients')=>{req.session.clientsFlash={message,type};res.redirect(url);};
const flash=req=>{const f=req.session.clientsFlash||null;delete req.session.clientsFlash;return f;};
const select=`SELECT o.*, c.first_name,c.last_name,c.email,c.phone,k.name AS category_name,g.gallery_id,g.deleted_at AS gallery_deleted,g.status AS gallery_status
FROM orders o JOIN portfolios p ON p.portfolio_id=o.portfolio_id JOIN clients c ON c.client_id=o.client_id
JOIN categories k ON k.category_id=o.category_id LEFT JOIN galleries g ON g.order_id=o.order_id`;
router.get('/',async(req,res,next)=>{
 try{
  const q=clean(req.query.q).slice(0,150),tab=req.query.tab==='orders'?'orders':'clients';
  const status=statuses.includes(req.query.status)?req.query.status:'all';
  const client=valid(req.query.client)?Number(req.query.client):null;
  const email=clean(req.query.email).toLowerCase().slice(0,255);
  const fromGallery=req.query.from==='gallery';
  const [{rows:orders},{rows:categories},{rows:portfolios}]=await Promise.all([
   db.query(select+" WHERE p.photographer_id=$1 ORDER BY o.shooting_date DESC,o.start_time DESC,o.order_id DESC",[owner(req)]),
   db.query('SELECT category_id,name,duration_hours,price FROM categories WHERE photographer_id=$1 ORDER BY name',[owner(req)]),
   db.query('SELECT portfolio_id FROM portfolios WHERE photographer_id=$1',[owner(req)])
  ]);
  const map=new Map();
  for(const o of orders){if(!map.has(o.client_id))map.set(o.client_id,{client_id:o.client_id,first_name:o.first_name,last_name:o.last_name,email:o.email,phone:o.phone,count:0,total:0});const x=map.get(o.client_id);x.count++;if(o.status==='closed')x.total+=Number(o.total_price);}
  let found=null;
  if(email&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
   const {rows:[r]}=await db.query('SELECT client_id,first_name,last_name,email FROM clients WHERE lower(email)=$1',[email]);found=r||null;
  }
  const filter=o=>!q||[o.first_name,o.last_name,o.email,o.category_name,String(o.order_id)].join(' ').toLowerCase().includes(q.toLowerCase());
  const people=[...map.values()].filter(filter);
  const visible=orders.filter(o=>filter(o)&&(!client||o.client_id===client)&&(status==='all'||o.status===status));
  res.render('clients-v2',{active:'clients',tab,q,status,client,people,orders:visible,categories,portfolioExists:!!portfolios.length,found,email,fromGallery,flash:flash(req)});
 }catch(e){next(e);}
});
function fields(body){
 const category=body.categoryId,date=clean(body.shootingDate),time=clean(body.startTime),hours=clean(body.durationHours),price=clean(body.totalPrice),comment=clean(body.comment),status=body.status;
 if(!valid(category)||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!/^\d{1,4}(\.\d{1,2})?$/.test(hours)||Number(hours)<=0||!/^\d{1,10}(\.\d{1,2})?$/.test(price)||comment.length>5000||!statuses.includes(status))throw fail('Проверьте дату, время, категорию, стоимость и длительность.');
 return {category,date,time,hours,price,comment,status};
}
router.post('/create',async(req,res,next)=>{
 let c;
 try{
  const gallery=clean(req.body.galleryName),email=clean(req.body.email).toLowerCase();
  if(req.body.from==='gallery'&&!gallery)throw fail('Укажите название галереи.');
  if(gallery&&req.body.status==='cancelled')throw fail('Нельзя создать галерею отменённого заказа.');
  const f=fields({...req.body,status:gallery?'in_progress':req.body.status});
  if(!email||email.length>255||gallery.length>150)throw fail('Укажите корректную почту и название галереи.');
  if(gallery&&f.status==='cancelled')throw fail('Нельзя создать галерею отменённого заказа.');
  c=await db.connect();await c.query('BEGIN');
  const {rows:[p]}=await c.query('SELECT portfolio_id FROM portfolios WHERE photographer_id=$1',[owner(req)]);if(!p)throw fail('Сначала создайте портфолио.');
  const {rows:[k]}=await c.query('SELECT category_id FROM categories WHERE category_id=$1 AND photographer_id=$2',[f.category,owner(req)]);if(!k)throw fail('Категория недоступна.');
  const {rows:[cl]}=await c.query('SELECT client_id FROM clients WHERE lower(email)=$1',[email]);if(!cl)throw fail('Клиент с такой почтой не зарегистрирован.');
  const {rows:[o]}=await c.query(`INSERT INTO orders(category_id,client_id,portfolio_id,shooting_date,start_time,duration_hours,total_price,photographer_comment,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING order_id`,[f.category,cl.client_id,p.portfolio_id,f.date,f.time,f.hours,f.price,f.comment||null,f.status]);
  let g=null;
  if(gallery){({rows:[g]}=await c.query('INSERT INTO galleries(order_id,name) VALUES($1,$2) RETURNING gallery_id',[o.order_id,gallery]));}
  await c.query('COMMIT');
  if(g)return res.redirect('/galleries/'+g.gallery_id);
  note(req,res,'Заказ создан.','success','/clients?tab=orders');
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});if(e.friendly)return note(req,res,e.message,'error','/clients?tab=orders'+(req.body.from==='gallery'?'&from=gallery':''));console.error('Создание заказа:',e.code,e.message,e.where);next(e);}
 finally{if(c)c.release();}
});
router.get('/orders/:id',async(req,res,next)=>{
 try{
  if(!valid(req.params.id))return res.sendStatus(404);
  const {rows:[order]}=await db.query(select+' WHERE o.order_id=$1 AND p.photographer_id=$2',[req.params.id,owner(req)]);
  if(!order)return res.sendStatus(404);
  const {rows:categories}=await db.query('SELECT category_id,name FROM categories WHERE photographer_id=$1 ORDER BY name',[owner(req)]);
  res.render('order-v2',{active:'clients',order,categories,flash:flash(req)});
 }catch(e){next(e);}
});
router.post('/orders/:id/edit',async(req,res,next)=>{
 let c;
 try{
  if(!valid(req.params.id))return res.sendStatus(404);
  c=await db.connect();await c.query('BEGIN');
  const {rows:[locked]}=await c.query('SELECT o.order_id FROM orders o JOIN portfolios p USING(portfolio_id) WHERE o.order_id=$1 AND p.photographer_id=$2 FOR UPDATE OF o',[req.params.id,owner(req)]);
  if(!locked){await c.query('ROLLBACK');return res.sendStatus(404);}
  const {rows:[g]}=await c.query('SELECT status FROM galleries WHERE order_id=$1 AND deleted_at IS NULL',[req.params.id]);
  const automatic=g?.status==='draft'?'in_progress':g?.status==='published'?'closed':null;
  const f=fields({...req.body,status:automatic||req.body.status});
  const r=await c.query(`UPDATE orders o SET category_id=$1,shooting_date=$2,start_time=$3,duration_hours=$4,total_price=$5,photographer_comment=$6,status=$7 FROM portfolios p,categories k WHERE o.order_id=$8 AND o.portfolio_id=p.portfolio_id AND p.photographer_id=$9 AND k.category_id=$1 AND k.photographer_id=$9`,[f.category,f.date,f.time,f.hours,f.price,f.comment||null,f.status,req.params.id,owner(req)]);
  if(!r.rowCount){await c.query('ROLLBACK');return res.sendStatus(404);}
  await c.query('COMMIT');
  note(req,res,'Заказ обновлён.','success','/clients/orders/'+req.params.id);
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});if(e.friendly)return note(req,res,e.message,'error','/clients/orders/'+req.params.id);console.error('Изменение заказа:',e.code,e.message,e.where);next(e);}
 finally{if(c)c.release();}
});
module.exports=router;
