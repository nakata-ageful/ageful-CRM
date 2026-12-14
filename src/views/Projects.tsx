import {errorDetail,formErrorText} from '../lib/form-error'
import {FormError} from '../components/FormError'
import { useRef, useState } from 'react'
import type { ProjectRow, Customer, CustomerInput } from '../types'
import type { ProjectInput } from '../lib/actions'
import { dateInputRange } from '../lib/utils'
import { Modal } from '../components/Modal'
import { CustomerPicker } from '../components/CustomerPicker'
import { createCustomer, createProject } from '../lib/actions'
import { getProjects } from '../lib/data'
import { ProjectRemovalDialog } from '../components/ProjectRemovalDialog'
import { useToast } from '../components/Toast'
import { projectMatchesSearch } from '../lib/project-search'
import { changeSiteAddress } from '../lib/site-prefecture'
import { validateCustomerRegistration } from '../lib/customer-registration'

type Props = {
  projects: ProjectRow[]
  customers: Customer[]
  onReload: () => void
  onViewDetail: (projectId: number) => void
}

/** 長い値を n 文字で切り「…」を付ける（全文はセルの title で確認できる） */
function truncate(v: string | null | undefined, n = 7): string {
  if (!v) return '-'
  return v.length > n ? v.slice(0, n) + '…' : v
}

type CustomerMode = 'existing' | 'new'

const emptyCustomerForm: CustomerInput = {
  name: '',
  name_kana: '',
  company_name: '',
  company_name_kana: '',
  is_corporate: false,
  email: '',
  phone: '',
  postal_code: '',
  address: '',
  notes: '',
}

const emptyProjectForm: Omit<ProjectInput, 'customer_id'> = {
  project_no: '',
  project_name: '',
  plant_name: '',
  site_postal_code: '',
  site_prefecture: '',
  site_address: '',
  latitude: '',
  longitude: '',
  google_coordinates: '',
  panel_kw: '',
  panel_count: '',
  panel_maker: '',
  panel_model: '',
  panel_notes: '',
  pcs_kw: '',
  pcs_count: '',
  pcs_maker: '',
  pcs_model: '',
  pcs_notes: '',
  grid_id: '',
  grid_certified_at: '',
  fit_period: '',
  fit_term_years: '',
  fit_end_date: '',
  power_supply_start_date: '',
  customer_number: '',
  generation_point_id: '',
  meter_reading_day: '',
  monitoring_system: '',
  monitoring_model: '',
  monitoring_id: '',
  monitoring_user: '',
  monitoring_pw: '',
  monitoring_notes: '',
  has_4g: false,
  key_number: '',
  local_association: '',
  old_owner: '',
  sales_company: '',
  referrer: '',
  customer_referrer: '',
  project_referrer: '',
  power_change_date: '',
  handover_date: '',
  sales_price: '',
  reference_price: '',
  land_cost: '',
  amuras_member_no: '',
  notes: '',
}

/** 発電所一覧の並び替えオプション（値は sessionStorage に保存） */
const SORT_OPTIONS = [
  { key: 'updated_desc', label: '更新が新しい順' },
  { key: 'created_desc', label: '登録が新しい順' },
  { key: 'created_asc',  label: '登録が古い順（登録順）' },
  { key: 'handover_desc', label: '引渡日が新しい順' },
  { key: 'handover_asc',  label: '引渡日が古い順' },
  { key: 'power_supply_start_desc', label: '受給開始日が新しい順' },
  { key: 'power_supply_start_asc', label: '受給開始日が古い順' },
  { key: 'name_asc',    label: '発電所名順（あいうえお）' },
  { key: 'project_no_asc', label: '案件番号順' },
] as const
type SortKey = typeof SORT_OPTIONS[number]['key']

