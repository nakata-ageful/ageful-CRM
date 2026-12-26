const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
const m={exports:{}}
const width=600,height=800
function grid(merged=false){
 const data=new Uint8ClampedArray(width*height*4).fill(255)
 const pixel=(x,y)=>{const j=(y*width+x)*4;data[j]=data[j+1]=data[j+2]=0}
 for(const y of [100,145,190,235,280,325,370])for(let x=30;x<=570;x++)pixel(x,y)
 for(const x of [30,230,570])for(let y=100;y<=370;y++)pixel(x,y)
 if(merged)for(let y=100;y<=370;y++)pixel(95,y)
 return {width,height,data}
}
function fakeCanvas(){
 return {width,height,getContext(){return {fillStyle:'',fillRect(){},drawImage(){},putImageData(){}}},toBlob(cb){cb(new Blob([new Uint8Array([1])]))}}
}
vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/lib/meti-certificate-ocr.ts','utf8'),{compilerOptions:{module:1,target:9}}).outputText,{
 module:m,exports:m.exports,Uint8Array,Uint8ClampedArray,Math,Set,Blob,Promise,document:{createElement:fakeCanvas},require(){return{isCertificateTitle:s=>s==='認定書タイトル'}}
})
const {certificateTableRows,readCertificateScan}=m.exports
assert.equal(certificateTableRows(grid(),1).length,6)
assert.equal(certificateTableRows(grid(true),1)[0].labelCells.length,2)
assert.equal(certificateTableRows({width,height,data:new Uint8ClampedArray(width*height*4)},1).length,0)
async function scan(replies){
 const input=fakeCanvas(),context={getImageData:()=>grid(),putImageData(){}}
 const ocr={async recognizeText(){return replies.shift()??''}}
 const items=await readCertificateScan(input,context,ocr,1,1,new AbortController().signal,()=>{})
 return JSON.parse(JSON.stringify(items))
}
;(async()=>{
 const items=await scan(['認定書タイトル','認定日','2018年7月23日','2018年7月23日','変更認定日','変更認定日','設備ID','AA12345Z67','AA12345Z67','事業者住所','合成住所甲','合成住所乙','合成住所丙','合成住所乙','合計出力','94.8kW','94.6kW','94.6','94.8'])
 const text=items.map(x=>x.text)
 assert.ok(text.includes('2018年7月23日'));assert.ok(text.includes('AA12345Z67'))
 assert.ok(!text.includes('変更認定日'));assert.ok(!text.some(t=>t.startsWith('合成住所')),'Conflicting addresses stay blank')
 assert.ok(!text.includes('94.8kW')&&!text.includes('94.6kW'),'Conflicting two-pass values stay blank')
 console.log('PASS: scanned certificate table, merged labels, absent grid, original date/ID labels, ambiguous text and conflicting numeric candidates stay blank')
})().catch(e=>{console.error(e);process.exit(1)})
