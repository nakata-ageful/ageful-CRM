import {isCertificateTitle,type CertificateText} from './meti-certificate'
import type {createPowerOcr} from './power-contract-ocr'
import type {PowerCell} from './power-contract-table'

type Row={labelCells:PowerCell[];valueCell:PowerCell}
type Band={start:number;end:number}

function bands(values:number[],gap:number):Band[]{
  const result:Band[]=[]
  for(const value of values){
    const last=result.at(-1)
    if(last&&value<=last.end+gap)last.end=value
    else result.push({start:value,end:value})
  }
  return result
}

/** Detect the actual table rules. The certificate can have merged cells
 * (including the solar-panel group). A missing table or ambiguous geometry
 * produces no proposed fields. No fixed page or row numbers are used. */
export function certificateTableRows(image:ImageData,scale:number):Row[]{
  const {width,height,data}=image
  if(width*height>5000000)return []
  const dark=new Uint8Array(width*height)
  const horizontal:number[]=[],vertical:number[]=[]
  for(let y=0;y<height;y++){
    let run=0,longest=0
    for(let x=0;x<width;x++){
      const i=y*width+x,j=i*4
      dark[i]=data[j+3]>128&&Math.min(data[j],data[j+1],data[j+2])<135?1:0
      run=dark[i]?run+1:0
      longest=Math.max(longest,run)
    }
    if(longest>width*.35)horizontal.push(y)
  }
  for(let x=0;x<width;x++){
    let run=0,longest=0
    for(let y=0;y<height;y++){
      run=dark[y*width+x]?run+1:0
      longest=Math.max(longest,run)
    }
    if(longest>height*.08)vertical.push(x)
  }
  const ys=bands(horizontal,2),xs=bands(vertical,Math.max(3,Math.ceil(2*scale)))
  if(ys.length<5||ys.length>40||xs.length<3||xs.length>4)return []
  const left=xs[0],separator=xs[xs.length-2],right=xs[xs.length-1]
  if(separator.start-left.end<100*scale||right.start-separator.end<100*scale)return []
  const inset=Math.max(3,Math.ceil(2*scale))
  const rows:Row[]=[]
  for(let i=0;i<ys.length-1;i++){
    const top=ys[i].end+1+inset,bottom=ys[i+1].start-inset
    if(bottom-top<10*scale||bottom-top>60*scale)continue
    const valueCell={left:separator.end+inset,top,width:right.start-separator.end-2*inset,height:bottom-top}
    const cell=(start:Band):PowerCell=>({left:start.end+inset,top,width:separator.start-start.end-2*inset,height:bottom-top})
    const labelCells=[cell(left)]
    if(xs.length===4&&xs[1].end-left.end>25*scale&&separator.start-xs[1].end>50*scale)labelCells.unshift(cell(xs[1]))
    rows.push({labelCells,valueCell})
  }
  return rows
}

const compact=(s:string)=>s.normalize('NFKC').replace(/\s/g,'')
const labelNames=['認定日','設備ID','事業者名','事業者住所','発電設備の設置場所','製造事業者名','製造事業者','型式番号','枚数','合計出力']
function readLabel(s:string):string|undefined{
  const name=compact(s)
  if(name==='設備1D'||name==='設備lD')return '設備ID'
  return labelNames.find(label=>label===name)
}

const toBytes=async(canvas:HTMLCanvasElement)=>new Uint8Array(await (await new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('画像を読み取れませんでした。')),'image/png'))).arrayBuffer())

