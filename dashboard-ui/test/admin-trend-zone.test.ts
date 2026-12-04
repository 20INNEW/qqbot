/** Empty trend copy helpers (#1083). (DAY_ZONE calendar pinning lives in test/dashboard-stats-daily.ts.) */
import test from 'node:test'
import assert from 'node:assert/strict'
import { adminTrendEmpty } from '../src/admin/trend-empty.ts'

test('admin empty trend copy separates a quiet range from a summary that was not produced', () => {
  assert.equal(adminTrendEmpty({}), '统计尚未产出')
  assert.equal(adminTrendEmpty({ rollup: 'unproduced', latestDay: null }), '统计尚未产出')
  assert.equal(adminTrendEmpty({ rollup: 'unproduced', latestDay: '2026-08-01' }), '统计尚未产出（最近一行：2026-08-01）')
  assert.equal(adminTrendEmpty({ rollup: 'empty', latestDay: '2026-09-15' }), '此范围内没有记录')
  assert.equal(adminTrendEmpty({ latestDay: '2026-08-01' }), '统计尚未产出（最近一行：2026-08-01）')
})
