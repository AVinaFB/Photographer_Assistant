const fs=require('fs/promises');
const {Readable}=require('stream');
const {pipeline}=require('stream/promises');
const table=Array.from({length:256},(_,i)=>{for(let n=0;n<8;n++)i=(i&1)?(0xedb88320^(i>>>1)):(i>>>1);return i>>>0;});
function crc32(b){let c=0xffffffff;for(const v of b)c=table[(c^v)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
async function* zip(entries){
 const central=[];let offset=0;
 for(const e of entries){
  const data=await fs.readFile(e.file),name=Buffer.from(e.name),crc=crc32(data);
  const l=Buffer.alloc(30);l.writeUInt32LE(0x04034b50,0);l.writeUInt16LE(20,4);l.writeUInt16LE(0x800,6);l.writeUInt16LE(33,12);l.writeUInt32LE(crc,14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(data.length,22);l.writeUInt16LE(name.length,26);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x800,8);c.writeUInt16LE(33,14);c.writeUInt32LE(crc,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
  central.push(c,name);offset+=l.length+name.length+data.length;yield l;yield name;yield data;
 }
 const size=central.reduce((n,b)=>n+b.length,0);for(const b of central)yield b;
 const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(size,12);end.writeUInt32LE(offset,16);yield end;
}
async function sendZip(res,entries,name){
 if(entries.length>65535)throw Error('Слишком много файлов');
 let size=0;for(const e of entries){size+=(await fs.stat(e.file)).size+200;if(size>0xffffffff-100000)throw Error('Архив больше 4 ГБ');}
 res.set('Cache-Control','no-store');res.attachment(name);await pipeline(Readable.from(zip(entries)),res);
}
module.exports={sendZip,zip};
