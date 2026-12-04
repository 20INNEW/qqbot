import { hasItems } from '@/api'
import { useResource } from '@/use-resource'
import type { GroupReport, InterviewResults, PageData } from '@/types'
import { sectionOpen, type SectionOpen } from './nav-presence'

const probe = { publicOnly: true, validate: hasItems }

/** 面经 total > 0，周报最新一篇在 14 天内。两个请求都走现成的公开列表。 */
export function useSectionOpen(environment: unknown, search: string): SectionOpen {
  const interviews = useResource<InterviewResults>('/api/public/interviews?page=1', probe)
  const reports = useResource<PageData<GroupReport>>('/api/public/reports?page=1&pageSize=1&kind=weekly', probe)
  return sectionOpen({ search, environment, interviews, reports, now: new Date() })
}
