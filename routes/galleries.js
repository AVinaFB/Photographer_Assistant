const express=require('express');
const db=require('../db');
const fs=require('fs/promises');
const path=require('path');
const multer=require('multer');
const {randomUUID}=require('crypto');
const router=express.Router();
const upload=multer({storage:multer.memoryStorage(),limits:{files:5,fileSize:10*1024*1024,fields:0,parts:6}}).array('photos',5);
const owner=req=>req.session.user.id;
const valid=x=>/^\d{1,10}$/.test(String(x))&&Number(x)>0&&Number(x)<=2147483647;
const statuses=['draft','published','archived','deleted'];
const join='FROM galleries g JOIN orders o USING(order_id) JOIN portfolios p ON p.portfolio_id=o.portfolio_id JOIN clients c ON c.client_id=o.client_id';
const select='SELECT g.*, c.first_name,c.last_name,c.email,o.shooting_date,o.status AS order_status';
const fail=message=>Object.assign(new Error(message),{friendly:true});
const note=(req,res,message,type='success',url='/galleries')=>{req.session.galleryFlash={message,type};res.redirect(url);};
const flash=req=>{const f=req.session.galleryFlash||null;delete req.session.galleryFlash;return f;};
const missing=res=>res.status(404).render('message-v2',{title:'Галерея не найдена',message:'Проверьте адрес или права доступа.',backUrl:'/galleries'});
async function getGallery(c,id,user,lock=false){
 const {rows:[g]}=await c.query(select+' '+join+' WHERE g.gallery_id=$1 AND p.photographer_id=$2'+(lock?' FOR UPDATE OF g':''),[id,user]);return g;
}
async function change(req,res,next,fn){
 let c;
 try{
  if(!valid(req.params.id))return missing(res);
  c=await db.connect();await c.query('BEGIN');
  const g=await getGallery(c,req.params.id,owner(req),true);
  if(!g)throw fail('Галерея не найдена.');
  await fn(c,g);await c.query('COMMIT');
  note(req,res,'Изменения сохранены.','success','/galleries/'+g.gallery_id);
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});if(e.friendly)return note(req,res,e.message,'error');next(e);}
 finally{if(c)c.release();}
}
router.get('/',async(req,res,next)=>{
 try{
  const tab=statuses.includes(req.query.tab)?req.query.tab:'all';
  const q=typeof req.query.q==='string'?req.query.q.trim().slice(0,150):'';
  const {rows:galleries}=await db.query(select+`, (SELECT count(*)::int FROM photos s WHERE s.gallery_id=g.gallery_id AND s.deleted_at IS NULL) AS photo_count,
  (SELECT photo_id FROM photos s WHERE s.gallery_id=g.gallery_id AND s.is_gallery_cover AND s.deleted_at IS NULL LIMIT 1) AS cover_id `+join+` WHERE p.photographer_id=$1 AND (($2='deleted' AND g.deleted_at IS NOT NULL) OR ($2<>'deleted' AND g.deleted_at IS NULL AND ($2='all' OR g.status::text=$2))) AND ($3='' OR strpos(lower(g.name),lower($3))>0) ORDER BY g.created_at DESC`,[owner(req),tab,q]);
  const {rows:orders}=await db.query(`SELECT o.order_id,o.shooting_date,c.first_name,c.last_name,k.name AS category FROM orders o JOIN portfolios p USING(portfolio_id) JOIN clients c USING(client_id) JOIN categories k USING(category_id) WHERE p.photographer_id=$1 AND o.status<>'cancelled' AND NOT EXISTS(SELECT 1 FROM galleries g WHERE g.order_id=o.order_id) ORDER BY o.shooting_date DESC`,[owner(req)]);
  res.render('galleries-v2',{active:'galleries',galleries,orders,tab,q,flash:flash(req)});
 }catch(e){next(e);}
});
router.post('/create',async(req,res,next)=>{
 let c;
 try{
  const name=typeof req.body.name==='string'?req.body.name.trim():'';
  if(!name||name.length>150||!valid(req.body.orderId))throw fail('Укажите название и заказ.');
  c=await db.connect();await c.query('BEGIN');
  const {rows:[o]}=await c.query(`SELECT o.order_id FROM orders o JOIN portfolios p USING(portfolio_id) WHERE o.order_id=$1 AND p.photographer_id=$2 AND o.status<>'cancelled' FOR UPDATE OF o`,[req.body.orderId,owner(req)]);
  if(!o)throw fail('Заказ недоступен.');
  const existing=await c.query('SELECT gallery_id FROM galleries WHERE order_id=$1',[o.order_id]);
  if(existing.rowCount)throw fail('Для заказа уже существует галерея, в том числе в корзине.');
  const {rows:[g]}=await c.query('INSERT INTO galleries(order_id,name) VALUES($1,$2) RETURNING gallery_id',[o.order_id,name]);
  await c.query("UPDATE orders SET status='in_progress' WHERE order_id=$1 AND status<>'in_progress'",[o.order_id]);
  await c.query('COMMIT');res.redirect('/galleries/'+g.gallery_id);
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});if(e.friendly||e.code==='23505')return note(req,res,e.friendly?e.message:'Галерея для заказа уже существует.','error');next(e);}
 finally{if(c)c.release();}
});
router.get('/:id',async(req,res,next)=>{
 try{
  if(!valid(req.params.id))return missing(res);
  const g=await getGallery(db,req.params.id,owner(req));if(!g)return missing(res);
  const [{rows:photos},{rows:reviews},{rows:access}]=await Promise.all([
   db.query('SELECT * FROM photos WHERE gallery_id=$1 ORDER BY deleted_at NULLS FIRST,photo_id',[g.gallery_id]),
   db.query('SELECT r.review_text,r.created_at,c.first_name,c.last_name FROM reviews r JOIN clients c USING(client_id) WHERE r.gallery_id=$1 ORDER BY r.created_at DESC',[g.gallery_id]),
   db.query('SELECT c.first_name,c.last_name,c.email FROM gallery_access a JOIN clients c USING(client_id) WHERE a.gallery_id=$1',[g.gallery_id])
  ]);
  res.render('gallery-detail-v2',{active:'galleries',g,photos,reviews,access,flash:flash(req)});
 }catch(e){next(e);}
});
router.post('/:id/details',(req,res,next)=>change(req,res,next,async(c,g)=>{
 if(g.deleted_at)throw fail('Восстановите галерею.');
 const name=typeof req.body.name==='string'?req.body.name.trim():'';
 const date=req.body.accessUntil;
 if(!name||name.length>150||typeof date!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(date)||!Number.isFinite(Date.parse(date)))throw fail('Проверьте название и дату.');
 await c.query('UPDATE galleries SET name=$1,access_until=$2::timestamp WHERE gallery_id=$3',[name,date,g.gallery_id]);
}));
router.post('/:id/status',(req,res,next)=>change(req,res,next,async(c,g)=>{
 const status=req.body.status;
 if(g.deleted_at||!['draft','published','archived'].includes(status))throw fail('Недопустимый статус.');
 if(status==='published'){
  const {rows:[r]}=await c.query('SELECT access_until>CURRENT_TIMESTAMP AS valid FROM galleries WHERE gallery_id=$1',[g.gallery_id]);
  if(!r.valid)throw fail('Продлите срок доступа перед публикацией.');
 }
 const {rows:[o]}=await c.query('SELECT status FROM orders WHERE order_id=$1 FOR UPDATE',[g.order_id]);
 if(o.status==='cancelled'&&status!=='archived')throw fail('Сначала восстановите заказ из отменённых.');
 await c.query('UPDATE galleries SET status=$1 WHERE gallery_id=$2',[status,g.gallery_id]);
 const target=status==='published'?'closed':status==='draft'?'in_progress':g.status==='published'?'closed':g.status==='draft'?'in_progress':null;
 if(target&&o.status!=='cancelled')await c.query('UPDATE orders SET status=$1 WHERE order_id=$2 AND status<>$1',[target,g.order_id]);
}));
router.post('/:id/delete',(req,res,next)=>change(req,res,next,async(c,g)=>{
 if(g.deleted_at)throw fail('Галерея уже в корзине.');
 await c.query("UPDATE galleries SET status='deleted',deleted_at=CURRENT_TIMESTAMP WHERE gallery_id=$1",[g.gallery_id]);
 const target=g.status==='published'?'closed':g.status==='draft'?'in_progress':null;
 if(target)await c.query("UPDATE orders SET status=$1 WHERE order_id=$2 AND status<>'cancelled' AND status<>$1",[target,g.order_id]);
}));
router.post('/:id/restore',(req,res,next)=>change(req,res,next,async(c,g)=>{
 if(!g.deleted_at)throw fail('Галерея не удалена.');
 const {rows:[o]}=await c.query('SELECT status FROM orders WHERE order_id=$1 FOR UPDATE',[g.order_id]);
 if(o.status==='cancelled')throw fail('Сначала восстановите заказ из отменённых.');
 await c.query("UPDATE galleries SET status='draft',deleted_at=NULL WHERE gallery_id=$1",[g.gallery_id]);
 await c.query("UPDATE orders SET status='in_progress' WHERE order_id=$1 AND status<>'in_progress'",[g.order_id]);
}));
router.post('/:id/photos/:photo/cover',(req,res,next)=>change(req,res,next,async(c,g)=>{
 if(g.deleted_at||!valid(req.params.photo))throw fail('Снимок недоступен.');
 const {rowCount}=await c.query('SELECT photo_id FROM photos WHERE gallery_id=$1 AND photo_id=$2 AND deleted_at IS NULL FOR UPDATE',[g.gallery_id,req.params.photo]);
 if(!rowCount)throw fail('Снимок не найден.');
 await c.query('UPDATE photos SET is_gallery_cover=false WHERE gallery_id=$1 AND is_gallery_cover',[g.gallery_id]);
 await c.query('UPDATE photos SET is_gallery_cover=true WHERE gallery_id=$1 AND photo_id=$2',[g.gallery_id,req.params.photo]);
}));
router.post('/:id/photos/:photo/delete',(req,res,next)=>change(req,res,next,async(c,g)=>{
 if(g.deleted_at||!valid(req.params.photo))throw fail('Снимок недоступен.');
 const r=await c.query('UPDATE photos SET deleted_at=CURRENT_TIMESTAMP,is_gallery_cover=false,is_portfolio_cover=false WHERE gallery_id=$1 AND photo_id=$2 AND deleted_at IS NULL',[g.gallery_id,req.params.photo]);
 if(!r.rowCount)throw fail('Снимок не найден.');
}));
router.post('/:id/photos/:photo/restore',(req,res,next)=>change(req,res,next,async(c,g)=>{
 if(g.deleted_at||!valid(req.params.photo))throw fail('Восстановите галерею.');
 const r=await c.query('UPDATE photos SET deleted_at=NULL WHERE gallery_id=$1 AND photo_id=$2 AND deleted_at IS NOT NULL',[g.gallery_id,req.params.photo]);
 if(!r.rowCount)throw fail('Снимок не найден.');
}));
function extension(b){if(b.length>3&&b[0]===255&&b[1]===216&&b[2]===255)return'jpg';if(b.length>8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return'png';if(b.length>12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return'webp';return null;}
router.post('/:id/upload',(req,res)=>{
 upload(req,res,async(err)=>{
  if(err||!req.files?.length||req.files.some(f=>!extension(f.buffer)))return res.status(400).json({message:'Допустимы JPG, PNG, WEBP до 10 МБ.'});
  let c,commit=false;const written=[];
  try{
   if(!valid(req.params.id))throw fail('Галерея не найдена.');
   c=await db.connect();await c.query('BEGIN');const g=await getGallery(c,req.params.id,owner(req),true);
   if(!g||g.deleted_at)throw fail('Галерея недоступна.');
   const root=path.resolve(__dirname,'../storage/uploads/gallery');await fs.mkdir(root,{recursive:true});
   for(const f of req.files){
    const name=randomUUID()+'.'+extension(f.buffer),target=path.join(root,name);
    await fs.writeFile(target,f.buffer,{flag:'wx'});written.push(target);
    await c.query('INSERT INTO photos(gallery_id,file_path) VALUES($1,$2)',[g.gallery_id,'gallery/'+name]);
   }
   commit=true;await c.query('COMMIT');res.json({ok:true});
  }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});if(!commit)await Promise.allSettled(written.map(f=>fs.unlink(f)));console.error('Ошибка галереи:',e.code,e.message,e.where);res.status(e.friendly?400:500).json({message:e.friendly?e.message:'Ошибка сохранения. Проверьте терминал.'});}
  finally{if(c)c.release();}
 });
});
router.get('/:id/photos/:photo/image',async(req,res,next)=>{
 try{
  if(!valid(req.params.id)||!valid(req.params.photo))return res.sendStatus(404);
  const {rows:[s]}=await db.query('SELECT s.file_path '+join+' JOIN photos s ON s.gallery_id=g.gallery_id WHERE g.gallery_id=$1 AND s.photo_id=$2 AND p.photographer_id=$3',[req.params.id,req.params.photo,owner(req)]);
  if(!s)return res.sendStatus(404);
  const relative=s.file_path.replace(/\\/g,'/').replace(/^\/?(?:public\/|storage\/|private\/)?uploads\//,'');
  if(path.isAbsolute(relative)||relative.includes(':')||!/\.(jpe?g|png|webp|gif)$/i.test(relative))return res.sendStatus(404);
  for(const dir of ['storage/uploads','private/uploads','public/uploads']){
   try{const root=await fs.realpath(path.resolve(__dirname,'..',dir)),target=await fs.realpath(path.resolve(root,relative));if(!target.startsWith(root+path.sep)||!(await fs.stat(target)).isFile())continue;res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');return res.sendFile(target);}catch(e){if(!['ENOENT','ENOTDIR','EACCES'].includes(e.code))throw e;}
  }
  res.sendStatus(404);
 }catch(e){next(e);}
});
module.exports=router;
