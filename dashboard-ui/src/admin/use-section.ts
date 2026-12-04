import { useMemo } from 'react'
import { useResource } from '../use-resource.ts'
import { metricsPath, type MetricsSection } from './metrics-client.ts'

/** Fetch one `/api/admin/metrics` section in the shape the Worker sends and hand the cards the envelope (#1215). */
export function useSection<Wire, Body>(
  section: MetricsSection, from: string, to: string, ready: boolean,
  validate: (value: unknown) => value is Wire, normalize: (wire: Wire) => Body,
) {
  const res = useResource<Wire>(ready ? metricsPath(section, from, to) : null, { validate })
  const data = useMemo(() => res.data === undefined ? undefined : normalize(res.data), [res.data])
  return { ...res, data }
}
