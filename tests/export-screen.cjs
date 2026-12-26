// Run locally with Playwright and Chrome. Vite operator-demo only, no credentials.
const { chromium } = require('playwright')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const output = process.argv[2] || fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'crm-csv-'))
const fixture = {
  version: 2, exported_at: '2026-12-26T00:00:00Z',
  customers: [
    {id:1, name:'テスト担当',company_name:'架空株式会社',is_corporate:true},
    {id:2, name:'架空 未連携'},
    {id:3, name:'架空 候補'},
  ],
  projects: [
    {id:11,plant_name:'架空,発電所「南」',customer_id:1,grid_id:'XX12345678',site_address:'テスト町"西"\n２番地',monitoring_pw:'MUST_NOT_EXPORT'},
    {id:12,project_name:'架空北',customer_id:1,grid_id:'YY12345678'},
    {id:13,plant_name:'架空北',customer_id:null,archived_at:'2026-10-01'},
  ],
  contracts: [
    {id:21,project_id:11,plan_weeding:'年2回', billing_method:'請求書'},
    {id:22,project_id:11,plan_weeding:'年1回', archived_at:'2026-12-01'},
    {id:23,project_id:99},
  ],
  prospects: [{id:31,ownership_project_id:11,candidate_customer_id:3},{id:32,ownership_project_id:12}],
  maintenance_responses:[{project_id:11,response_no:'R1'},{project_id:11,response_no:'R2'},{project_id:null,response_no:'R3'}],
  periodic_maintenance:[{project_id:12,content:'点検'}],
}
;(async()=>{
  fs.mkdirSync(output,{recursive:true})
  const server = await (await import('vite')).createServer({mode:'operator-demo', server:{host:'127.0.0.1',port:0,strictPort:false},
    plugins:[{name:'fixture-export',enforce:'pre',transform(code,id){
      if(id.endsWith('/src/lib/actions.ts')){
        const start=code.indexOf('export async function exportAllData()')
        assert.ok(start>0)
        return code.slice(0,start)+'export async function exportAllData(){return '+JSON.stringify(fixture)+'}'+code.slice(code.indexOf('\n}',start)+2)
      }
    }}]})
  await server.listen().catch(async e=>{await server.close();throw e})
  let browser
  try {
    browser=await chromium.launch({channel:'chrome'})
    for(const width of [1440,390]){
      const page=await browser.newPage({viewport:{width,height:width===390?844:960},acceptDownloads:true})
      const errors=[]
      page.on('pageerror',e=>errors.push(e.message))
      page.on('dialog',async d=>{errors.push(d.message());await d.dismiss()})
      await page.route('**/*',r=>r.request().url().startsWith(server.resolvedUrls.local[0])?r.continue():r.abort())
      await page.goto(server.resolvedUrls.local[0]+'full-app-demo.html#import')
      if(width===390)await page.getByLabel('メニューを開く').click()
      await page.getByRole('button',{name:'データのエクスポート'}).click()
      const panel=page.locator('.export-panel')
      await panel.waitFor({timeout:10000}).catch(async e=>{console.log(errors,(await page.locator('body').innerText()).slice(0,180));throw e})
      const button=panel.getByRole('button',{name:'CSVをダウンロード',exact:true})
      await button.waitFor()
      for(const [id,label] of Object.entries({projects:'発電所',combined:'発電所・顧客・契約',customers:'顧客',contracts:'契約',prospects:'見込み',maintenance:'保守対応',periodic:'定期保守'})){
        if(id!=='projects')await panel.getByRole('button',{name:label,exact:true}).click()
        assert.equal(await panel.getByRole('button',{name:label,exact:true}).getAttribute('aria-pressed'),'true')
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        if(id==='projects'||id==='combined')await page.screenshot({path:path.join(output,id+width+'.png'),animations:"disabled",fullPage:true})
        const [dl]=await Promise.all([page.waitForEvent('download',{timeout:5000}),button.click()])
        await dl.saveAs(path.join(output,id+width+'.csv'))
      }
      await panel.locator('.export-fields summary').click()
      await panel.getByPlaceholder(/項目名で検索/).fill('設備ID')
      await panel.getByLabel('設備ID',{exact:true}).uncheck()
      const [filtered]=await Promise.all([page.waitForEvent('download'),button.click()])
      assert.ok(!fs.readFileSync(await filtered.path(),'utf8').includes('XX12345678'))
      await panel.locator('select').selectOption('json')
      assert.ok(await panel.getByRole('button',{name:'JSONをダウンロード'}).isDisabled())
      await panel.getByPlaceholder(/項目名で検索/).fill('設備ID')
      await panel.getByLabel('発電所の表示中の列をすべて選択').check()
      const [dl]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'JSONをダウンロード'}).click()])
      assert.deepEqual(JSON.parse(fs.readFileSync(await dl.path(),'utf8')).projects,[{grid_id:'XX12345678'},{grid_id:'YY12345678'},{}])
      assert.deepEqual(errors,[])
      console.log(width,'PASS',output)
      await page.close()
    }
  } finally {await browser?.close();await server.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
