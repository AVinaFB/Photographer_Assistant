const express=require('express');
const bcrypt=require('bcrypt');
const {beginSession,rateLimit}=require('./auth');
const db=require('../db');
const fs=require('fs/promises');
const path=require('path');
const {complaintColumns}=require('./moderation-schema');
const {sendZip}=require('./gallery-zip');
const router=express.Router(),publicRouter=express.Router();
const id=x=>/^\d{1,10}$/.test(String(x))&&Number(x)>0&&Number(x)<=2147483647;
const clean=x=>typeof x==='string'?x.trim():'';
const current=req=>Number(req.session.user.id);
const isOwner=(g,req)=>Number(g.client_id)===current(req);
const denied=res=>res.status(404).render('message-v2',{title:'Галерея недоступна',message:'Нет доступа, срок истёк или галерея ещё не опубликована.',backUrl:'/client/galleries'});
const guard=(req,res,next)=>req.session.user?.role==='client'?next():res.status(req.session.user?403:401).render('message-v2',{title:'Необходим аккаунт клиента',message:'Войдите или зарегистрируйтесь как клиент.',backUrl:req.session.user?'/':'/login'});
const join='FROM galleries g JOIN orders o ON o.order_id=g.order_id JOIN portfolios p ON p.portfolio_id=o.portfolio_id JOIN photographers f ON f.photographer_id=p.photographer_id';
const access=`g.status='published' AND g.deleted_at IS NULL AND g.access_until> CURRENT_TIMESTAMP AND (o.client_id=$1 OR EXISTS(SELECT 1 FROM gallery_access a WHERE a.gallery_id=g.gallery_id AND a.client_id=$1))`;
const columns='SELECT g.gallery_id,g.name,g.access_until,o.client_id,o.order_id,f.first_name,f.last_name';
const flash=(req,res,url,message)=>{req.session.clientFlash=message;res.redirect(url);};
function take(req){const x=req.session.clientFlash||'';delete req.session.clientFlash;return x;}
async function gallery(c,client,gal,lock=false){if(!id(gal))return null;const {rows:[g]}=await c.query(columns+' '+join+' WHERE '+access+' AND g.gallery_id=$2'+(lock?' FOR UPDATE OF g':''),[client,gal]);return g;}
router.get('/galleries',async(req,res,next)=>{
 try{const {rows:galleries}=await db.query(columns+`,(SELECT photo_id FROM photos s WHERE s.gallery_id=g.gallery_id AND s.deleted_at IS NULL ORDER BY is_gallery_cover DESC,photo_id LIMIT 1) AS cover_id `+join+' WHERE '+access+' ORDER BY g.created_at DESC',[current(req)]);res.set('Cache-Control','no-store');res.render('client-galleries',{galleries,active:'galleries',flash:take(req)});}catch(e){next(e);}
});
router.get('/galleries/:id',async(req,res,next)=>{
 try{const g=await gallery(db,current(req),req.params.id);
  if(!g){
   if(!id(req.params.id))return denied(res);
   const {rows:[owner]}=await db.query(`SELECT c.first_name,c.last_name FROM galleries g JOIN orders o ON o.order_id=g.order_id
    JOIN clients c ON c.client_id=o.client_id WHERE g.gallery_id=$1 AND g.status='published' AND g.deleted_at IS NULL AND g.access_until>CURRENT_TIMESTAMP
    AND o.client_id<>$2 AND NOT EXISTS(SELECT 1 FROM gallery_access a WHERE a.gallery_id=g.gallery_id AND a.client_id=$2)`,[req.params.id,current(req)]);
   if(!owner)return denied(res);
   res.set('Cache-Control','no-store');
   return res.status(403).render('gallery-denied',{owner,galleryId:req.params.id});
  }
  const {rows:photos}=await db.query('SELECT photo_id,publication_allowed,retouch_requested,client_comment FROM photos WHERE gallery_id=$1 AND deleted_at IS NULL ORDER BY is_gallery_cover DESC,photo_id',[g.gallery_id]);
  const {rows:shared}=isOwner(g,req)?await db.query('SELECT c.client_id,c.email,c.first_name,c.last_name FROM gallery_access a JOIN clients c USING(client_id) WHERE a.gallery_id=$1 AND a.client_id<>$2',[g.gallery_id,current(req)]):{rows:[]};
  const search=clean(req.query.search).slice(0,150);
  let matches=[];
  if(isOwner(g,req)&&search.length>=3){
   const {rows}=await db.query(`SELECT c.client_id,c.first_name,c.last_name,concat(left(c.email,2),'***@',split_part(c.email,'@',2)) AS masked_email
    FROM clients c WHERE c.client_id<>$1 AND NOT EXISTS(SELECT 1 FROM gallery_access a WHERE a.gallery_id=$2 AND a.client_id=c.client_id)
    AND (strpos(lower(concat_ws(' ',c.first_name,c.last_name)),lower($3))>0 OR strpos(lower(concat_ws(' ',c.last_name,c.first_name)),lower($3))>0 OR lower(c.email)=lower($3))
    ORDER BY c.last_name,c.first_name,c.client_id LIMIT 20`,[current(req),g.gallery_id,search]);matches=rows;
  }
  res.set('Cache-Control','no-store');res.render('client-gallery',{g,photos,shared,isOwner:isOwner(g,req),search,matches,active:'galleries',flash:take(req)});
 }catch(e){next(e);}
});
async function filePath(file){
 const relative=String(file).replace(/\\/g,'/').replace(/^\/?(?:public\/|storage\/|private\/)?uploads\//,'');
 if(path.isAbsolute(relative)||relative.includes(':')||!/\.(jpe?g|png|webp|gif)$/i.test(relative))return null;
 for(const dir of ['storage/uploads','private/uploads','public/uploads']){
  try{const root=await fs.realpath(path.resolve(__dirname,'..',dir)),target=await fs.realpath(path.resolve(root,relative));if(target.startsWith(root+path.sep)&&(await fs.stat(target)).isFile())return target;}catch(e){if(!['ENOENT','ENOTDIR','EACCES'].includes(e.code))throw e;}
 }
 return null;
}
router.get('/galleries/:id/photos/:photo/:action',async(req,res,next)=>{
 try{
  if(!id(req.params.id)||!id(req.params.photo)||!['image','download'].includes(req.params.action))return res.sendStatus(404);
  const {rows:[s]}=await db.query('SELECT s.file_path '+join+' JOIN photos s ON s.gallery_id=g.gallery_id WHERE '+access+' AND g.gallery_id=$2 AND s.photo_id=$3 AND s.deleted_at IS NULL',[current(req),req.params.id,req.params.photo]);
  if(!s)return res.sendStatus(404);const file=await filePath(s.file_path);if(!file)return res.sendStatus(404);
  res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');
  if(req.params.action==='download')return res.download(file,'photo-'+req.params.photo+path.extname(file));
  res.sendFile(file);
 }catch(e){next(e);}
});
router.get('/galleries/:id/download',async(req,res,next)=>{
 try{const g=await gallery(db,current(req),req.params.id);if(!g)return denied(res);
 const {rows}=await db.query('SELECT s.photo_id,s.file_path '+join+' JOIN photos s ON s.gallery_id=g.gallery_id WHERE '+access+' AND g.gallery_id=$2 AND s.deleted_at IS NULL ORDER BY s.photo_id',[current(req),g.gallery_id]);
 const entries=[];for(const s of rows){const f=await filePath(s.file_path);if(f)entries.push({file:f,name:'photo-'+s.photo_id+path.extname(f)});}
 if(!entries.length)return res.status(404).render('message-v2',{title:'Нет файлов',message:'В галерее нет доступных файлов.',backUrl:'/client/galleries/'+g.gallery_id});
 await sendZip(res,entries,'gallery-'+g.gallery_id+'.zip');
 }catch(e){if(!res.headersSent&&e.message==='Архив больше 4 ГБ')return res.status(413).render('message-v2',{title:'Архив слишком большой',message:'Скачайте снимки по отдельности.',backUrl:'/client/galleries/'+req.params.id});next(e);}
});
async function mutate(req,res,next,fn,ownerOnly=false){
 let c;
 try{
  c=await db.connect();await c.query('BEGIN');
  const g=await gallery(c,current(req),req.params.id,true);
  if(!g||(ownerOnly&&!isOwner(g,req))){await c.query('ROLLBACK');return denied(res);}
  const message=await fn(c,g);await c.query('COMMIT');flash(req,res,'/client/galleries/'+g.gallery_id,message||'Сохранено.');
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});if(e.friendly)return flash(req,res,'/client/galleries/'+req.params.id,e.message);console.error('Клиентская галерея:',e.code,e.message,e.where);next(e);}
 finally{if(c)c.release();}
}
const error=message=>Object.assign(new Error(message),{friendly:true});
router.post('/galleries/:id/photos/:photo/feedback',(req,res,next)=>mutate(req,res,next,async(c,g)=>{
 if(!id(req.params.photo))throw error('Снимок не найден.');
 const comment=clean(req.body.comment);if(comment.length>2000)throw error('Комментарий слишком длинный.');
 const allowed=req.body.publication==='yes';
 const r=await c.query(`UPDATE photos SET publication_allowed=$1,retouch_requested=$2,client_comment=$3,
 portfolio_id=CASE WHEN $1 THEN portfolio_id ELSE NULL END,portfolio_position=CASE WHEN $1 THEN portfolio_position ELSE NULL END,is_portfolio_cover=CASE WHEN $1 THEN is_portfolio_cover ELSE false END
 WHERE gallery_id=$4 AND photo_id=$5 AND deleted_at IS NULL`,[allowed,req.body.retouch==='yes',comment||null,g.gallery_id,req.params.photo]);
 if(!r.rowCount)throw error('Снимок не найден.');
},true));
router.post('/galleries/:id/review',(req,res,next)=>mutate(req,res,next,async(c,g)=>{
 const review=clean(req.body.review);if(!review||review.length>3000)throw error('Введите отзыв до 3000 символов.');
 await c.query('INSERT INTO reviews(gallery_id,client_id,review_text) VALUES($1,$2,$3)',[g.gallery_id,current(req),review]);return 'Отзыв отправлен фотографу.';
}));
router.post('/galleries/:id/share',(req,res,next)=>mutate(req,res,next,async(c,g)=>{
 const email=clean(req.body.email).toLowerCase(),clientId=req.body.clientId;
 let u;
 if(id(clientId)){({rows:[u]}=await c.query('SELECT client_id FROM clients WHERE client_id=$1',[clientId]));}
 else if(email&&email.length<=255){({rows:[u]}=await c.query('SELECT client_id FROM clients WHERE lower(email)=$1',[email]));}
 if(!u||Number(u.client_id)===current(req))throw error('Укажите другого зарегистрированного клиента.');
 await c.query('INSERT INTO gallery_access(client_id,gallery_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[u.client_id,g.gallery_id]);return 'Доступ предоставлен.';
},true));
router.post('/galleries/:id/revoke',(req,res,next)=>mutate(req,res,next,async(c,g)=>{
 if(!id(req.body.clientId)||Number(req.body.clientId)===current(req))throw error('Некорректный клиент.');
 await c.query('DELETE FROM gallery_access WHERE gallery_id=$1 AND client_id=$2',[g.gallery_id,req.body.clientId]);return 'Дополнительный доступ отозван.';
},true));
router.get('/orders',async(req,res,next)=>{
 try{const {rows:orders}=await db.query(`SELECT o.order_id,o.shooting_date,o.start_time,o.duration_hours,o.total_price,o.status,k.name AS category,f.first_name,f.last_name
 FROM orders o JOIN portfolios p USING(portfolio_id) JOIN photographers f USING(photographer_id) JOIN categories k USING(category_id) WHERE o.client_id=$1 ORDER BY o.shooting_date DESC`,[current(req)]);res.render('client-orders',{orders,active:'orders',flash:take(req)});}catch(e){next(e);}
});
router.get('/complaints',async(req,res,next)=>{
 try{
  const cols=await complaintColumns(db);
  const {rows:complaints}=await db.query(`SELECT c.${cols.id} AS complaint_id,c.${cols.title} AS title,c.${cols.description} AS description,c.status,${cols.created?'c.'+cols.created:'NULL'} AS created_at,p.portfolio_id,f.first_name,f.last_name FROM complaints c JOIN portfolios p USING(portfolio_id) JOIN photographers f USING(photographer_id) WHERE c.client_id=$1 ORDER BY c.${cols.id} DESC`,[current(req)]);
  res.set('Cache-Control','no-store');
  res.render('client-complaints',{complaints,active:'complaints',flash:take(req)});
 }catch(e){if(e.code==='SCHEMA_COMPLAINTS')return res.status(500).render('client-complaints',{complaints:[],active:'complaints',flash:'Необходимо уточнить поля таблицы complaints.'});next(e);}
});
router.get('/photographers',async(req,res,next)=>{
 try{const {rows:portfolios}=await db.query("SELECT p.portfolio_id,p.name,p.description,f.first_name,f.last_name FROM portfolios p JOIN photographers f USING(photographer_id) WHERE p.status='published' ORDER BY f.last_name,f.first_name");res.render('client-photographers',{portfolios,active:'photographers',flash:take(req)});}catch(e){next(e);}
});
async function portfolio(pid){if(!id(pid))return null;const {rows:[p]}=await db.query("SELECT p.portfolio_id,p.photographer_id,p.name,f.first_name,f.last_name FROM portfolios p JOIN photographers f USING(photographer_id) WHERE p.portfolio_id=$1 AND p.status='published'",[pid]);return p;}
const orderMode=req=>req.session.user?.role==='client'?'client':req.query.mode==='login'?'login':'register';
publicRouter.get('/:id/order',async(req,res,next)=>{
 try{
  const p=await portfolio(req.params.id);if(!p)return res.sendStatus(404);
  const {rows:categories}=await db.query('SELECT category_id,name,duration_hours,price FROM categories WHERE photographer_id=$1 ORDER BY name',[p.photographer_id]);
  res.set('Cache-Control','no-store');
  res.render('public-order',{p,categories,active:'photographers',flash:take(req),mode:orderMode(req),values:{}});
 }catch(e){next(e);}
});
publicRouter.post('/:id/order',rateLimit,async(req,res,next)=>{
 let c,committed=false;
 const mode=orderMode(req);
 const url='/p/'+req.params.id+'/order'+(mode==='login'?'?mode=login':'');
 const values={firstName:clean(req.body.firstName),lastName:clean(req.body.lastName),phone:clean(req.body.phone),email:clean(req.body.email).toLowerCase(),category:clean(req.body.category),date:clean(req.body.date),time:clean(req.body.time),hours:clean(req.body.hours)};
 const password=typeof req.body.password==='string'?req.body.password:'';
 try{
  const {date,time,hours,category}=values;
  if(!id(req.params.id)||!id(category)||!/^\d{4}-\d\d-\d\d$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!/^\d{1,3}(\.\d{1,2})?$/.test(hours)||Number(hours)<=0)throw error('Проверьте параметры съёмки.');
  if(req.body.consent!=='yes')throw error('Подтвердите согласие на обработку данных и снимков для выполнения заказа.');
  let account=null,hash=null;
  if(mode!=='client'){
   if(values.email.length>255||!/^([^\s@]+)@([^\s@]+)\.([^\s@]+)$/.test(values.email)||!password||Buffer.byteLength(password,'utf8')>72)throw error('Проверьте почту и пароль.');
   if(mode==='register'){
    if(!values.firstName||!values.lastName||values.firstName.length>100||values.lastName.length>100||!/^\+?[\d() -]{7,20}$/.test(values.phone)||password.length<8)throw error('Заполните имя, фамилию, телефон и пароль от 8 символов.');
    hash=await bcrypt.hash(password,12);
   }else{
    const {rows}=await db.query('SELECT client_id AS id,first_name,last_name,email,password_hash FROM clients WHERE lower(email)=$1',[values.email]);
    account=rows[0];
    if(!account||!await bcrypt.compare(password,account.password_hash))throw error('Неверная почта или пароль клиента.');
   }
  }
  c=await db.connect();await c.query('BEGIN');
  const {rows:[k]}=await c.query("SELECT k.category_id,k.price,k.duration_hours FROM categories k JOIN portfolios p USING(photographer_id) WHERE p.portfolio_id=$1 AND p.status='published' AND k.category_id=$2 FOR SHARE OF p,k",[req.params.id,category]);
  if(!k)throw error('Категория недоступна.');
  const price=Math.round(Number(k.price)*Number(hours)/Number(k.duration_hours)*100)/100;
  if(!Number.isFinite(price)||price<0)throw error('Некорректная стоимость категории.');
  if(mode==='register'){
   const existing=await c.query('SELECT client_id FROM clients WHERE lower(email)=$1',[values.email]);
   if(existing.rowCount)throw error('Клиент с этой почтой уже существует. Выберите «Уже есть аккаунт».');
   const {rows}=await c.query('INSERT INTO clients(first_name,last_name,phone,email,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING client_id AS id,first_name,last_name,email',[values.firstName,values.lastName,values.phone,values.email,hash]);
   account=rows[0];
  }
  await c.query("INSERT INTO orders(category_id,client_id,portfolio_id,shooting_date,start_time,duration_hours,total_price,status,consent_at,consent_version) VALUES($1,$2,$3,$4,$5,$6,$7,'new',CURRENT_TIMESTAMP,'order-service-v1')",[k.category_id,mode==='client'?current(req):account.id,req.params.id,date,time,hours,price]);
  await c.query('COMMIT');committed=true;
  if(mode!=='client')await beginSession(req,account,'client');
  return flash(req,res,'/client/orders','Заказ отправлен фотографу.');
 }catch(e){
  if(c&&!committed)await c.query('ROLLBACK').catch(()=>{});
  if(c){c.release();c=null;}
  if(committed)return next(e);
  if(e.friendly||e.code==='23505'||e.code==='22008'||e.code==='22007'){
   const p=await portfolio(req.params.id);if(!p)return res.sendStatus(404);
   const {rows:categories}=await db.query('SELECT category_id,name,duration_hours,price FROM categories WHERE photographer_id=$1 ORDER BY name',[p.photographer_id]);
   return res.status(400).render('public-order',{p,categories,active:'photographers',flash:e.friendly?e.message:e.code==='23505'?'Аккаунт уже существует или заказ конфликтует с существующим.':'Проверьте дату съёмки.',mode,values});
  }
  console.error('Оформление заказа:',e.code,e.message,e.constraint);next(e);
 }finally{if(c)c.release();}
});
publicRouter.get('/:id/complaint',async(req,res,next)=>{
 try{
  const p=await portfolio(req.params.id);if(!p)return res.sendStatus(404);
  res.set('Cache-Control','no-store');
  if(req.session.user?.role!=='client')return res.redirect('/login?complaint='+p.portfolio_id);
  res.render('public-complaint',{p,active:'photographers',flash:take(req)});
 }catch(e){next(e);}
});
publicRouter.post('/:id/complaint',guard,async(req,res,next)=>{
 try{const p=await portfolio(req.params.id);if(!p)return res.sendStatus(404);const title=clean(req.body.title),description=clean(req.body.description);if(!title||title.length>150||!description||description.length>3000)return flash(req,res,'/p/'+p.portfolio_id+'/complaint','Заполните название и описание.');
 const cols=await complaintColumns(db);const names=['client_id','portfolio_id',cols.title,cols.description,'status'];const values=[current(req),p.portfolio_id,title,description,'new'];if(cols.photographer){names.push('photographer_id');values.push(p.photographer_id);}
 await db.query('INSERT INTO complaints('+names.join(',')+') VALUES('+values.map((_,i)=>'$'+(i+1)).join(',')+')',values);
 flash(req,res,'/client/complaints','Жалоба отправлена администратору. Ответ будет направлен на вашу электронную почту.');
 }catch(e){if(e.code==='SCHEMA_COMPLAINTS')return flash(req,res,'/p/'+req.params.id+'/complaint','Раздел жалоб требует проверки структуры таблицы.');next(e);}
});
module.exports={router,publicRouter};
