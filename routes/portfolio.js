const express = require('express');
const db = require('../db');
const path = require('path');
const fs = require('fs/promises');
const multer = require('multer');
const { randomUUID } = require('crypto');
const upload = multer({storage: multer.memoryStorage(),limits:{fileSize:10*1024*1024,files:5,fields:0,parts:6}}).array('photos',5);
const router = express.Router();
const publicRouter = express.Router();
const idOk = x => /^\d{1,10}$/.test(String(x)) && Number(x)>0 && Number(x)<=2147483647;
const clean = x => typeof x === 'string' ? x.trim() : '';
const fail = (message) => Object.assign(new Error(message), { userMessage: true });
const owner = req => req.session.user.id;
const base = `SELECT p.*, f.first_name, f.last_name FROM portfolios p JOIN photographers f USING (photographer_id)`;
const photosQuery = `SELECT photo_id, is_portfolio_cover, portfolio_position FROM photos WHERE portfolio_id=$1 AND publication_allowed IS TRUE AND deleted_at IS NULL ORDER BY portfolio_position, photo_id`;
const categoriesQuery = `SELECT name, description, duration_hours, price FROM categories WHERE photographer_id=$1 ORDER BY name`;
const privatePhotos = `FROM photos s JOIN galleries g ON g.gallery_id=s.gallery_id JOIN orders o ON o.order_id=g.order_id JOIN portfolios p ON p.portfolio_id=o.portfolio_id`;
function flash(req,res,type,message,url='/portfolio/edit') {
    req.session.portfolioFlash={type,message}; return res.redirect(url);
}
function missing(res) { return res.status(404).render('message-v2',{title:'Портфолио не найдено',message:'Страница недоступна.',backUrl:'/'}); }
async function load(req,res,next,editing) {
    try {
        const {rows:[portfolio]}=await db.query(base+' WHERE p.photographer_id=$1',[owner(req)]);
        const flash=req.session.portfolioFlash || null; delete req.session.portfolioFlash;
        if (!portfolio) return res.render('portfolio',{active:'portfolio',portfolio:null,photos:[],categories:[],flash});
        const [{rows:photos},{rows:categories}]=await Promise.all([db.query(photosQuery,[portfolio.portfolio_id]),db.query(categoriesQuery,[owner(req)])]);
        let available=[];
        if(editing) ({rows:available}=await db.query(`SELECT s.photo_id,g.name AS gallery_name ${privatePhotos} WHERE p.photographer_id=$1 AND s.publication_allowed IS TRUE AND s.deleted_at IS NULL AND s.portfolio_id IS NULL ORDER BY g.name,s.photo_id`,[owner(req)]));
        res.render(editing?'portfolio-edit':'portfolio',{active:'portfolio',portfolio,photos,categories,available,flash});
    } catch(e){next(e);}
}
router.get('/',(req,res,next)=>load(req,res,next,false));
router.get('/edit',(req,res,next)=>load(req,res,next,true));
router.post('/create',async(req,res,next)=>{
    const name=clean(req.body.name);
    if(!name || name.length>150) return flash(req,res,'error','Укажите название до 150 символов.','/portfolio');
    try {
        await db.query("INSERT INTO portfolios(photographer_id,name,description,status) VALUES($1,$2,'','draft') ON CONFLICT (photographer_id) DO NOTHING",[owner(req),name]);
        res.redirect('/portfolio/edit');
    }catch(e){next(e);}
});
async function modify(req,res,next,fn){
    let client;
    try {
        client=await db.connect(); await client.query('BEGIN');
        const {rows:[p]}=await client.query('SELECT portfolio_id FROM portfolios WHERE photographer_id=$1 FOR UPDATE',[owner(req)]);
        if(!p) throw fail('Сначала создайте портфолио.');
        await fn(client,p.portfolio_id); await client.query('COMMIT');
        return flash(req,res,'success','Изменения сохранены.');
    }catch(e){
        if(client) await client.query('ROLLBACK').catch(()=>{});
        if(e.userMessage) return flash(req,res,'error',e.message);
        next(e);
    }finally{if(client)client.release();}
}
function photoExtension(b) {
    if(b.length>3 && b[0]===255 && b[1]===216 && b[2]===255) return 'jpg';
    if(b.length>8 && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
    if(b.length>12 && b.toString('ascii',0,4)==='RIFF' && b.toString('ascii',8,12)==='WEBP') return 'webp';
    return null;
}
router.post('/upload',(req,res,next)=>{
    upload(req,res,async(err)=>{
        if(err) return res.status(400).json({message:'Выберите не более 5 файлов, каждый до 10 МБ.'});
        const files=req.files || [];
        if(!files.length || files.some(f=>!photoExtension(f.buffer))) return res.status(400).json({message:'Выберите фотографии JPG, PNG или WEBP.'});
        let c,commitStarted=false;
        const written=[];
        try{
            c=await db.connect(); await c.query('BEGIN');
            const {rows:[p]}=await c.query('SELECT portfolio_id FROM portfolios WHERE photographer_id=$1 FOR UPDATE',[owner(req)]);
            if(!p) throw fail('Сначала создайте портфолио.');
            const root=path.resolve(__dirname,'../storage/uploads/portfolio');
            await fs.mkdir(root,{recursive:true});
            for(const f of files){
                const name=randomUUID()+'.'+photoExtension(f.buffer);
                const target=path.join(root,name);
                await fs.writeFile(target,f.buffer,{flag:'wx'}); written.push(target);
                await c.query(`INSERT INTO photos(gallery_id,portfolio_id,file_path,is_gallery_cover,is_portfolio_cover,publication_allowed,portfolio_position)
                    VALUES(NULL,$1,$2,false,false,true,(SELECT COALESCE(MAX(portfolio_position),0)+1 FROM photos WHERE portfolio_id=$1))`,[p.portfolio_id,'portfolio/'+name]);
            }
            commitStarted=true;
            await c.query('COMMIT');
            req.session.portfolioFlash={type:'success',message:'Фотографии загружены.'};
            res.json({ok:true});
        }catch(e){
            if(c) await c.query('ROLLBACK').catch(()=>{});
            if(!commitStarted) await Promise.allSettled(written.map(f=>fs.unlink(f)));
            console.error('Ошибка загрузки портфолио:',e.code||e.name);
            res.status(e.userMessage?400:500).json({message:e.userMessage?e.message:'Не удалось сохранить снимки. Проверьте настройки БД и терминал сервера.'});
        }finally{if(c)c.release();}
    });
});
router.post('/details',(req,res,next)=>modify(req,res,next,async(c,p)=>{
    const name=clean(req.body.name),description=clean(req.body.description);
    if(!name || name.length>150 || description.length>10000) throw fail('Проверьте название и описание.');
    await c.query('UPDATE portfolios SET name=$1,description=$2 WHERE portfolio_id=$3',[name,description,p]);
}));
router.post('/status',(req,res,next)=>modify(req,res,next,async(c,p)=>{
    if(!['draft','published'].includes(req.body.status)) throw fail('Неверный статус.');
    await c.query('UPDATE portfolios SET status=$1 WHERE portfolio_id=$2',[req.body.status,p]);
}));
router.post('/add',(req,res,next)=>modify(req,res,next,async(c,p)=>{
    const photo=req.body.photoId;
    if(!idOk(photo)) throw fail('Выберите снимок.');
    const {rows}=await c.query(`SELECT s.photo_id ${privatePhotos} WHERE s.photo_id=$1 AND p.photographer_id=$2 AND s.publication_allowed IS TRUE AND s.deleted_at IS NULL AND s.portfolio_id IS NULL FOR UPDATE OF s`,[photo,owner(req)]);
    if(!rows.length) throw fail('Снимок недоступен для публикации.');
    await c.query('UPDATE photos SET portfolio_id=$1,portfolio_position=(SELECT COALESCE(MAX(portfolio_position),0)+1 FROM photos WHERE portfolio_id=$1) WHERE photo_id=$2',[p,photo]);
}));
router.post('/photos/:id/remove',(req,res,next)=>modify(req,res,next,async(c,p)=>{
    if(!idOk(req.params.id)) throw fail('Некорректный снимок.');
    const result=await c.query('UPDATE photos SET portfolio_id=CASE WHEN gallery_id IS NULL THEN portfolio_id ELSE NULL END, portfolio_position=CASE WHEN gallery_id IS NULL THEN portfolio_position ELSE NULL END, is_portfolio_cover=false, deleted_at=CASE WHEN gallery_id IS NULL THEN NOW() ELSE deleted_at END WHERE photo_id=$1 AND portfolio_id=$2 AND deleted_at IS NULL',[req.params.id,p]);
    if(!result.rowCount) throw fail('Снимок не найден.');
}));
router.post('/photos/:id/cover',(req,res,next)=>modify(req,res,next,async(c,p)=>{
    if(!idOk(req.params.id)) throw fail('Некорректный снимок.');
    const {rows}=await c.query('SELECT photo_id FROM photos WHERE photo_id=$1 AND portfolio_id=$2 AND publication_allowed IS TRUE AND deleted_at IS NULL FOR UPDATE',[req.params.id,p]);
    if(!rows.length) throw fail('Снимок недоступен.');
    await c.query('UPDATE photos SET is_portfolio_cover=false WHERE portfolio_id=$1 AND is_portfolio_cover IS TRUE',[p]);
    await c.query('UPDATE photos SET is_portfolio_cover=true WHERE photo_id=$1 AND portfolio_id=$2',[req.params.id,p]);
}));
router.post('/sort',(req,res,next)=>modify(req,res,next,async(c,p)=>{
    const ids=clean(req.body.photoIds).split(',').filter(Boolean);
    if(ids.some(x=>!idOk(x)) || new Set(ids.map(Number)).size!==ids.length) throw fail('Неверный порядок.');
    const {rows}=await c.query(photosQuery,[p]);
    if(rows.length!==ids.length || rows.some(r=>!ids.map(Number).includes(Number(r.photo_id)))) throw fail('Список снимков изменился. Обновите страницу.');
    await c.query('UPDATE photos s SET portfolio_position=z.pos FROM unnest($1::int[],$2::int[]) AS z(id,pos) WHERE s.photo_id=z.id AND s.portfolio_id=$3',[ids,rows.map(r=>r.portfolio_position),p]);
}));
async function image(res,file){
    if(typeof file!=='string') return res.sendStatus(404);
    const relative=file.replace(/\\/g,'/').replace(/^\/?(?:public\/|storage\/|private\/)?uploads\//,'');
    if(!relative || path.isAbsolute(relative) || relative.includes(':') || !/\.(jpe?g|png|webp|gif)$/i.test(relative)) return res.sendStatus(404);
    for(const dir of ['storage/uploads','private/uploads','public/uploads']){
        try {
            const root=await fs.realpath(path.resolve(__dirname,'..',dir));
            const target=await fs.realpath(path.resolve(root,relative));
            if(!target.startsWith(root+path.sep) || !(await fs.stat(target)).isFile()) continue;
            res.set('Cache-Control','no-store'); res.set('X-Content-Type-Options','nosniff'); return res.sendFile(target);
        }catch(e){if(!['ENOENT','ENOTDIR','EACCES'].includes(e.code)) throw e;}
    }
    return res.sendStatus(404);
}
router.get('/photos/:id/image',async(req,res,next)=>{
    if(!idOk(req.params.id))return res.sendStatus(404);
    try{
        const {rows:[s]}=await db.query(`SELECT s.file_path FROM photos s LEFT JOIN galleries g ON g.gallery_id=s.gallery_id LEFT JOIN orders o ON o.order_id=g.order_id JOIN portfolios p ON p.portfolio_id=COALESCE(o.portfolio_id,s.portfolio_id) WHERE s.photo_id=$1 AND p.photographer_id=$2 AND s.publication_allowed IS TRUE AND s.deleted_at IS NULL`,[req.params.id,owner(req)]);
        if(!s)return res.sendStatus(404); await image(res,s.file_path);
    }catch(e){next(e);}
});
publicRouter.get('/:id',async(req,res,next)=>{
    if(!idOk(req.params.id))return missing(res);
    try{
        const {rows:[portfolio]}=await db.query(base+" WHERE p.portfolio_id=$1 AND p.status='published'",[req.params.id]);
        if(!portfolio)return missing(res);
        const [{rows:photos},{rows:categories}]=await Promise.all([db.query(photosQuery,[portfolio.portfolio_id]),db.query(categoriesQuery,[portfolio.photographer_id])]);
        res.set('Cache-Control','no-store'); res.render('portfolio-public',{portfolio,photos,categories});
    }catch(e){next(e);}
});
publicRouter.get('/:id/photos/:photoId',async(req,res,next)=>{
    if(!idOk(req.params.id)||!idOk(req.params.photoId))return res.sendStatus(404);
    try{
        const {rows:[s]}=await db.query("SELECT s.file_path FROM photos s JOIN portfolios p USING(portfolio_id) WHERE p.portfolio_id=$1 AND s.photo_id=$2 AND p.status='published' AND s.publication_allowed IS TRUE AND s.deleted_at IS NULL",[req.params.id,req.params.photoId]);
        if(!s)return res.sendStatus(404); await image(res,s.file_path);
    }catch(e){next(e);}
});
module.exports={router,publicRouter};
