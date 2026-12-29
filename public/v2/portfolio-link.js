const field=document.getElementById('portfolio-public-link');
const button=document.getElementById('portfolio-copy-link');
const result=document.getElementById('portfolio-copy-result');
if(field&&button&&result){
 field.value=new URL(field.dataset.path,window.location.origin).href;
 button.addEventListener('click',async()=>{
  try{if(!navigator.clipboard)throw Error();await navigator.clipboard.writeText(field.value);result.textContent='Ссылка скопирована.';}
  catch(e){field.focus();field.select();result.textContent=document.execCommand('copy')?'Ссылка скопирована.':'Скопируйте выделенную ссылку вручную.';}
 });
}
