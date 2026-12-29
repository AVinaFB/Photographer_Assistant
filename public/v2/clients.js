'use strict';
const category=document.getElementById('order-category');
if(category)category.addEventListener('change',()=>{const o=category.selectedOptions[0];if(o?.dataset.hours){document.getElementById('order-hours').value=o.dataset.hours;document.getElementById('order-price').value=o.dataset.price;}});
const galleryName=document.getElementById('new-gallery-name');
const orderStatus=document.getElementById('new-order-status');
if(galleryName&&orderStatus){
 let manual=orderStatus.value;
 const sync=()=>{
  const automatic=!!galleryName.value.trim();
  if(automatic&&!orderStatus.disabled){manual=orderStatus.value;orderStatus.value='in_progress';orderStatus.disabled=true;}
  if(!automatic&&orderStatus.disabled){orderStatus.disabled=false;orderStatus.value=manual;}
 };
 galleryName.addEventListener('input',sync);sync();
}
