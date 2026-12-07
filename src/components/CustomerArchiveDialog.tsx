import { useEffect, useRef, useState } from 'react'
import type { Customer } from '../types'
import { confirmCustomerArchive, reviewCustomerArchive, type CustomerArchiveReview } from '../lib/archive-review'
import { customerDisplayName } from '../lib/customer-search'
import { errorDetail } from '../lib/form-error'
import { ArchiveReviewDetails } from './ArchiveReviewDetails'
import { FormError } from './FormError'
import { Modal } from './Modal'

export function CustomerArchiveDialog({ customer, onClose, onArchived }: {
  customer: Customer
  onClose: () => void
  onArchived: () => void
}) {
  const [confirmation, setConfirmation] = useState<{ review: CustomerArchiveReview; key: string } | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const review = confirmation?.review

  useEffect(() => {
    let active = true
    reviewCustomerArchive(customer.id).then(review => {
      if (active) setConfirmation({ review, key: crypto.randomUUID() })
    }).catch(error => {
      if (active) setError(errorDetail(error) || '保管内容を確認できませんでした。')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [customer.id, refresh])

  async function archive() {
    if (!confirmation || confirmation.review.blockers.length || !confirmed || inFlight.current) return
    inFlight.current = true
    setSaving(true)
    setError('')
    try {
      await confirmCustomerArchive(confirmation.review, confirmation.key)
      onArchived()
    } catch (error) {
      setError(errorDetail(error) || '保管できませんでした。')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return <Modal title="顧客を一覧から削除" onClose={onClose} closeDisabled={saving}>
    <div className="standard-editor">
      <p><strong>{customerDisplayName(customer)}</strong> ／ 顧客ID {customer.id}</p>
      <FormError message={error}/>
      {loading && <p role="status">保管内容を確認しています…</p>}
      {review && <>
        <ArchiveReviewDetails details={review.details}/>
        {review.blockers.length > 0
          ? <p role="status">一覧から外す前に「{review.blockers.join('、')}」を確認してください。</p>
          : <>
            <p role="status">顧客情報と関連する記録は「保管済みの顧客」から確認できます。</p>
            <label><input type="checkbox" checked={confirmed} disabled={saving} onChange={event => setConfirmed(event.target.checked)}/> 顧客と保管内容を確認しました</label>
          </>}
      </>}
      <div className="modal-footer">
        <button type="button" className="btn btn-sub" onClick={onClose} disabled={saving}>キャンセル</button>
        {error && <button type="button" className="btn btn-sub" disabled={saving || loading} onClick={() => {
          setConfirmation(null)
          setConfirmed(false)
          setError('')
          setLoading(true)
          setRefresh(current => current + 1)
        }}>再確認</button>}
        {review && review.blockers.length === 0 && <button type="button" className="btn btn-danger" disabled={!confirmed || saving} onClick={() => void archive()}>
          保管して一覧から削除
        </button>}
      </div>
    </div>
  </Modal>
}
