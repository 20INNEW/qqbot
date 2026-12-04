// #1460: 站内每个页面都要在站点知识库（src/site-knowledge.ts，网页和 QQ 的夹夹共用）里有条目，或写明为什么不用。
// 新增页面却没更新知识库，这里就会失败；UI-only 的 PR 也会跑到这条（根目录测试会被跳过）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { PUBLIC_ROUTE_PATHS } from '../src/public/route.ts'
import { NOT_DOCUMENTED, SITE_ENTRIES } from '../../src/site-knowledge.ts'

// Pages matched by a pattern instead of PUBLIC_ROUTE_PATHS.
const patterned = ['/topics', '/weekly', '/u']

test('route.ts page table is found', () => assert(PUBLIC_ROUTE_PATHS.length >= 15 && PUBLIC_ROUTE_PATHS.includes('/account/bind'), PUBLIC_ROUTE_PATHS.join()))

test('every site page is in the site knowledge base or says why not', () => {
  const covered = new Set(SITE_ENTRIES.flatMap(e => e.paths))
  const missing = [...PUBLIC_ROUTE_PATHS, ...patterned].filter(p => !covered.has(p) && !(p in NOT_DOCUMENTED))
  assert.deepEqual(missing, [], `这些页面没有写进 src/site-knowledge.ts：加条目（或在 paths 里补上），再运行 pnpm site-knowledge；确实不用写的加进 NOT_DOCUMENTED 并写理由`)
})

test('entries and exceptions only name pages that exist', () => {
  const known = new Set([...PUBLIC_ROUTE_PATHS, ...patterned])
  const stale = [...SITE_ENTRIES.flatMap(e => e.paths), ...Object.keys(NOT_DOCUMENTED)].filter(p => !known.has(p))
  assert.deepEqual(stale, [], '知识库里写了已经不存在的页面')
})
