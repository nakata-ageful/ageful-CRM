import type { ArchiveDetails } from '../lib/archive-review'

const labels = {
  projects: '発電所',
  contracts: '契約情報',
  billing: '請求・入金',
  recipientPlans: '請求先の紐付け',
  maintenance: '保守',
  ownership: '所有者変更',
  noteCorrections: '履歴の訂正',
  management: '管理履歴',
  todos: 'Todo',
  prospects: '見込み管理',
  attachments: '添付ファイル',
}

export function ArchiveReviewDetails({ details }: { details: ArchiveDetails }) {
  const sections = Object.entries(labels).flatMap(([key, label]) => {
    const information = details[key]
    return information?.count ? [{ key, label, ...information }] : []
  })
  if (!sections.length) return <p>関連する記録はありません。</p>
  return <div aria-label="保管する記録">
    {sections.map(({ key, label, count, items }) => <details key={key}>
      <summary>{label} {count}件</summary>
      <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
      {count > items.length && <p>ほか {count - items.length} 件</p>}
    </details>)}
  </div>
}
