import {prospectCustomerDisplay} from './lib/prospect-customer-display'
import {customerDisplayName} from './lib/customer-search'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ToastProvider } from './components/Toast'
import { ErrorBoundary } from './components/ErrorBoundary'
import { hasSupabaseEnv,billingAuthCheck,billingRuntimePreview } from './lib/supabase'
import {
  getDashboard, getCustomers, getProjects, getProjectDetail,
  getCustomerDetail, getMaintenanceResponses, getMaintenanceResponseById,
  getBillingRows, getOpenTransfers, getProspects, getProspectById,
  getProjectIdByCustomerId, getPeriodicMaintenance,
} from './lib/data'
import type {
  DashboardStats, Customer, ProjectRow, ProjectDetail,
  CustomerDetailData, MaintenanceResponse, BillingRow, Prospect,
  PeriodicMaintenance,CustomerInput,
} from './types'

import { Dashboard } from './views/Dashboard'
import { Projects } from './views/Projects'
import { ProjectDetailView } from './views/ProjectDetail'
import { Customers } from './views/Customers'
import { CustomerDetailView } from './views/CustomerDetail'
import { MaintenanceResponses } from './views/MaintenanceResponses'
import { MaintenanceResponseDetail } from './views/MaintenanceResponseDetail'
import { Billing } from './views/Billing'
import { CsvImport } from './views/CsvImport'
import { Prospects } from './views/Prospects'
import { ProspectDetailView } from './views/ProspectDetail'
import {BillingAccessGate,AccountControls} from './components/BillingAccessGate'
import {OwnershipTransferEditor} from './components/OwnershipTransferEditor'
import {OwnershipWorkflowPanel} from './components/OwnershipWorkflowPanel'
import {HistoryNoteEditor} from './components/HistoryNoteEditor'
import {OwnershipWorkflowHistory} from './components/OwnershipWorkflowHistory'
import {billingRuntimeEnabled,loadBillingRuntime,saveBillingRuntime,hasPendingBillingRuntime,type BillingRuntimeSnapshot} from './lib/billing-runtime'
import type {BillingHistoryData} from './components/BillingHistorySection'
import {Modal} from './components/Modal'
import {OwnershipTransferHistory} from './components/OwnershipTransferHistory'
import {ProjectManagementActions} from './components/ProjectManagementActions'
import {BillingCycleSettings} from './components/BillingCycleSettings'
import {exactRoutinePlan,type AddRoutineInvoice} from './lib/routine-invoice'
import {createCustomer,assignNewProspectCustomer} from './lib/actions'

type ViewKey =
  | 'dashboard'
  | 'projects' | 'project-detail'
  | 'customers' | 'customer-detail'
  | 'maintenance-responses' | 'maintenance-response-detail'
  | 'billing'
  | 'import'
  | 'prospects' | 'prospect-detail'

const NAV: { key: ViewKey; label: string }[] = [
  { key: 'dashboard',             label: 'ダッシュボード' },
  { key: 'prospects',             label: '見込み管理' },
  { key: 'projects',              label: '発電所' },
  { key: 'customers',             label: '顧客' },
  { key: 'maintenance-responses', label: '保守対応' },
  { key: 'billing',               label: '請求' },
  { key: 'import',                label: 'データのエクスポート' },
]

const DETAIL_VIEWS: ViewKey[] = ['project-detail', 'customer-detail', 'maintenance-response-detail', 'prospect-detail']

const ALL_VIEWS: ViewKey[] = [
  'dashboard', 'projects', 'project-detail', 'customers', 'customer-detail',
  'maintenance-responses', 'maintenance-response-detail', 'billing',
  'import', 'prospects', 'prospect-detail',
]

function parseHash(): { view: ViewKey; detailId: number | null } {
  const h = window.location.hash.replace('#', '')
  // クエリ部 (?tab=...) を切り離してから view/id を分割する
  const [pathPart] = h.split('?')
  const [viewPart, idPart] = pathPart.split('/')
  const view = ALL_VIEWS.includes(viewPart as ViewKey) ? (viewPart as ViewKey) : 'dashboard'
  const detailId = idPart ? Number(idPart) : null
  return { view, detailId: detailId && !isNaN(detailId) ? detailId : null }
}

function pushHash(view: ViewKey, detailId?: number) {
  const hash = detailId ? `#${view}/${detailId}` : `#${view}`
  if (window.location.hash !== hash) {
    window.history.pushState(null, '', hash)
  }
}

function navActive(navKey: ViewKey, currentView: ViewKey): boolean {
  if (navKey === currentView) return true
  if (navKey === 'projects' && currentView === 'project-detail') return true
  if (navKey === 'customers' && currentView === 'customer-detail') return true
  if (navKey === 'maintenance-responses' && currentView === 'maintenance-response-detail') return true
  if (navKey === 'prospects' && currentView === 'prospect-detail') return true
  return false
}

