import {useState} from 'react'

import {CustomerPicker} from './CustomerPicker'
import {customerDisplayName,type CustomerChoice} from '../lib/customer-search'
import type {Contract,Project,CustomerInput} from '../types'
import type {RegistrationCustomer} from '../lib/customer-registration'
import {CustomerRegistration} from './CustomerRegistration'
import {ContractTransferFields} from './ContractTransferFields'
import {OwnershipBillingPlanEditor} from './OwnershipBillingPlanEditor'
import {prepareOwnershipFields} from '../lib/ownership-field-selection'
import {contractTransferLabels,validateContractBillingSettings,type ContractChoices} from '../lib/contract-transfer-form'
import type {TransferBillingChoice,TransferBillingUnit} from '../lib/ownership-billing-plan'
import {maintenanceSchedule,type MaintenanceScheduleItem} from '../lib/maintenance-schedule'
import {isBillingDate} from '../lib/billing-unit'
import {maintenancePeriodLabel} from '../lib/maintenance-period-label'
import type {ManagementEvent} from '../lib/management-lifecycle'
import './OwnershipTransferEditor.css'

export type OwnershipTransferInput={project:Project;contract:Contract;newOwner:number;futureRecipient:number;date:string;fields:{contract:ContractChoices};choices:(TransferBillingChoice|{newOccurrence:MaintenanceScheduleItem})[];reason:string;procedureConfirmed?:boolean}
export function OwnershipTransferEditor({project:initialProject,contract:initialContract,customers,units,managementEvents=[],onSave,testOnly=false,onCreateCustomer,onReloadCustomers,onBusyChange,pendingCustomerInput,onPendingCustomerChange,initialOwnerId,workflow}:{
  workflow?:{applyStatus:string;contractStatus:string}
  initialOwnerId?:number
  project:Project;contract:Contract;customers:readonly CustomerChoice[];units:readonly TransferBillingUnit[];managementEvents?:readonly ManagementEvent[];
  onSave:(input:OwnershipTransferInput)=>Promise<void>;testOnly?:boolean
  onCreateCustomer?:(input:CustomerInput)=>Promise<RegistrationCustomer>;onReloadCustomers?:()=>Promise<readonly RegistrationCustomer[]>;onBusyChange?:(busy:boolean)=>void
  pendingCustomerInput?:CustomerInput|null;onPendingCustomerChange?:(input:CustomerInput|null)=>void
}){
  const [project]=useState(()=>structuredClone(initialProject)),[contract]=useState(()=>structuredClone(initialContract))
  const [target,setTarget]=useState(initialOwnerId?String(initialOwnerId):''),[date,setDate]=useState(()=>{const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`})
  const [fields,setFields]=useState<ContractChoices>({}),[busy,setBusy]=useState(false)
  const [procedureConfirmed,setProcedureConfirmed]=useState(false)
  const [future,setFuture]=useState<'old'|'new'>('new')
  const [addNext,setAddNext]=useState(false),[nextYear,setNextYear]=useState(new Date().getFullYear())
  const [nextRound,setNextRound]=useState(1),[nextDate,setNextDate]=useState(''),[nextAmount,setNextAmount]=useState('')
  const [individualPeriod,setIndividualPeriod]=useState(false),[periodStart,setPeriodStart]=useState(''),[periodEnd,setPeriodEnd]=useState('')
  const [nextMethod,setNextMethod]=useState<'invoice'|'direct_debit'>(contract.billing_method==='口座振替'?'direct_debit':'invoice')
  const [nextRecipient,setNextRecipient]=useState<'old'|'new'>('old')
  const [creating,setCreating]=useState(!workflow&&!!pendingCustomerInput),[customerBusy,setCustomerBusy]=useState(false),[registrationSession,setRegistrationSession]=useState(0)
  const [addedCustomers,setAddedCustomers]=useState<RegistrationCustomer[]>([]),[customerNotice,setCustomerNotice]=useState('')
  const allCustomers=[...customers.filter(c=>!addedCustomers.some(a=>a.id===c.id)),...addedCustomers]
  const oldOwner=allCustomers.find(c=>c.id===(project.customer_id??project.previous_owner_customer_id)),newOwner=allCustomers.find(c=>c.id===Number(target))
  function selectCustomer(customer:RegistrationCustomer,created:boolean){
    onPendingCustomerChange?.(null)
    setAddedCustomers(list=>[...list.filter(c=>c.id!==customer.id),customer]);setTarget(String(customer.id));setCreating(false)
    setRegistrationSession(n=>n+1);setCustomerNotice(created?'顧客を登録し、新しい所有者として選択しました。所有者変更はまだ確定していません。':'登録済みの顧客を選択しました。所有者変更はまだ確定していません。')
  }
  function validate(){
    if(workflow&&!procedureConfirmed)throw Error('引継ぎに必要な申込・契約などの手続きを確認してください')
    const prepared=prepareOwnershipFields(project,contract,{contract:fields})
    validateContractBillingSettings(prepared.after.contract,fields)
    if(!date)throw Error('移転日を入力してください')
    let nextOccurrence:MaintenanceScheduleItem|undefined
    if(addNext){
      if(!newOwner||!oldOwner)throw Error('変更前後の所有者を選択してください')
      if(!isBillingDate(nextDate)||!/^\d+$/.test(nextAmount)||!Number.isSafeInteger(Number(nextAmount)))throw Error('追加する請求予定の日付・金額を確認してください')
      const recipientId=nextRecipient==='old'?oldOwner.id:newOwner.id
      const candidate=maintenanceSchedule(prepared.after.contract as Contract,nextYear,recipientId,units,managementEvents,
        individualPeriod?{periodStart,periodEnd}:undefined).find(item=>item.round===nextRound)
      if(!candidate||candidate.exclusion)throw Error(candidate?.exclusion??'追加する請求予定の保守期間・回数を確認してください')
      nextOccurrence={...candidate,method:nextMethod,date:nextDate,amount:Number(nextAmount)}
    }
    return {prepared,nextOccurrence}
  }
  if(!oldOwner)return <p role="alert">現在の所有者を確認できません。保存はできません。</p>
  return <section className="ownership-transfer-shell">
    <header className="ownership-transfer-heading"><div><span className="ownership-transfer-kicker">発電所の所有者変更</span><h2>{project.plant_name||project.project_name}</h2><p>所有者・契約・今後の請求を一度に確認して保存します。</p></div><span className="ownership-transfer-safe">変更前の情報は履歴に保存</span></header>
    <ol className="ownership-transfer-steps" aria-label="所有者変更の手順"><li className="active"><b>1</b>変更内容を入力</li><li><b>2</b>請求予定を確認</li><li><b>3</b>最終確認・保存</li></ol>

    <fieldset disabled={busy} className="ownership-transfer-fieldset">
      {workflow&&<section className="ownership-transfer-card"><h3>引継ぎ手続きの確認</h3><p>見込み管理：申込 {workflow.applyStatus} ／ 契約 {workflow.contractStatus}</p><label className="ownership-transfer-check"><input type="checkbox" checked={procedureConfirmed} onChange={e=>setProcedureConfirmed(e.target.checked)}/><span>この発電所の引継ぎに必要な申込・契約などの手続きを確認しました</span></label></section>}
      <section className="ownership-transfer-card"><h3>所有者と変更日</h3><div className="ownership-transfer-grid">
        <div className="ownership-transfer-current"><span>{project.customer_id==null?'前の所有者（現在は未確認）':'現在の所有者'}</span><strong>{customerDisplayName(oldOwner)}</strong><small>顧客ID {oldOwner.id}</small></div>
        <span className="ownership-transfer-arrow" aria-hidden="true">→</span>
        <div><CustomerPicker label="新しい所有者" value={target} disabled={!!workflow||creating||customerBusy} onChange={value=>{setTarget(value);setCustomerNotice('')}} customers={allCustomers.filter(c=>c.id!==project.customer_id)} emptyLabel="顧客を選択してください"/>
          {onCreateCustomer&&onReloadCustomers&&<button type="button" className="btn btn-sub btn-sm ownership-new-customer-trigger" disabled={customerBusy} aria-expanded={creating} onClick={()=>setCreating(!creating)}>{creating?'登録欄を閉じる':'＋ 新規顧客を登録'}</button>}
        </div>
        <label>変更日<input className="form-input" type="date" max="9999-12-31" value={date} onChange={e=>setDate(e.target.value)}/></label>
      </div>
        {customerNotice&&<p role="status">{customerNotice}</p>}
        {onCreateCustomer&&onReloadCustomers&&<div hidden={!creating}><CustomerRegistration key={registrationSession} customers={allCustomers} currentOwnerId={oldOwner.id} onCreate={onCreateCustomer} onReload={onReloadCustomers} pendingInput={pendingCustomerInput} onPendingChange={onPendingCustomerChange} onSelect={selectCustomer} onCancel={()=>setCreating(false)} onBusyChange={value=>{setCustomerBusy(value);onBusyChange?.(value)}}/></div>}
      </section>
      {newOwner&&<section className="ownership-transfer-card"><h3>今後の請求先</h3><label>これから追加する予定の請求先<select className="form-input" value={future} onChange={e=>setFuture(e.target.value as 'old'|'new')}><option value="new">{customerDisplayName(newOwner)}</option><option value="old">{customerDisplayName(oldOwner)}</option></select></label></section>}
      {newOwner&&<section className="ownership-transfer-card"><h3>請求予定を1件追加</h3>
        <label className="ownership-transfer-check"><input type="checkbox" checked={addNext} aria-expanded={addNext} aria-controls="ownership-next-occurrence" onChange={e=>setAddNext(e.target.checked)}/><span>所有者変更と一緒に、新しい予定を追加する</span></label>
        <p id="ownership-next-help">登録済みの予定は、下の一覧で変更してください。</p>
        {addNext&&<div id="ownership-next-occurrence" className="ownership-next-occurrence" aria-describedby="ownership-next-help">
          <div className="ownership-occurrence-grid">
          <label>保守期間の開始年<input className="form-input" type="number" min="2000" max="2199" value={nextYear} onChange={e=>setNextYear(Number(e.target.value))}/></label>
          <label>第何回<input className="form-input" type="number" min="1" max="96" value={nextRound} onChange={e=>setNextRound(Number(e.target.value))}/></label>
          <label>請求先<select className="form-input" value={nextRecipient} onChange={e=>setNextRecipient(e.target.value as 'old'|'new')}><option value="old">{customerDisplayName(oldOwner)}</option><option value="new">{customerDisplayName(newOwner)}</option></select></label>
          <label>方法<select className="form-input" value={nextMethod} onChange={e=>setNextMethod(e.target.value as 'invoice'|'direct_debit')}><option value="invoice">請求書</option><option value="direct_debit">口座振替</option></select></label>
          <label>請求・振替予定日<input className="form-input" type="date" max="9999-12-31" value={nextDate} onChange={e=>setNextDate(e.target.value)}/></label>
          <label>予定額（税込）<input className="form-input" type="number" min="0" step="1" value={nextAmount} onChange={e=>setNextAmount(e.target.value)}/></label>
          </div>
          <div className="ownership-occurrence-period">
            <label className="ownership-transfer-check"><input type="checkbox" checked={individualPeriod} aria-expanded={individualPeriod} aria-controls="ownership-occurrence-period-dates" onChange={e=>setIndividualPeriod(e.target.checked)}/><span>この回の保守期間を個別指定する</span></label>
            {individualPeriod&&<div id="ownership-occurrence-period-dates" className="ownership-occurrence-grid"><label>保守期間の開始日<input className="form-input" type="date" max="9999-12-31" value={periodStart} onChange={e=>setPeriodStart(e.target.value)}/></label>
            <label>保守期間の終了日<input className="form-input" type="date" max="9999-12-31" value={periodEnd} onChange={e=>setPeriodEnd(e.target.value)}/></label></div>}
          </div>
        </div>}
      </section>}
      <ContractTransferFields contract={contract} choices={fields} onChange={setFields} disabled={busy||customerBusy}/>
    </fieldset>
    {newOwner&&<fieldset disabled={creating||customerBusy||busy} className="ownership-transfer-fieldset"><OwnershipBillingPlanEditor key={newOwner.id} projectId={project.id} oldOwner={oldOwner} newOwner={newOwner} units={units} saveScope="ownership" testOnly={testOnly} recipientOptions={allCustomers.filter(c=>!c.archived_at)}
      reviewContext={JSON.stringify({date,fields,future,addNext,nextYear,nextRound,nextDate,nextAmount,nextMethod,nextRecipient,individualPeriod,periodStart,periodEnd})} onReview={validate}
      reviewSummary={<div className="ownership-final-summary"><h4>所有者・契約情報</h4><p>変更日：{date}</p><p>今後の基本請求先：{future==='old'?customerDisplayName(oldOwner):customerDisplayName(newOwner)}</p>{addNext&&<p>未保存の1回：{nextYear}年・第{nextRound}回 ／ {nextDate} ／ {nextRecipient==='old'?customerDisplayName(oldOwner):customerDisplayName(newOwner)} ／ {nextMethod==='invoice'?'請求書':'口座振替'} ／ {Number(nextAmount).toLocaleString()}円 ／ {individualPeriod?`保守期間：${periodStart} ～ ${periodEnd}`:maintenancePeriodLabel((prepareOwnershipFields(project,contract,{contract:fields}).after.contract as Contract).maintenance_start_date,nextYear)}</p>}{Object.entries(fields).filter(([,c])=>c.mode!=='keep').map(([key,c])=><p key={key}>{contractTransferLabels[key as keyof Contract]}：{c.mode==='clear'?'引き継がない（旧値は履歴に保存）':c.mode==='change'?`変更 → ${JSON.stringify(c.value)}`:'そのまま'}</p>)}<p>上記以外の契約情報はそのまま引き継ぎます。</p></div>}
      onSave={async(choices,reason)=>{if(creating||customerBusy)return;const {nextOccurrence}=validate();setBusy(true);onBusyChange?.(true);try{await onSave({project,contract,newOwner:newOwner.id,futureRecipient:future==='old'?oldOwner.id:newOwner.id,date,fields:{contract:fields},choices:nextOccurrence?[...choices,{newOccurrence:nextOccurrence}]:choices,reason,...(workflow?{procedureConfirmed}: {})})}finally{setBusy(false);onBusyChange?.(false)}}}/></fieldset>}
  </section>
}
