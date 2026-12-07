import { supabase } from './supabase'

export type ProjectRemovalReview = {
  projectId: number
  keepId: number
  projectName: string
  keepName: string
  counts: {
    contracts: number
    billing: number
    recipientPlans: number
    maintenance: number
    ownership: number
    lastTransferDate: string | null
    noteCorrections: number
    management: number
    todos: number
    prospects: number
  }
  blockers: string[]
  token: string
}

export async function reviewProjectRemoval(projectId: number, keepId: number): Promise<ProjectRemovalReview> {
  if (!supabase) throw Error('この環境では保管内容を確認できません。')
  const { data, error } = await supabase.rpc('project_removal_review', { p_project: projectId, p_keep: keepId })
  if (error) throw error
  if (data?.projectId !== projectId || data.keepId !== keepId || !data.counts || !Array.isArray(data.blockers) || !/^[a-f0-9]{64}$/.test(data.token)) {
    throw Error('保管内容を確認できませんでした。')
  }
  return data as ProjectRemovalReview
}

export async function confirmProjectRemoval(review: ProjectRemovalReview, key: string): Promise<void> {
  if (!supabase) throw Error('この環境では発電所を一覧から外せません。')
  const { data, error } = await supabase.rpc('project_removal_confirm', {
    p_project: review.projectId,
    p_keep: review.keepId,
    p_token: review.token,
    p_key: key,
  })
  if (error) throw error
  if (data !== true) throw Error('保管の結果を確認できませんでした。')
}