export async function readCertificateScan(canvas:HTMLCanvasElement,context:CanvasRenderingContext2D,ocr:Pick<ReturnType<typeof createPowerOcr>,'recognizeText'>,page:number,scale:number,signal:AbortSignal,onProgress:(s:string)=>void):Promise<CertificateText[]>{
  const original=await toBytes(canvas)
  const title=await ocr.recognizeText(original,'11')
  const items:CertificateText[]=isCertificateTitle(title)?[{text:title,x:0,y:canvas.height/scale,width:400,page}]:[]
  const pixels=context.getImageData(0,0,canvas.width,canvas.height)
  const rows=certificateTableRows(pixels,scale)
  if(!rows.length)return items
  // Suppress light gray copy watermarks while preserving dark text. The original
  // PDF remains available in the comparison view for verification.
  for(let i=0;i<pixels.data.length;i+=4){
    const color=Math.min(pixels.data[i],pixels.data[i+1],pixels.data[i+2])<145?0:255
    pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=color
  }
  const cleaned=document.createElement('canvas')
  cleaned.width=canvas.width;cleaned.height=canvas.height
  const cleanContext=cleaned.getContext('2d')
  if(!cleanContext)throw Error('このブラウザーでは画像を読み取れません。')
  cleanContext.putImageData(pixels,0,0)
  async function crop(source:HTMLCanvasElement,cell:PowerCell){
    const target=document.createElement('canvas'),margin=12
    target.width=cell.width+margin*2;target.height=cell.height+margin*2
    try{
      const ctx=target.getContext('2d');if(!ctx)throw Error('画像を読み取れませんでした。')
      ctx.fillStyle='#fff';ctx.fillRect(0,0,target.width,target.height)
      ctx.drawImage(source,cell.left,cell.top,cell.width,cell.height,margin,margin,cell.width,cell.height)
      return await toBytes(target)
    }finally{target.width=0;target.height=0}
  }
  const cellText=async(source:HTMLCanvasElement,cell:PowerCell,mode:'6'|'7',whitelist='',language:'jpn'|'eng'='jpn')=>compact(await ocr.recognizeText(await crop(source,cell),mode,undefined,whitelist,language))
  const normalizeValue=(label:string,text:string)=>{
    if(label==='認定日')return /^\d{4}年\d{1,2}月\d{1,2}日$/.test(text)?text:''
    if(label==='設備ID')return /^(?:[A-Z]{2}\d{5}|[A-Z]\d{6})[A-Z]\d{2}$/.test(text)?text:''
    if(label==='枚数'){const m=text.match(/^(\d+)[枚校]?$/);return m?m[1]+'枚':''}
    if(label==='合計出力'){const m=text.match(/^(\d+(?:\.\d+)?)(?:kW)?$/i);return m?m[1]+'kW':''}
    if(label==='型式番号')return text.replace(/(?<=[A-Z0-9])[ー−‐](?=[A-Z0-9])/g,'-')
    return text
  }
  const agreed=(values:string[])=>{
    const candidates=[...new Set(values.filter(value=>value&&values.filter(v=>v===value).length>=2))]
    return candidates.length===1?candidates[0]:''
  }

  onProgress(`${page}ページ目の認定書の表を確認中…`)
  try{
    for(const row of rows){
      if(signal.aborted)throw Error('PDFの読み込みを中止しました。')
      let label:string|undefined
      for(const cell of row.labelCells){
        label=readLabel(await cellText(cleaned,cell,'7'))??readLabel(await cellText(canvas,cell,'7'))
        if(label)break
      }
      if(!label)continue
      const mode=row.valueCell.height>25*scale?'6':'7'
      const source=await cellText(cleaned,row.valueCell,mode)
      const raw=await cellText(canvas,row.valueCell,mode)
      const values=[source,raw].map(text=>normalizeValue(label!,text))
      // Critical fields require agreement between independent image passes.
      // Latin models can read printed identifiers and numerals more accurately;
      // try a third pass when the Japanese passes disagree.
      if(!agreed(values)){
        let alternative=''
        if(label==='設備ID'||label==='型式番号'||label==='枚数'||label==='合計出力'){
          const chars=label==='設備ID'?'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789':label==='枚数'?'0123456789':label==='合計出力'?'0123456789.kW':'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.()/'
          alternative=await cellText(cleaned,row.valueCell,'7',chars,'eng')
          const second=await cellText(canvas,row.valueCell,'7',chars,'eng')
          values.push(normalizeValue(label,alternative),normalizeValue(label,second))
        }else{
          alternative=await cellText(cleaned,row.valueCell,'6')
          values.push(normalizeValue(label,alternative))
        }
      }
      if(label==='認定日'&&!agreed(values)){
        // The first date in a ruled cell is commonly left aligned; a tighter
        // crop avoids the adjacent copy watermark. Require a matching full-cell
        // reading before accepting the result.
        const dateCell={...row.valueCell,width:Math.ceil(row.valueCell.width*.6)}
        const date=normalizeValue(label,await cellText(canvas,dateCell,'7'))
        if(date&&values.includes(date))values.push(date)
      }
      // Names and addresses are sensitive to even a single mistaken character.
      // Require a third matching reading; an inconsistency leaves the field
      // available for manual entry from the original.
      const strictText=label==='事業者名'||label==='事業者住所'||label==='発電設備の設置場所'
      if(strictText)values.push(normalizeValue(label,await cellText(canvas,row.valueCell,'6')))
      const value=strictText?(values[0]&&values.every(v=>v===values[0])?values[0]:''):agreed(values)
      const y=(canvas.height-row.valueCell.top)/scale
      items.push({text:label,x:50,y,width:65,page})
      if(value)items.push({text:value,x:220,y,width:200,page})
    }
  }finally{cleaned.width=0;cleaned.height=0}
  return items
}
