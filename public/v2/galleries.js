'use strict';
const dialog=document.getElementById('gallery-create');
if(dialog){document.getElementById('open-gallery-create').addEventListener('click',()=>dialog.showModal());document.getElementById('close-gallery-create').addEventListener('click',()=>dialog.close());}
const form=document.getElementById('gallery-upload');
if(form){
 const picker=form.elements.photos,button=form.querySelector('button'),feedback=document.getElementById('gallery-feedback'),progress=document.getElementById('gallery-progress');
 let done=0;
 picker.addEventListener('change',()=>{done=0;progress.hidden=true;feedback.textContent='';});
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(button.disabled)return;
  const files=[...picker.files];if(!files.length)return;
  if(files.some(f=>f.size>10*1024*1024)){feedback.textContent='Каждый файл должен быть до 10 МБ.';return;}
  picker.disabled=button.disabled=true;progress.hidden=false;progress.max=files.length;progress.value=done;
  try{
   while(done<files.length){
    const batch=files.slice(done,done+5),body=new FormData();batch.forEach(f=>body.append('photos',f));
    feedback.textContent='Загружено '+done+' из '+files.length;
    const r=await fetch(form.action,{method:'POST',headers:{'x-csrf-token':document.querySelector('meta[name="csrf-token"]').content},body});
    const data=await r.json();if(!r.ok||!data.ok)throw new Error(data.message||'Ошибка загрузки.');
    done+=batch.length;progress.value=done;
   }
   location.reload();
  }catch(e){feedback.textContent='Загружено '+done+' из '+files.length+'. '+e.message;picker.disabled=button.disabled=false;}
 });
}

// Ссылка создаётся сразу при открытии страницы, независимо от буфера обмена.
const shareLink=document.getElementById('client-gallery-link');
const copyLink=document.getElementById('copy-gallery-link');
const linkFeedback=document.getElementById('gallery-link-feedback');
if(shareLink&&copyLink&&linkFeedback){
 shareLink.value=new URL(shareLink.value,window.location.origin).href;
 copyLink.addEventListener('click',async()=>{
  shareLink.focus();shareLink.select();shareLink.setSelectionRange(0,shareLink.value.length);
  try{
   if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(shareLink.value);linkFeedback.textContent='Ссылка скопирована!';return;}
  }catch(e){}
  try{if(document.execCommand('copy')){linkFeedback.textContent='Ссылка скопирована!';return;}}catch(e){}
  linkFeedback.textContent='Ссылка выделена. Нажмите Ctrl+C, чтобы скопировать.';
 });
}