export function Projects({ projects, customers, onReload, onViewDetail }: Props) {
  const toast = useToast()
  const projectCreationKey=useRef<string|null>(null)
  const createdCustomer=useRef<{signature:string;id:number}|null>(null)
  const [search, setSearchState] = useState(() => sessionStorage.getItem('projects_search') ?? '')
  const setSearch = (s: string) => {
    setSearchState(s)
    sessionStorage.setItem('projects_search', s)
  }
  const [sortKey, setSortKeyState] = useState<SortKey>(() => (sessionStorage.getItem('projects_sort') as SortKey) || 'created_desc')
  const setSortKey = (k: SortKey) => {
    setSortKeyState(k)
    sessionStorage.setItem('projects_sort', k)
  }
  // 案件番号が1件も入っていない間は「案件番号順」を選択肢に出さない（登録順とほぼ同じ並びになり紛らわしいため）
  const activeProjects=projects.filter(p=>!p.archived_at)
  const hasProjectNo = activeProjects.some(p => p.project_no && p.project_no.trim() !== '')
  const sortOptions = SORT_OPTIONS.filter(o => o.key !== 'project_no_asc' || hasProjectNo)
  const effectiveSortKey: SortKey = (sortKey === 'project_no_asc' && !hasProjectNo) ? 'created_desc' : sortKey
  const [modal, setModal] = useState(false)
  const [customerMode, setCustomerMode] = useState<CustomerMode>('existing')
  const [selectedCustomerId, setSelectedCustomerId] = useState<number>(customers.find(c => !c.archived_at)?.id ?? 0)
  const [customerForm, setCustomerForm] = useState<CustomerInput>(emptyCustomerForm)
  const [newCustomerType, setNewCustomerType] = useState<'' | 'individual' | 'corporate'>('')
  const [projectForm, setProjectForm] = useState<Omit<ProjectInput, 'customer_id'>>(emptyProjectForm)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [removalTarget, setRemovalTarget] = useState<ProjectRow | null>(null)
  const [archiveList, setArchiveList] = useState<ProjectRow[] | null>(null)
  const [archiveLoading, setArchiveLoading] = useState(false)
  const [archiveError, setArchiveError] = useState('')

  const filtered = activeProjects.filter(p => projectMatchesSearch(p, search))

  // 選択された並び順を適用（空の日付・番号は常に末尾へ）
  const sorted = [...filtered].sort((a, b) => {
    const emptyLast = (v: string | null | undefined) => (v == null || v === '') ? 1 : 0
    switch (effectiveSortKey) {
      case 'updated_desc': return (b.updated_at ?? b.created_at ?? '').localeCompare(a.updated_at ?? a.created_at ?? '')
      case 'created_asc':  return (a.created_at ?? '').localeCompare(b.created_at ?? '')
      case 'handover_desc':
      case 'handover_asc': {
        const el = emptyLast(a.handover_date) - emptyLast(b.handover_date)
        if (el !== 0) return el
        const cmp = (a.handover_date ?? '').localeCompare(b.handover_date ?? '')
        return effectiveSortKey === 'handover_asc' ? cmp : -cmp
      }
      case 'power_supply_start_desc':
      case 'power_supply_start_asc': {
        const el = emptyLast(a.power_supply_start_date) - emptyLast(b.power_supply_start_date)
        if (el !== 0) return el
        const cmp = (a.power_supply_start_date ?? '').localeCompare(b.power_supply_start_date ?? '')
        return effectiveSortKey === 'power_supply_start_asc' ? cmp : -cmp
      }
      case 'name_asc':
        return (a.plant_name || a.project_name).localeCompare(b.plant_name || b.project_name, 'ja')
      case 'project_no_asc': {
        const el = emptyLast(a.project_no) - emptyLast(b.project_no)
        if (el !== 0) return el
        return (a.project_no ?? '').localeCompare(b.project_no ?? '', 'ja', { numeric: true })
      }
      case 'created_desc':
      default:
        return (b.created_at ?? '').localeCompare(a.created_at ?? '')
    }
  })

  function openCreate() {
    setCustomerMode('existing')
    setSelectedCustomerId(customers.find(c => !c.archived_at)?.id ?? 0)
    setCustomerForm(emptyCustomerForm)
    setNewCustomerType('')
    setProjectForm(emptyProjectForm)
    setModal(true)
    setError('')
  }

  async function handleSave() {
    if (!projectForm.plant_name.trim()) { setError('発電所名は必須です'); return }
    setSaving(true)
    try {
      let customerId: number
      if (customerMode === 'existing') {
        if (!selectedCustomerId) { setError('顧客を選択してください'); setSaving(false); return }
        customerId = selectedCustomerId
      } else {
        if (!newCustomerType) { setError('個人または法人を選んでください'); return }
        const input = validateCustomerRegistration(customerForm)
        const signature=JSON.stringify(input)
        if(createdCustomer.current?.signature!==signature)createdCustomer.current={signature,id:(await createCustomer(input)).id}
        customerId = createdCustomer.current.id
      }
      // project_name は DB上 NOT NULL のため、発電所名と同期
      projectCreationKey.current??=crypto.randomUUID()
      await createProject({ ...projectForm, project_name: projectForm.plant_name, customer_id: customerId },projectCreationKey.current)
      projectCreationKey.current=null
      createdCustomer.current=null
      setModal(false)
      onReload()
      toast('案件を追加しました')
    } catch (e) {
      setError(errorDetail(e)||formErrorText(e))
    } finally {
      setSaving(false)
    }
  }

  function pf(key: keyof typeof emptyProjectForm) {
    return (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
      setProjectForm(f => ({ ...f, [key]: e.target.value }))
  }

  async function openArchivedProjects() {
    if (archiveLoading) return
    setArchiveList([])
    setArchiveError('')
    setArchiveLoading(true)
    try {
      setArchiveList(await getProjects(true))
    } catch (error) {
      setArchiveError(errorDetail(error) || '保管済みの発電所を読み込めませんでした。')
    } finally {
      setArchiveLoading(false)
    }
  }

  return (
    <>
      <div className="toolbar">
        <input
          className="search-input"
          type="search"
          aria-label="発電所一覧を検索"
          placeholder="発電所名・顧客名・住所・備考などで検索"
          value={search}
          onChange={e => setSearch(e.target.value)}
        />
        <select
          className="form-select"
          style={{ width: 'auto' }}
          value={effectiveSortKey}
          onChange={e => setSortKey(e.target.value as SortKey)}
          title="並び替え"
        >
          {sortOptions.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
        </select>
        <button className="btn btn-sub" onClick={() => void openArchivedProjects()}>保管済みの発電所</button>
        <button className="btn btn-main" onClick={openCreate}>＋ 新規案件登録</button>
      </div>

      <div className="card">
        <div className="table-meta">{filtered.length} 件</div>
        <table style={{ whiteSpace: 'nowrap' }}>
          <thead>
            <tr>
              <th>発電所名</th><th>顧客</th><th>都道府県</th><th>FIT</th>
              <th>委託先</th><th>引渡日</th><th>監視</th><th style={{ width: 48 }}></th>
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 && (
              <tr><td colSpan={8} className="empty-cell">該当する案件がありません</td></tr>
            )}
            {sorted.map(p => {
              const customer = p.customer_name
              return (
              <tr key={p.id} className="clickable-row" onClick={() => onViewDetail(p.id)}>
                <td>
                  <strong>{p.plant_name || p.project_name}</strong>
                  {p.project_no && <div style={{ fontSize: 11, color: '#64748b' }}>{p.project_no}</div>}
                </td>
                <td title={customer || undefined}>{truncate(customer)}</td>
                <td>{p.site_prefecture ?? '-'}</td>
                <td>{p.fit_period != null ? `${p.fit_period}円` : '-'}</td>
                <td title={p.subcontractor ?? undefined}>{truncate(p.subcontractor)}</td>
                <td>{p.handover_date ?? '-'}</td>
                <td title={p.monitoring_system ?? undefined}>{truncate(p.monitoring_system)}</td>
                <td>
                  <button
                    className="btn-icon"
                    title="削除"
                    aria-label={`${p.plant_name || p.project_name}（${customer}）の削除を確認`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setRemovalTarget(p)
                    }}
                  >🗑</button>
                </td>
              </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {removalTarget && <ProjectRemovalDialog
        project={removalTarget}
        projects={activeProjects}
        onClose={() => setRemovalTarget(null)}
        onArchived={() => {
          setRemovalTarget(null)
          onReload()
          toast('履歴を保管し、発電所を一覧から外しました')
        }}
      />}
      {archiveList && <Modal title="保管済みの発電所" width={680} closeDisabled={archiveLoading} onClose={() => setArchiveList(null)}>
        <FormError message={archiveError}/>
        {archiveLoading && <p role="status">読み込み中…</p>}
        {!archiveLoading && !archiveError && archiveList.length === 0 && <p>保管済みの発電所はありません。</p>}
        {archiveList.length > 0 && <table>
          <thead><tr><th scope="col">発電所名</th><th scope="col">保管時の顧客</th><th scope="col">保管日</th></tr></thead>
          <tbody>{archiveList.map(item => <tr key={item.id}>
            <td><button type="button" className="link-btn" onClick={() => { setArchiveList(null); onViewDetail(item.id) }}>{item.plant_name || item.project_name}</button></td>
            <td>{item.customer_name}</td>
            <td>{item.archived_at?.slice(0, 10)}</td>
          </tr>)}</tbody>
        </table>}
      </Modal>}
      {modal && (
        <Modal title="新規案件登録" onClose={() => setModal(false)} width={680}>
          <FormError message={error}/>

          <div className="form-section-title">顧客情報</div>
          <div className="radio-group">
            <label className="radio-label">
              <input type="radio" value="existing" checked={customerMode === 'existing'} onChange={() => setCustomerMode('existing')} />
              既存顧客を選択
            </label>
            <label className="radio-label">
              <input type="radio" value="new" checked={customerMode === 'new'} onChange={() => setCustomerMode('new')} />
              新規顧客を作成
            </label>
          </div>

          {customerMode === 'existing' ? (
            <div className="form-grid">
              <div style={{gridColumn:'1/-1'}}><CustomerPicker label="顧客を選択" value={selectedCustomerId?String(selectedCustomerId):''} onChange={value=>setSelectedCustomerId(Number(value))} customers={customers}/></div>
            </div>
          ) : (
            <div>
              <div className="form-section-title">新規顧客の種別</div>
              <div className="radio-group" role="group" aria-label="新規顧客の種別">
                <label className="radio-label"><input type="radio" name="new-project-customer-type" checked={newCustomerType==='individual'} onChange={()=>{setNewCustomerType('individual');setCustomerForm(f=>({...f,is_corporate:false,company_name:'',company_name_kana:''}));setError('')}}/>個人</label>
                <label className="radio-label"><input type="radio" name="new-project-customer-type" checked={newCustomerType==='corporate'} onChange={()=>{setNewCustomerType('corporate');setCustomerForm(f=>({...f,is_corporate:true}));setError('')}}/>法人</label>
              </div>
              {!newCustomerType&&<p>個人または法人を選んでから、顧客情報を入力してください。</p>}
              {newCustomerType&&<div className="form-grid">
              {customerForm.is_corporate&&<>
                <label className="form-label required">会社名<input className="form-input" required value={customerForm.company_name} onChange={e=>setCustomerForm(f=>({...f,company_name:e.target.value}))}/></label>
                <label className="form-label">会社名フリガナ<input className="form-input" value={customerForm.company_name_kana??''} onChange={e=>setCustomerForm(f=>({...f,company_name_kana:e.target.value}))}/></label>
              </>}
              <label className="form-label required">
                {customerForm.is_corporate?'担当者名':'顧客名（個人名）'}
                <input className="form-input" required value={customerForm.name} onChange={e => setCustomerForm(f => ({ ...f, name: e.target.value }))} />
              </label>
              <label className="form-label">{customerForm.is_corporate?'担当者フリガナ':'フリガナ'}<input className="form-input" value={customerForm.name_kana} onChange={e=>setCustomerForm(f=>({...f,name_kana:e.target.value}))}/></label>
              <label className="form-label">
                電話番号
                <input className="form-input" type="tel" value={customerForm.phone} onChange={e => setCustomerForm(f => ({ ...f, phone: e.target.value }))} />
              </label>
              <label className="form-label">
                メール
                <input className="form-input" type="email" value={customerForm.email} onChange={e => setCustomerForm(f => ({ ...f, email: e.target.value }))} />
              </label>
              </div>}
            </div>
          )}

          <div className="form-section-divider" />
          <div className="form-section-title">案件基本情報</div>
          <div className="form-grid">
            <label className="form-label required" style={{ gridColumn: '1/-1' }}>
              発電所名
              <input className="form-input" value={projectForm.plant_name} onChange={pf('plant_name')} />
            </label>
            <label className="form-label">
              案件番号
              <input className="form-input" value={projectForm.project_no} onChange={pf('project_no')} />
            </label>
            <label className="form-label">
              キー番号
              <input className="form-input" value={projectForm.key_number} onChange={pf('key_number')} />
            </label>
            <label className="form-label">
              都道府県
              <input className="form-input" value={projectForm.site_prefecture} onChange={pf('site_prefecture')} />
            </label>
            <label className="form-label" style={{ gridColumn: '1/-1' }}>
              設置住所
              <input className="form-input" value={projectForm.site_address} onChange={e => {
                const address = e.target.value
                setProjectForm(f => changeSiteAddress(f, address))
              }} />
            </label>
          </div>

          <div className="form-section-divider" />
          <div className="form-section-title">FIT・系統情報</div>
          <div className="form-grid">
            <label className="form-label">
              系統ID
              <input className="form-input" value={projectForm.grid_id} onChange={pf('grid_id')} />
            </label>
            <label className="form-label">
              系統認定日
              <input className="form-input" type="date" {...dateInputRange()} value={projectForm.grid_certified_at} onChange={pf('grid_certified_at')} />
            </label>
            <label className="form-label">
              FIT（円）
              <input className="form-input" type="number" min="0" value={projectForm.fit_period} onChange={pf('fit_period')} />
            </label>
            <label className="form-label">
              給電開始日
              <input className="form-input" type="date" {...dateInputRange()} value={projectForm.power_supply_start_date} onChange={pf('power_supply_start_date')} />
            </label>
            <label className="form-label">
              お客さま番号
              <input className="form-input" value={projectForm.customer_number} onChange={pf('customer_number')} />
            </label>
            <label className="form-label">
              発電地点特定番号
              <input className="form-input" value={projectForm.generation_point_id} onChange={pf('generation_point_id')} />
            </label>
          </div>

          <div className="form-section-divider" />
          <div className="form-section-title">販売情報</div>
          <div className="form-grid">
            <label className="form-label">
              引渡日
              <input className="form-input" type="date" {...dateInputRange()} value={projectForm.handover_date} onChange={pf('handover_date')} />
            </label>
            <label className="form-label">
              販売会社
              <input className="form-input" value={projectForm.sales_company} onChange={pf('sales_company')} />
            </label>
            <label className="form-label">
              紹介者
              <input className="form-input" value={projectForm.referrer} onChange={pf('referrer')} />
            </label>
            <label className="form-label">
              販売価格（円）
              <input className="form-input" type="number" min="0" value={projectForm.sales_price} onChange={pf('sales_price')} />
            </label>
          </div>

          <div className="form-section-divider" />
          <div className="form-section-title">遠隔監視</div>
          <div className="form-grid">
            <label className="form-label">
              監視システム
              <input className="form-input" placeholder="FusionSolar、エントリア 等" value={projectForm.monitoring_system} onChange={pf('monitoring_system')} />
            </label>
            <label className="form-label">
              監視ID
              <input className="form-input" value={projectForm.monitoring_id} onChange={pf('monitoring_id')} />
            </label>
            <label className="form-label" style={{ gridColumn: '1/-1' }}>
              備考
              <textarea className="form-input" rows={3} value={projectForm.notes} onChange={pf('notes')} style={{ resize: 'vertical' }} />
            </label>
          </div>

          <div className="modal-footer">
            <button className="btn btn-sub" onClick={() => setModal(false)}>キャンセル</button>
            <button className="btn btn-main" onClick={handleSave} disabled={saving}>
              {saving ? '保存中...' : '登録する'}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
