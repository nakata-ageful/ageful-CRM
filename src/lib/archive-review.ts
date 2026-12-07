import { supabase } from './supabase'

export type ArchiveDetails = Record<string, { count: number; items: string[] } | undefined>
export type CustomerArchiveReview = {
  customerId: number
  details: ArchiveDetails
  blockers: string[]
  token: string
}

export async function getProjectArchiveDetails(projectId: number): Promise<ArchiveDetails> {
  if (!supabase) throw Error('この環境では保管内容を確認できません。')
  const { data, error } = await supabase.rpc('archive_review_details', { p_customer: null, p_project: projectId })
  if (error) throw error
  if (!data) throw Error('保管内容を確認できませんでした。')
  return data as ArchiveDetails
}

export async function reviewCustomerArchive(customerId: number): Promise<CustomerArchiveReview> {
  if (!supabase) throw Error('この環境では保管内容を確認できません。')
  const { data, error } = await supabase.rpc('customer_archive_review', { p_customer: customerId })
  if (error) throw error
  if (data?.customerId !== customerId || !data.details || !Array.isArray(data.blockers) || !/^[a-f0-9]{64}$/.test(data.token)) {
    throw Error('保管内容を確認できませんでした。')
  }
  return data as CustomerArchiveReview
}

export async function confirmCustomerArchive(review: CustomerArchiveReview, key: string): Promise<void> {
  if (!supabase) throw Error('この環境では顧客を保管できません。')
  const { data, error } = await supabase.rpc('customer_archive_review', {
    p_customer: review.customerId, p_token: review.token, p_key: key,
  })
  if (error) throw error
  if (data?.archived !== true) throw Error('保管の結果を確認できませんでした。')
}
