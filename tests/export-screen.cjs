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
    {id:21,annual_maintenance_inc:55000,project_id:11,plan_weeding:'年2回', billing_method:'請求書'},
    {id:22,annual_maintenance_inc:99999,project_id:11,plan_weeding:'年1回', archived_at:'2026-12-01'},
    {id:23,project_id:99},
  ],
  billing_units:[1,2].map(id=>({id,project_id:11,contract_id:21,recipient_customer_id:3,collection_method:'invoice',
    service_year:2026,round_number:id,service_month:null,scheduled_date:'2026-03-01',issued_on:null,received_on:null,
    payment_due_on:null,revision:0,lifecycle:'planned',planned_amount:55000*id,frozen_amount:null,frozen_at:null,frozen_line_items:null})),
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
      const groups = panel.locator('.export-targets').getByRole('checkbox')
      const labels = await panel.locator('.export-targets label').allTextContents()
      assert.equal(labels.length,8)
      assert.equal(await page.locator(".export-tools").getByText(/各回の請求CSV|金額確認CSV/).count(),0)
      for(const box of await groups.all()) await box.uncheck()
      assert.ok(await button.isDisabled())
      for(const [id,wanted] of Object.entries({
        projects:['発電所','顧客'], combined:['発電所','顧客','契約'], customers:['顧客'], contracts:['契約'],
        prospects:['発電所','顧客','見込み'],maintenance:['発電所','保守対応'],billing:['発電所','顧客','契約','請求'],
        amounts:["金額確認"], all:labels,units:["請求"],periodic:['発電所','定期保守'],
      })){
        for(const [i,label] of labels.entries()) await groups.nth(i).setChecked(wanted.includes(label))
        if(id==='units'){
          await panel.locator('.export-fields summary').click()
          await panel.getByLabel('請求の全列を選択').check()
          await panel.locator('.export-fields summary').click()
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
        if(id==='amounts'||id==='combined')await page.screenshot({path:path.join(output,id+width+'.png'),animations:"disabled",fullPage:true})
        await panel.getByRole('button',{name:'実データで確認'}).click()
        await panel.getByRole('button',{name:'見本に戻す'}).waitFor({timeout:2500})
        const displayed=await panel.locator('tr').evaluateAll(tr=>tr.map(r=>Array.from(r.cells,c=>c.textContent)))
        fs.writeFileSync(path.join(output,id+width+'.json'),JSON.stringify(displayed))
        const [dl]=await Promise.all([page.waitForEvent('download',{timeout:5000}),button.click()])
        await dl.saveAs(path.join(output,id+width+'.csv'))
      }
      await panel.locator('.export-fields summary').click()
      await panel.getByPlaceholder(/項目を検索/).fill('設備ID')
      await panel.getByLabel('設備ID',{exact:true}).uncheck()
      const [filtered]=await Promise.all([page.waitForEvent('download'),button.click()])
      assert.ok(!fs.readFileSync(await filtered.path(),'utf8').includes('XX12345678'))
      await panel.getByRole('button',{name:'JSONに切替'}).click()
      assert.ok(await panel.getByRole('button',{name:'JSONをダウンロード'}).isDisabled())
      await panel.getByPlaceholder(/項目を検索/).fill('設備ID')
      await panel.getByLabel('発電所の表示中の列をすべて選択').check()
      const [dl]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'JSONをダウンロード'}).click()])
      assert.deepEqual(JSON.parse(fs.readFileSync(await dl.path(),'utf8')).projects,[{grid_id:'XX12345678'},{grid_id:'YY12345678'},{}])
      assert.deepEqual(errors,[])
      console.log(width,'PASS',output)
      await page.close()
    }
  } finally {await browser?.close();await server.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
