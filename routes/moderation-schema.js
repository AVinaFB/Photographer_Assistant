// Поддерживаются только известные варианты имён столбцов; неизвестная структура не изменяется.
async function complaintColumns(db){
 const {rows}=await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='complaints'");
 const names=new Set(rows.map(r=>r.column_name));
 const pick=(...c)=>c.find(x=>names.has(x));
 const result={id:pick('complaint_id'),title:pick('title','name','subject','complaint_title'),description:pick('description','complaint_text','text'),admin:pick('administrator_id','admin_id'),created:pick('created_at','submitted_at'),photographer:names.has('photographer_id')};
 if(!result.id||!result.title||!result.description||!result.admin||!names.has('client_id')||!names.has('portfolio_id')||!names.has('status'))throw Object.assign(new Error('Проверьте структуру complaints'),{code:'SCHEMA_COMPLAINTS'});
 return result;
}
module.exports={complaintColumns};
