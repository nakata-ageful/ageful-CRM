import { useRef, useState } from 'react'
import type { ProjectRow } from '../types'
import { errorDetail } from '../lib/form-error'
import { confirmProjectRemoval, reviewProjectRemoval, type ProjectRemovalReview } from '../lib/project-removal'
import { FormError } from './FormError'
import { Modal } from './Modal'

const projectName = (project: ProjectRow) => project.plant_name || project.project_name
const projectLabel = (project: ProjectRow) => `${projectName(project)} ／ ${project.customer_name} ／ ID ${project.id}`
const normalize = (value: string) => value.normalize('NFKC').replace(/\s/g, '').toLowerCase()

type Props = {
  project: ProjectRow
  projects: ProjectRow[]
  onClose: () => void
  onArchived: () => void
}

export function ProjectRemovalDialog({ project, projects, onClose, onArchived }: Props) {
  const [selectedKeepId, setSelectedKeepId] = useState('')
  const [confirmation, setConfirmation] = useState<{ review: ProjectRemovalReview; key: string } | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const targetName = normalize(projectName(project))
  const sameName = (candidate: ProjectRow) => normalize(projectName(candidate)) === targetName
  const candidates = projects.filter(candidate => candidate.id !== project.id && !candidate.archived_at).sort((a, b) =>
    Number(sameName(b)) - Number(sameName(a)) || projectName(a).localeCompare(projectName(b), 'ja'),
  )
  const matches = candidates.filter(sameName)
  const targetAddress = normalize(project.site_address ?? '')
  const matchAddress = normalize(matches[0]?.site_address ?? '')
  const automatic = matches.length === 1 && (!targetAddress || !matchAddress || targetAddress === matchAddress)
    ? matches[0] : undefined
  const keepId = automatic?.id ?? candidates.find(candidate => String(candidate.id) === selectedKeepId)?.id
  const review = confirmation?.review.keepId === keepId ? confirmation?.review : undefined

  async function checkHistory() {
    if (!keepId || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      setConfirmation({ review: await reviewProjectRemoval(project.id, keepId), key: crypto.randomUUID() })
    } catch (error) {
      setError(errorDetail(error) || '保管内容を確認できませんでした。')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  async function archive() {
    if (!confirmation || !review || !agreed || review.blockers.length || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await confirmProjectRemoval(confirmation.review, confirmation.key)
      onArchived()
    } catch (error) {
      setError(errorDetail(error) || '保管できませんでした。')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return <Modal title="重複した発電所を一覧から削除" width={640} onClose={onClose} closeDisabled={busy}>
    <div className="standard-editor">
      <FormError message={error}/>
      <p><strong>一覧から外す発電所</strong><br/>{projectLabel(project)}</p>
      {!automatic && candidates.length > 0 && <label>
        <strong>保管後に参照する発電所</strong>
        <select className="form-select" value={selectedKeepId} disabled={busy} onChange={event => {
          setSelectedKeepId(event.target.value)
          setConfirmation(null)
          setAgreed(false)
          setError('')
        }}>
          <option value="">発電所を選択</option>
          {candidates.map(candidate => <option key={candidate.id} value={candidate.id}>{projectLabel(candidate)}</option>)}
        </select>
      </label>}
      {candidates.length === 0 && <p>対応する発電所が一覧にないため、重複として保管できません。</p>}
      {review && <>
        <table>
          <caption>一覧から外す発電所の記録</caption>
          <tbody>
            <tr><th scope="row">所有者変更</th><td>{review.counts.ownership}件{review.counts.lastTransferDate && `（直近の変更日 ${review.counts.lastTransferDate}）`}</td></tr>
            <tr><th scope="row">履歴の確認内容の訂正</th><td>{review.counts.noteCorrections}件</td></tr>
            <tr><th scope="row">契約／請求・入金</th><td>{review.counts.contracts}件 ／ {review.counts.billing}件</td></tr>
            <tr><th scope="row">請求先の紐付け</th><td>{review.counts.recipientPlans}件</td></tr>
            <tr><th scope="row">保守対応・定期保守／管理履歴</th><td>{review.counts.maintenance}件 ／ {review.counts.management}件</td></tr>
            <tr><th scope="row">Todo／見込み管理</th><td>{review.counts.todos}件 ／ {review.counts.prospects}件</td></tr>
          </tbody>
        </table>
        {review.blockers.length > 0
          ? <p role="status">一覧から外せません。確認が必要な項目は「{review.blockers.join('、')}」です。</p>
          : <>
            <p role="status"><strong>保管できます。</strong> 実行後は「保管済みの発電所」から発電所情報や履歴を確認できます。</p>
            <label><input type="checkbox" checked={agreed} disabled={busy} onChange={event => setAgreed(event.target.checked)}/> 対象の発電所と保管内容を確認しました</label>
          </>}
      </>}
      <div className="modal-footer">
        <button type="button" className="btn btn-sub" disabled={busy} onClick={onClose}>キャンセル</button>
        <button type="button" className="btn btn-sub" disabled={!keepId || busy} onClick={() => {
          setAgreed(false)
          setConfirmation(null)
          void checkHistory()
        }}>{review ? '再確認' : '保管内容を確認'}</button>
        {review && review.blockers.length === 0 && <button type="button" className="btn btn-danger" disabled={!agreed || busy} onClick={() => void archive()}>
          履歴を保管して一覧から削除
        </button>}
      </div>
    </div>
  </Modal>
}
