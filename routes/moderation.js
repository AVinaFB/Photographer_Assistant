const express=require('express');
const db=require('../db');
const {complaintColumns}=require('./moderation-schema');
const router=express.Router();
const id=x=>/^\d{1,10}$/.test(String(x))&&Number(x)>0&&Number(x)<=2147483647;
const statuses=['new','in_progress','resolved','rejected'];
const notice=(req,res,message,url='/admin')=>{req.session.adminFlash=message;res.redirect(url);};
function take(req){const x=req.session.adminFlash||'';delete req.session.adminFlash;return x;}
router.get('/',async(req,res,next)=>{
 try{
  const status=statuses.includes(req.query.status)?req.query.status:'all';
  const cols=await complaintColumns(db);
  const {rows:complaints}=await db.query(`SELECT c.${cols.id} AS complaint_id,c.${cols.title} AS title,c.${cols.description} AS description,c.status,c.portfolio_id,c.${cols.admin} AS assigned_admin,${cols.created?'c.'+cols.created:'NULL'} AS created_at,p.name AS portfolio_name,u.first_name,u.last_name,u.email AS client_email,f.first_name AS photographer_first_name,f.last_name AS photographer_last_name FROM complaints c JOIN portfolios p USING(portfolio_id) JOIN clients u USING(client_id) JOIN photographers f ON f.photographer_id=p.photographer_id WHERE ($1='all' OR c.status::text=$1) ORDER BY c.${cols.id} DESC`,[status]);
  res.set('Cache-Control','no-store');res.render('admin-v2',{complaints,status,flash:take(req),schemaError:false});
 }catch(e){if(e.code==='SCHEMA_COMPLAINTS')return res.render('admin-v2',{complaints:[],status:'all',flash:'Необходимо уточнить поля таблицы complaints.',schemaError:true});next(e);}
});
router.get('/complaints/:id',async(req,res,next)=>{
 try{if(!id(req.params.id))return res.sendStatus(404);const cols=await complaintColumns(db);
 const {rows:[c]}=await db.query(`SELECT c.${cols.id} AS complaint_id,c.${cols.title} AS title,c.${cols.description} AS description,c.status,c.portfolio_id,c.${cols.admin} AS assigned_admin,p.name AS portfolio_name,p.status AS portfolio_status,u.first_name,u.last_name,u.email AS client_email,f.first_name AS photographer_first_name,f.last_name AS photographer_last_name FROM complaints c JOIN portfolios p USING(portfolio_id) JOIN clients u USING(client_id) JOIN photographers f ON f.photographer_id=p.photographer_id WHERE c.${cols.id}=$1`,[req.params.id]);
 if(!c)return res.sendStatus(404);
 const {rows:photos}=await db.query("SELECT photo_id FROM photos s JOIN portfolios p USING(portfolio_id) WHERE s.portfolio_id=$1 AND p.status='published' AND s.publication_allowed IS TRUE AND s.deleted_at IS NULL ORDER BY portfolio_position",[c.portfolio_id]);
 res.set('Cache-Control','no-store');res.render('admin-complaint',{c,photos,flash:take(req)});
 }catch(e){next(e);}
});
router.post('/complaints/:id/status',async(req,res,next)=>{
 try{if(!id(req.params.id)||!['in_progress','resolved','rejected'].includes(req.body.status))return res.sendStatus(400);
 const cols=await complaintColumns(db);
 const r=await db.query(`UPDATE complaints SET status=$1::complaint_status,${cols.admin}=$2 WHERE ${cols.id}=$3 AND (${cols.admin} IS NULL OR ${cols.admin}=$2) AND ((status='new' AND $1::complaint_status='in_progress') OR (status='in_progress' AND $1::complaint_status IN ('resolved','rejected')))`,[req.body.status,req.session.user.id,req.params.id]);
 notice(req,res,r.rowCount?'Решение сохранено.':'Жалоба уже рассмотрена или назначена другому администратору.','/admin/complaints/'+req.params.id);
 }catch(e){console.error('Ошибка статуса жалобы (v3):',e.code,e.message,e.detail);return notice(req,res,'Не удалось изменить статус. Код: '+(e.code||e.name),'/admin/complaints/'+req.params.id);}
});
router.post('/complaints/:id/photos/:photo/remove',async(req,res,next)=>{
 let c;
 try{if(!id(req.params.id)||!id(req.params.photo))return res.sendStatus(400);
 const cols=await complaintColumns(db);c=await db.connect();await c.query('BEGIN');
 const {rows:[r]}=await c.query(`SELECT portfolio_id FROM complaints WHERE ${cols.id}=$1 AND ${cols.admin}=$2 AND status='in_progress' FOR UPDATE`,[req.params.id,req.session.user.id]);
 if(!r){await c.query('ROLLBACK');return notice(req,res,'Сначала возьмите жалобу в работу.','/admin/complaints/'+req.params.id);}
 await c.query('SELECT portfolio_id FROM portfolios WHERE portfolio_id=$1 FOR UPDATE',[r.portfolio_id]);
 // Снимок из галереи остаётся доступен клиенту; отдельный снимок
 // портфолио удаляется логически. Разрешение клиента не переписываем.
 const {rows:[photo]}=await c.query('SELECT photo_id,gallery_id FROM photos WHERE photo_id=$1 AND portfolio_id=$2 AND deleted_at IS NULL AND publication_allowed IS TRUE FOR UPDATE',[req.params.photo,r.portfolio_id]);
 let result={rowCount:0};
 if(photo){
  if(photo.gallery_id===null){
   result=await c.query('UPDATE photos SET portfolio_id=NULL,portfolio_position=NULL,is_gallery_cover=false,is_portfolio_cover=false,deleted_at=CURRENT_TIMESTAMP WHERE photo_id=$1 AND portfolio_id=$2',[photo.photo_id,r.portfolio_id]);
  }else{
   result=await c.query('UPDATE photos SET portfolio_id=NULL,portfolio_position=NULL,is_portfolio_cover=false WHERE photo_id=$1 AND portfolio_id=$2',[photo.photo_id,r.portfolio_id]);
  }
 }
 await c.query('COMMIT');notice(req,res,result.rowCount?'Снимок снят с публикации. Исходные файлы сохранены.':'Снимок недоступен.','/admin/complaints/'+req.params.id);
 }catch(e){if(c)await c.query('ROLLBACK').catch(()=>{});console.error('Ошибка модерации снимка (v3):',e.code,e.message,e.detail,e.constraint,e.where);return notice(req,res,'Не удалось снять снимок с публикации. Изменения отменены. Код ошибки: '+(e.code||e.name)+'. Подробности в консоли сервера.','/admin/complaints/'+req.params.id);}finally{if(c)c.release();}
});
module.exports={router};
