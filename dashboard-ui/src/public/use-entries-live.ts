import { isObject } from '@/api'
import { useResource } from '@/use-resource'
import type { EntryStats } from '@/types'

/** The public entry counts for the home page. A failed or empty answer changes nothing else:
 * the layout and the navigation are the same either way (#900). */
export function useEntryStats(): EntryStats | undefined {
  return useResource<EntryStats>('/api/public/entry-stats', { publicOnly: true, validate: isObject }).data
}