export default function App() {
  if(billingAuthCheck)return <BillingAccessGate><main style={{maxWidth:720,margin:'64px auto',padding:24}}><div className="notice"><strong>ログイン確認に成功しました</strong><br/>本番DBの業務データは読み書きしていません。この画面は開発環境でのみ表示されます。</div></main></BillingAccessGate>
  return billingRuntimeEnabled&&!billingRuntimePreview?<BillingAccessGate><MainApp/></BillingAccessGate>:<MainApp/>
}
function MainApp() {
  const initial = parseHash()
  const [view, setViewRaw] = useState<ViewKey>(initial.view)
  const [pendingDetailId, setPendingDetailId] = useState<number | null>(initial.detailId)
  const [loading, setLoading] = useState(true)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [error, setError] = useState('')
  const [runtime,setRuntime]=useState<BillingRuntimeSnapshot|null>(null)
  const [transferOpen,setTransferOpen]=useState(false),[pendingBilling,setPendingBilling]=useState(false)
  const [transferBusy,setTransferBusy]=useState(false)
  const [transferEntry,setTransferEntry]=useState<'choose'|'direct'>('choose')
  const [transferProspect,setTransferProspect]=useState<Prospect|null>(null)
  // Keep an uncertain customer insert in memory even if the transfer modal is
  // closed/reopened. Do not persist personal input to browser storage.
  const [pendingCustomerInput,setPendingCustomerInput]=useState<CustomerInput|null>(null)
  // List data
  const [stats, setStats] = useState<DashboardStats>({ totalCustomers: 0, totalProjects: 0, activeMaintenanceCount: 0, pendingBillingCount: 0 })
  const [customers, setCustomers] = useState<Customer[]>([])
  const [projectRows, setProjectRows] = useState<ProjectRow[]>([])
  const [maintenanceList, setMaintenanceList] = useState<MaintenanceResponse[]>([])
  const [periodicMaintenanceList, setPeriodicMaintenanceList] = useState<PeriodicMaintenance[]>([])
  const [billingRows, setBillingRows] = useState<BillingRow[]>([])

  // List data — prospects
  const [prospects, setProspects] = useState<Prospect[]>([])

  // Detail data
  const [projectDetail, setProjectDetail] = useState<ProjectDetail | null>(null)
  const [customerDetail, setCustomerDetail] = useState<CustomerDetailData | null>(null)
  const [maintenanceDetail, setMaintenanceDetail] = useState<MaintenanceResponse | null>(null)
  const [prospectDetail, setProspectDetail] = useState<Prospect | null>(null)

  // Wrap setView to also update the URL hash + reset scroll position
  const setView = useCallback((v: ViewKey, detailId?: number) => {
    setViewRaw(v)
    pushHash(v, detailId)
    // ビュー切替時は常にページ先頭にスクロールする（前画面のスクロール位置を引き継がない）
    window.scrollTo({ top: 0, left: 0 })
    setMobileNavOpen(false)
  }, [])

  // Listen for browser back/forward
  useEffect(() => {
    function onPopState() {
      const { view: v, detailId } = parseHash()
      setViewRaw(v)
      if (detailId && DETAIL_VIEWS.includes(v)) {
        setPendingDetailId(detailId)
      }
      window.scrollTo({ top: 0, left: 0 })
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError('')
    try {
      const ledger=billingRuntimeEnabled?await loadBillingRuntime():null
      const [s, c, p, m, b, pr, pm] = await Promise.all([
        getDashboard(),
        getCustomers(),
        getProjects(),
        getMaintenanceResponses(),
        getBillingRows(),
        getProspects(),
        getPeriodicMaintenance(),
      ])
      setStats(s)
      setCustomers(c)
      setProjectRows(p)
      setMaintenanceList(m)
      setBillingRows(b)
      setProspects(pr)
      setPeriodicMaintenanceList(pm)
      setRuntime(ledger)
      if(billingRuntimeEnabled)setPendingBilling(await hasPendingBillingRuntime())
    } catch (e) {
      if(billingRuntimeEnabled)setRuntime(null)
      setError(billingRuntimeEnabled?'新しい請求データの取得に失敗しました。ログイン・移行確認・切替設定を確認してください。旧方式への自動切替はしません。':'データの取得に失敗しました。')
      console.error(e)
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  const projectReadOnly=!!(projectDetail?.project.archived_at||projectDetail?.contract?.archived_at)
  const billingHistory:BillingHistoryData|undefined=runtime?{
    units:runtime.units,recipients:customers,plannedAmount:()=>null,
    cutoverOn:runtime.cutoverOn,managementEvents:runtime.managementEvents,cycleRules:runtime.cycleRules,
    cycleRulesReady:runtime.cycleRulesReady,recordRemovalReady:runtime.recordRemovalReady,ownershipChangedProjects:[...runtime.transfers,...(runtime.ownershipWorkflowEvents??[]).filter(e=>e.action==='unknown')].map(t=>Number(t.project_id)),
    recipientName:id=>{const recipient=customers.find(c=>c.id===id);return recipient?customerDisplayName(recipient):`請求先ID ${id}（名前未取得）`},
    projectName:id=>projectRows.find(p=>p.id===id)?.project_name??`発電所ID ${id}`,
  }:undefined
  async function reloadRuntime(){
    // Propagate errors so the durable journal is retained until all views have fresh data.
    const [ledger,c,p,b,pr]=await Promise.all([loadBillingRuntime(),getCustomers(),getProjects(),getBillingRows(),getProspects()])
    const detail=projectDetail?await getProjectDetail(projectDetail.project.id):null
    const cd=customerDetail?await getCustomerDetail(customerDetail.customer.id):null
    setRuntime(ledger);setCustomers(c);setProjectRows(p);setBillingRows(b)
    setProspects(pr)
    if(detail)setProjectDetail(detail);if(cd)setCustomerDetail(cd)
    return ledger
  }
  function saveRuntime(request:Record<string,unknown>|null):Promise<void>
  function saveRuntime(request:Record<string,unknown>|null,returnSnapshot:true):Promise<BillingRuntimeSnapshot>
  async function saveRuntime(request:Record<string,unknown>|null,_returnSnapshot?:true):Promise<void|BillingRuntimeSnapshot>{
    try{const ledger=await saveBillingRuntime(request,reloadRuntime);setPendingBilling(false);return _returnSnapshot?ledger:undefined}
    catch(e){setPendingBilling(await hasPendingBillingRuntime());throw e}
  }
  async function createOwnershipCustomer(input:CustomerInput){
    const customer=await createCustomer(input)
    setCustomers(list=>[...list.filter(c=>c.id!==customer.id),customer]);return customer
  }
  async function reloadOwnershipCustomers(){const list=await getCustomers();setCustomers(list);return list}
  const addRoutineInvoice:AddRoutineInvoice=async(context,item,reason)=>{
    const ledger=await saveRuntime({action:'future_schedule',value:{projectId:context.contract.project_id,contract:context.contract,
      versions:context.versions,last:context.last,items:[item],reason,
      ...(context.cycleRevision==null?{}:{cycleRevision:context.cycleRevision})}},true)
    const matches=ledger.units.filter(unit=>exactRoutinePlan(unit,context,item))
    if(matches.length!==1)throw Object.assign(new Error('予定の保存結果を確認してください。新しい予定は追加せず、請求詳細から確認してください'),{code:'PLAN_CORRESPONDENCE'})
    return matches[0]
  }

  useEffect(() => { loadAll() }, [loadAll])

  // Restore detail view after initial load (e.g. page reload with #prospect-detail/123)
  useEffect(() => {
    if (loading || !pendingDetailId) return
    const id = pendingDetailId
    setPendingDetailId(null)
    if (view === 'prospect-detail') navToProspectDetail(id)
    else if (view === 'project-detail') navToProjectDetail(id)
    else if (view === 'customer-detail') navToCustomerDetail(id)
    else if (view === 'maintenance-response-detail') navToMaintenanceDetail(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading])

  async function navToProjectDetail(projectId: number, tab?: string, todoCompleted?: boolean) {
    const detail = await getProjectDetail(projectId)
    if (detail) {
      setProjectDetail(detail)
      setView('project-detail', projectId)
      if (tab) {
        // setView 後に ?tab=... を URL ハッシュへ反映。ProjectDetail 側が readTabFromHash で拾う
        const base = `#project-detail/${projectId}`
        const todoStatus=tab==='Todo'&&todoCompleted?'&todoStatus=completed':''
        window.history.replaceState(null, '', `${base}?tab=${encodeURIComponent(tab)}${todoStatus}`)
      }
    }
  }

  async function navToCustomerDetail(customerId: number) {
    const detail = await getCustomerDetail(customerId)
    if (!detail) return

    // 同一名の顧客レコードを統合（スペース除去で比較）
    const normalize = (s: string) => s.replace(/[\s\u3000]/g, '')
    const key = normalize(detail.customer.name)
    const siblingIds = customers
      .filter(c => c.id !== customerId && normalize(c.name) === key)
      .map(c => c.id)

    if (siblingIds.length > 0) {
      const siblingDetails = await Promise.all(siblingIds.map(id => getCustomerDetail(id)))
      for (const sd of siblingDetails) {
        if (sd) {
          detail.projects.push(...sd.projects)
          detail.attachments.push(...sd.attachments)
        }
      }
      detail.customer = { ...detail.customer, project_count: detail.projects.length }
    }

    setCustomerDetail(detail)
    setView('customer-detail', customerId)
  }

  async function navToMaintenanceDetail(id: number) {
    const detail = await getMaintenanceResponseById(id)
    if (detail) {
      setMaintenanceDetail(detail)
      setView('maintenance-response-detail', id)
    }
  }

  async function navToProspectDetail(id: number) {
    const detail = await getProspectById(id)
    if (detail) {
      setProspectDetail(detail)
      setView('prospect-detail', id)
    }
  }

  const startingTransfer=useRef(false)
  async function openActiveProspect(projectId:number){
    const active=await getOpenTransfers(projectId)
    if(!active.length)return false
    if(active.length>1)throw Error('この発電所には手続き中の見込みが複数あります。見込み管理で確認してください。')
    setProspectDetail(active[0])
    setView('prospect-detail',active[0].id)
    setTransferOpen(false)
    return true
  }

  async function selectExistingPlant(row:ProjectRow){
    if(await openActiveProspect(row.id))return
    const detail=await getProjectDetail(row.id)
    if(!detail||detail.project.archived_at||detail.contract?.archived_at)throw Error('使用中の発電所を選択してください。')
    if(!detail.contract)throw Error('契約情報を確認できません。発電所詳細をご確認ください。')
    if(detail.project.customer_pending)throw Error('新規案件の顧客を先に設定してください。')
    if(detail.project.customer_id!==row.customer_id)throw Error('所有者が変わりました。一覧を再読み込みしてください。')
    setProjectDetail(detail)
    setTransferProspect(null)
    setTransferEntry('choose')
    setTransferOpen(true)
  }

  async function reloadProspects() {
    const pr = await getProspects()
    setProspects(pr)
  }

  async function reloadProjectDetail() {
    if (!projectDetail) return
    const detail = await getProjectDetail(projectDetail.project.id)
    setProjectDetail(detail)
    loadAll(true)
  }

  async function reloadCustomerDetail() {
    if (!customerDetail) return
    const detail = await getCustomerDetail(customerDetail.customer.id)
    setCustomerDetail(detail)
    loadAll(true)
  }

  async function reloadMaintenanceDetail() {
    if (!maintenanceDetail) return
    const detail = await getMaintenanceResponseById(maintenanceDetail.id)
    setMaintenanceDetail(detail)
    loadAll(true)
  }

  function handleNavClick(key: ViewKey) {
    setView(key)
    // Clear detail state when navigating to list
    if (!DETAIL_VIEWS.includes(key)) {
      setProjectDetail(null)
      setCustomerDetail(null)
      setMaintenanceDetail(null)
      setProspectDetail(null)
    }
    setMobileNavOpen(false)
  }


  const startEvent=prospectDetail?.ownership_project_id==null?undefined:runtime?.ownershipWorkflowEvents?.find(e=>
    e.action==='start'&&e.project_id===prospectDetail.ownership_project_id&&e.prospect_id===prospectDetail.id)
  const projectId=projectDetail?.project.id
  const ownerLabel=(id:unknown)=>{
    const owner=customers.find(c=>c.id===id)
    return owner?customerDisplayName(owner):id==null?'未確認':'顧客ID '+String(id)
  }
  const ownerChanges=[
    ...(runtime?.transfers??[]).filter(t=>t.project_id===projectId).map(t=>({
      key:'transfer-'+t.id,date:String(t.transfer_date??''),from:t.from_customer_id,to:t.to_customer_id,
    })),
    ...(runtime?.ownershipWorkflowEvents??[]).filter(e=>e.project_id===projectId&&e.action==='unknown').map(e=>({
      key:'unknown-'+e.operation_key,date:String(e.effective_on??''),
      from:(e.before_snapshot as {project?:{customer_id?:number|null}}|null)?.project?.customer_id,to:null,
    })),
  ].sort((a,b)=>b.date.localeCompare(a.date))

  return (
    <ErrorBoundary>
    <ToastProvider>
    <div className="app">
      <button
        className="mobile-nav-toggle"
        aria-label="メニューを開く"
        onClick={() => setMobileNavOpen(o => !o)}
      >
        {mobileNavOpen ? '✕' : '☰'}
      </button>
      {mobileNavOpen && <div className="mobile-nav-backdrop" onClick={() => setMobileNavOpen(false)} />}

      <aside className={`sidebar ${mobileNavOpen ? 'mobile-open' : ''}`}>
        <div className="logo-block">
          <img src="/logo.png" alt="Ageful" className="logo-img" />
          <div className="logo-divider" />
          <div className="logo-sub">太陽光発電 管理システム</div>
        </div>
        {NAV.map(n => (
          <button
            key={n.key}
            className={`nav-btn ${navActive(n.key, view) ? 'active' : ''}`}
            onClick={() => handleNavClick(n.key)}
          >
            {n.label}
          </button>
        ))}
        <AccountControls/>
      </aside>

      <main className="main">
        {!hasSupabaseEnv && import.meta.env.MODE!=='operator-demo' && (
          <div className="notice">
            モックデータで表示中 — Supabase に接続するには <code>.env</code> を作成してください
          </div>
        )}
        {billingRuntimePreview&&<div className="notice"><strong>{import.meta.env.MODE==='operator-demo'?'練習環境：本番と同じアプリ画面':'新しい請求・所有者変更の確認用モード'}</strong><br/>{import.meta.env.MODE==='operator-demo'?'保存はこの画面内の架空データだけに反映します。本番DBに接続しません。再読み込みで最初に戻ります。':'本番DBは読み書きしません。表示・導線の確認専用です。'}</div>}
        {error && <div className="notice notice-error">{error}</div>}

        {billingRuntimeEnabled&&pendingBilling&&<div className="notice"><p>前回の保存結果が未確認です。端末に一時保存した同じ操作で確認します（契約情報等を含み、確認完了後に削除します）。</p><button className="btn" onClick={()=>void saveRuntime(null).catch(e=>setError(e instanceof Error?e.message:String(e)))}>保存結果を再確認</button></div>}
        {loading ? (
          <div className="card loading-card">読み込み中...</div>
        ) : billingRuntimeEnabled&&!runtime ? <div className="card"><p>請求データの安全確認が完了していないため、画面を停止しています。</p><button onClick={()=>void loadAll()}>再確認</button></div> : (
          <>
            {view === 'dashboard' && (
              <Dashboard
                billingHistory={billingHistory}
                projectRecipients={new Map(projectRows.map(p=>[p.id,p.customer_id??0]))}
                stats={stats}
                maintenanceList={maintenanceList}
                billingRows={billingRows}
                onNavigate={v => handleNavClick(v as ViewKey)}
                onViewMaintenance={navToMaintenanceDetail}
                onViewBilling={(id) => navToProjectDetail(id, '請求詳細')}
                onViewTodo={(id,completed) => navToProjectDetail(id, 'Todo', completed)}
              />
            )}
            {view === 'projects' && (
              <Projects
                projects={projectRows}
                customers={customers}
                onReload={loadAll}
                onViewDetail={navToProjectDetail}
              />
            )}
            {view === 'project-detail' && projectDetail && (
              <ProjectDetailView
                onViewCanonicalProject={navToProjectDetail}
                canonicalProjectName={projectRows.find(p=>p.id===projectDetail.project.canonical_project_id)?.plant_name||projectRows.find(p=>p.id===projectDetail.project.canonical_project_id)?.project_name}
                ownershipStatus={<>
                  {runtime&&billingHistory&&<details key={projectDetail.project.id} className="card">
                    <summary style={{cursor:'pointer'}}>所有者の変更履歴</summary>
                    {ownerChanges.map(change=><p key={change.key}>
                      {change.date||'変更日未記入'}　{ownerLabel(change.from)} → {ownerLabel(change.to)}
                    </p>)}
                    {!ownerChanges.length&&<p>所有者の変更履歴はありません。</p>}
                  </details>}
                  {runtime?.ownershipWorkflowReady&&prospects.some(p=>p.ownership_project_id===projectDetail.project.id&&p.ownership_state==='open')?<div className="notice">
                  引継ぎの見込み：{prospects.filter(p=>p.ownership_project_id===projectDetail.project.id&&p.ownership_state==='open').map(p=><button type="button" className="link-btn" key={p.id} onClick={()=>void navToProspectDetail(p.id)}>{p.candidate_customer_id?`${prospectCustomerDisplay(p,customers).name}（手続き中）`:'引継ぎ先未定'}</button>)}
                </div>:projectDetail.project.customer_pending?<div className="notice">顧客未定：{prospects.filter(p=>p.new_project_id===projectDetail.project.id).map(p=><button type="button" className="link-btn" key={p.id} onClick={()=>void navToProspectDetail(p.id)}>見込みを開いて顧客を設定</button>)}</div>:undefined}</>}
                onAddRoutine={runtime&&!projectReadOnly?addRoutineInvoice:undefined}
                billingCycleSettings={runtime&&projectDetail.contract&&!projectReadOnly?<BillingCycleSettings key={`${projectDetail.project.id}:${JSON.stringify(runtime.cycleRules)}`} contract={projectDetail.contract} units={runtime.units} rules={runtime.cycleRules??[]}
                  onSave={runtime.cycleRulesReady?async value=>{await saveRuntime({action:'cycle_rule',value:{projectId:projectDetail.project.id,contract:projectDetail.contract,
                    versions:Object.fromEntries(runtime.units.filter(u=>u.projectId===projectDetail.project.id).map(u=>[u.id,u.revision])),
                    expectedRule:Math.max(0,...(runtime.cycleRules??[]).filter(r=>r.project_id===projectDetail.project.id).map(r=>r.id)),...value}})}:undefined}/>:undefined}
                managementTools={runtime&&!projectReadOnly?<ProjectManagementActions key={projectDetail.project.id} projectId={projectDetail.project.id}
                  row={projectDetail.contract&&billingRows.find(r=>r.project_id===projectDetail.project.id)?{...billingRows.find(r=>r.project_id===projectDetail.project.id)!,contract:projectDetail.contract}:undefined}
                  customers={customers} units={runtime.units} events={runtime.managementEvents}
                  onManagementSave={async request=>{await saveRuntime({action:'management',value:request})}}
                  cycleRules={runtime.cycleRules} onPeriodSave={value=>saveRuntime({action:'service_period',value})} onScheduleSave={value=>saveRuntime({action:'future_schedule',value:{...value,
                    ...(runtime.cycleRulesReady?{cycleRevision:Math.max(0,...(runtime.cycleRules??[]).filter(r=>r.project_id===projectDetail.project.id).map(r=>r.id))}:{})}})}/>:undefined}
                changeHistory={runtime&&billingHistory?<><OwnershipWorkflowHistory events={(runtime.ownershipWorkflowEvents??[]).filter(e=>e.project_id===projectDetail.project.id)} recipientName={billingHistory.recipientName} onViewProspect={navToProspectDetail}
                  historyNotes={runtime.historyNotes} onSaveHistoryNote={runtime.historyNotesReady&&!projectReadOnly?value=>saveRuntime({action:'history_note',value}):undefined}/><OwnershipTransferHistory expanded
                  historyNotes={runtime.historyNotes} onSaveHistoryNote={runtime.historyNotesReady&&!projectReadOnly?value=>saveRuntime({action:'history_note',value}):undefined}
                  key={projectDetail.project.id} managementEvents={runtime.managementEvents.filter(e=>e.project_id===projectDetail.project.id)} transfers={runtime.transfers.filter(t=>t.project_id===projectDetail.project.id)} events={runtime.events.filter(e=>e.project_id===projectDetail.project.id)} recipientName={billingHistory.recipientName}/></>:undefined}
                billingHistory={billingHistory}
                onSaveInvoice={billingHistory&&!projectReadOnly?request=>saveRuntime({action:'invoice',value:request}):undefined}
                onCheckBillingPending={billingHistory?hasPendingBillingRuntime:undefined}
                onRecordRemoval={runtime?.recordRemovalReady&&!projectReadOnly?request=>saveRuntime({action:'record_removal',value:request}):undefined}
                onAddSchedule={runtime&&projectDetail.contract&&!projectReadOnly?async(item,reason)=>{await saveRuntime({action:'future_schedule',value:{projectId:projectDetail.project.id,contract:projectDetail.contract,
                  versions:Object.fromEntries(runtime.units.filter(u=>u.projectId===projectDetail.project.id).map(u=>[u.id,u.revision])),
                  last:Math.max(0,...runtime.managementEvents.filter(e=>e.project_id===projectDetail.project.id).map(e=>e.id)),items:[item],reason,
                  ...(runtime.cycleRulesReady?{cycleRevision:Math.max(0,...(runtime.cycleRules??[]).filter(r=>r.project_id===projectDetail.project.id).map(r=>r.id))}:{})}})}:undefined}
                onSavePeriod={runtime&&projectDetail.contract&&!projectReadOnly?async change=>{await saveRuntime({action:'service_period',value:{projectId:projectDetail.project.id,contract:projectDetail.contract,versions:Object.fromEntries(runtime.units.filter(u=>u.projectId===projectDetail.project.id).map(u=>[u.id,u.revision])),...change}})}:undefined}
                onOwnershipTransfer={billingHistory&&!projectReadOnly?()=>{setTransferEntry('choose');setTransferProspect(null);setTransferOpen(true)}:undefined}
                billingUnits={runtime?.units.filter(u=>u.projectId===projectDetail.project.id)}
                onAddDebit={runtime&&projectDetail.contract&&!projectReadOnly?async input=>{await saveRuntime({action:'debit_add',value:{...input,projectId:projectDetail.project.id,contractId:projectDetail.contract!.id}})}:undefined}
                onSaveBillingPlan={runtime&&!projectReadOnly?async(choices,reason)=>{await saveRuntime({action:'plan',value:{projectId:projectDetail.project.id,choices,reason}})}:undefined}
                detail={projectDetail}
                onBack={() => {
                  // ブラウザ履歴を1つ戻す。popstate ハンドラで view が直前の画面に復元される。
                  // 履歴が無い場合（直接URL等）は発電所一覧へのフォールバック。
                  if (window.history.length > 1) {
                    window.history.back()
                  } else {
                    setView('projects')
                    loadAll(true)
                  }
                }}
                onReload={reloadProjectDetail}
                onViewCustomer={navToCustomerDetail}
                onViewMaintenance={navToMaintenanceDetail}
              />
            )}
            {view === 'customers' && (
              <Customers
                customers={customers}
                onReload={loadAll}
                onViewDetail={navToCustomerDetail}
              />
            )}
            {view === 'customer-detail' && customerDetail && (
              <CustomerDetailView
                billingHistory={billingHistory}
                detail={customerDetail}
                onBack={() => { setView('customers'); loadAll(true) }}
                onReload={reloadCustomerDetail}
                onViewProject={navToProjectDetail}
              />
            )}
            {view === 'maintenance-responses' && (
              <MaintenanceResponses
                responses={maintenanceList}
                periodic={periodicMaintenanceList}
                billingRows={billingRows}
                onReload={loadAll}
                onViewDetail={navToMaintenanceDetail}
                onViewProject={(id) => navToProjectDetail(id, '保守対応')}
                onViewProjectMaintenance={(id) => navToProjectDetail(id, '保守情報')}
              />
            )}
            {view === 'maintenance-response-detail' && maintenanceDetail && (
              <MaintenanceResponseDetail
                response={maintenanceDetail}
                onBack={() => {
                  // ブラウザ履歴を1つ戻す。popstate ハンドラで view が直前の画面に復元される。
                  // 履歴が無い場合（直接URL等）は保守対応一覧に遷移するフォールバック。
                  if (window.history.length > 1) {
                    window.history.back()
                  } else {
                    setView('maintenance-responses')
                    loadAll(true)
                  }
                }}
                onReload={reloadMaintenanceDetail}
                onViewProject={navToProjectDetail}
                onViewCustomer={navToCustomerDetail}
              />
            )}
            {view === 'billing' && (
              <Billing
                billingHistory={billingHistory}
                onAddRoutine={runtime?addRoutineInvoice:undefined}
                onSaveInvoice={billingHistory?request=>saveRuntime({action:'invoice',value:request}):undefined}
                projectRecipients={new Map(projectRows.map(p=>[p.id,p.customer_id??0]))}
                rows={billingRows}
                onReload={loadAll}
                onViewDetail={(id) => navToProjectDetail(id, '請求詳細')}
              />
            )}
            {view === 'import' && (
              <CsvImport onReload={loadAll} />
            )}
            {view === 'prospects' && (
              <Prospects projects={projectRows} onSelectProject={runtime?.ownershipWorkflowReady?selectExistingPlant:undefined}
                newProspectReady={runtime?.newProspectReady===true}
                prospects={prospects}
                customers={customers}
                onReload={reloadProspects}
                onViewDetail={navToProspectDetail}
                onViewExistingProject={navToProjectDetail}
                onViewProject={async (customerId) => {
                  const projectId = await getProjectIdByCustomerId(customerId)
                  if (projectId) navToProjectDetail(projectId)
                }}
                onViewCustomer={navToCustomerDetail}
              />
            )}
            {view === 'prospect-detail' && prospectDetail && (
              <ProspectDetailView
                transferMemo={startEvent&&runtime?<HistoryNoteEditor key={String(startEvent.operation_key)}
                  kind="workflow" projectId={Number(startEvent.project_id)} targetId={String(startEvent.operation_key)}
                  original={String(startEvent.reason??'')} notes={runtime.historyNotes}
                  onSave={runtime.historyNotesReady?value=>saveRuntime({action:'history_note',value}):undefined}/>:undefined}
                ownerName={projectRows.find(row=>row.id===prospectDetail.ownership_project_id)?.customer_name}
                prospect={prospectDetail}
                onBack={() => { setView('prospects'); reloadProspects() }}
                onViewCustomer={navToCustomerDetail}
                customers={customers}
                onViewExistingProject={navToProjectDetail}
                onCreateCustomer={createOwnershipCustomer}
                onReloadCustomers={reloadOwnershipCustomers}
                onLoadOwnershipProject={async id=>{const detail=await getProjectDetail(id);if(!detail)throw Error('発電所を取得できません');if(detail.project.archived_at||detail.contract?.archived_at)throw Error('保管中の発電所は変更できません。使用中の発電所を開いてください');return detail.project}}
                onSetNewCustomer={runtime?.newProspectReady?async(pr,project,customerId,operationKey)=>{
                  const current=await getProjectDetail(project.id)
                  if(!current||current.project.archived_at||current.contract?.archived_at)throw Error('保管中または取得できない発電所は変更できません')
                  const updated=await assignNewProspectCustomer(pr,project,customerId,operationKey)
                  setProspectDetail(updated);await loadAll(true);return updated
                }:undefined}
                pendingCustomerInput={pendingCustomerInput} onPendingCustomerChange={setPendingCustomerInput}
                onOwnershipComplete={runtime?.ownershipWorkflowReady?async pr=>{
                  const detail=await getProjectDetail(pr.ownership_project_id!)
                  if(!detail)throw Error('発電所を取得できません')
                  if(detail.project.archived_at||detail.contract?.archived_at)throw Error('保管中の発電所は変更できません。使用中の発電所を開いてください')
                  setProjectDetail(detail);setTransferProspect(pr);setTransferEntry('direct');setTransferOpen(true)
                }:undefined}
                onOwnershipAction={runtime?.ownershipWorkflowReady?async(pr,action,customerId)=>{
                  const detail=await getProjectDetail(pr.ownership_project_id!)
                  if(!detail)throw Error('発電所を取得できません')
                  if(detail.project.archived_at||detail.contract?.archived_at)throw Error('保管中の発電所は変更できません。使用中の発電所を開いてください')
                  await saveRuntime({action:'ownership_workflow',value:{action,value:{projectId:detail.project.id,project:detail.project,
                    prospectId:pr.id,prospect:pr,customerId,reason:action==='cancel'?'この候補の引継ぎを取りやめ':'引継ぎ先の顧客を設定'}}})
                  const updated=await getProspectById(pr.id)
                  if(!updated)throw Error('保存後の見込みを取得できません')
                  return updated
                }:undefined}
                onViewProject={async (customerId) => {
                  const projectId = await getProjectIdByCustomerId(customerId)
                  if (projectId) navToProjectDetail(projectId)
                }}
              />
            )}
          </>
        )}
        {transferOpen&&runtime&&projectDetail?.contract&&!projectReadOnly&&<Modal title={view==='prospects'?'既存発電所の引継ぎ見込み':'所有者を変更'} width={1100} closeDisabled={transferBusy} onClose={()=>setTransferOpen(false)}>
          {runtime.ownershipWorkflowReady&&transferEntry==='choose'?<OwnershipWorkflowPanel startOnly={view==='prospects'}
            onOpenActive={prospects.some(p=>p.ownership_project_id===projectDetail.project.id&&p.ownership_state==='open')
              ?async()=>{if(!await openActiveProspect(projectDetail.project.id))await reloadProspects()}:undefined}
            project={projectDetail.project} customers={customers}
            onBusyChange={setTransferBusy} pendingCustomerInput={pendingCustomerInput} onPendingCustomerChange={setPendingCustomerInput}
            onCreateCustomer={createOwnershipCustomer} onReloadCustomers={reloadOwnershipCustomers}
            onDirect={()=>{
              const active=prospects.filter(p=>p.ownership_project_id===projectDetail.project.id&&p.ownership_state==='open')
              if(active.length){setTransferOpen(false);if(active.length===1)void navToProspectDetail(active[0].id);else setView('prospects')}
              else setTransferEntry('direct')
            }}
            onSave={async(action,customerId,date,reason)=>{
              const pid=projectDetail.project.id
              if(startingTransfer.current)return
              startingTransfer.current=true
              try{
                if(action==='start'&&await openActiveProspect(pid))return
                try{
                  await saveRuntime({action:'ownership_workflow',value:{action,value:{projectId:pid,project:projectDetail.project,customerId,date:date||null,reason}}})
                }catch(error){
                  // Another operator may have committed between the initial read and INSERT.
                  if(action==='start'&&!await hasPendingBillingRuntime()&&await openActiveProspect(pid))return
                  throw error
                }
                setTransferOpen(false)
                if(action==='start'&&!await openActiveProspect(pid))setView('prospects')
              }finally{startingTransfer.current=false}
            }}/>:<OwnershipTransferEditor project={projectDetail.project} contract={projectDetail.contract} customers={customers}
            initialOwnerId={transferProspect?.candidate_customer_id??undefined}
            workflow={transferProspect?{applyStatus:transferProspect.apply_status,contractStatus:transferProspect.contract_status}:undefined}
            onBusyChange={setTransferBusy}
            pendingCustomerInput={pendingCustomerInput} onPendingCustomerChange={setPendingCustomerInput}
            onCreateCustomer={transferProspect?undefined:createOwnershipCustomer}
            onReloadCustomers={reloadOwnershipCustomers}
            units={runtime.units.filter(u=>u.projectId===projectDetail.project.id)}
            managementEvents={runtime.managementEvents.filter(e=>e.project_id===projectDetail.project.id)}
            onSave={async input=>{
              if(transferProspect)await saveRuntime({action:'ownership_workflow',value:{action:'complete',value:{projectId:input.project.id,project:input.project,
                prospectId:transferProspect.id,prospect:transferProspect,transfer:input,reason:input.reason}}})
              else await saveRuntime({action:'transfer',value:input})
              setTransferOpen(false);setTransferProspect(null)
              await navToProjectDetail(input.project.id)
            }}/ >}
        </Modal>}
      </main>
    </div>
    </ToastProvider>
    </ErrorBoundary>
  )
}
