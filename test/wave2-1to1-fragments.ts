// #1772 Step 1: consolidation of 10 zero-rebuild 1:1 fragment/redundant tables into their parent tables.
// Verifies idempotent 0096 backfill, atomic CAS invariants, terminal lease cleanup, unified image window, and query plans.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { d1Sql, nodeSql } from '../src/db/sql.js';
import { fakeD1 } from './fake-d1.js';
import { openMigratedDb } from './helpers/migrated-d1.js';
import { accountDb } from '../src/accounts/account-db.js';
import { BindingService, CONFIRM_TTL_MS } from '../src/accounts/binding.js';
import { markSeen, seenAt } from '../src/accounts/workspace-index.js';
import {
  approveInterview, beginInterview, claimInterviewReview, finishInterview, hideInterview, holdInterview,
  interviewStatuses, releaseInterviewReview,
} from '../src/forms/interview-db.js';
import { LATEST_OWN, MessageImages } from '../src/group-agent/message-images.js';
import { RECENT_IMAGE_MAX_AGE_MS } from '../src/recent-image-rules.js';
import { readNicknameMaps } from '../src/dashboard/nicknames.js';
import { recoverRunSql } from '../src/dashboard/cloud-reports.js';
import { stateSql } from '../scripts/cloud-report-recover.js';

const DIR = 'gateway/migrations';
const MIGRATIONS = fs.readdirSync(DIR).filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
const T = '2026-10-20T00:00:00.000Z';

function dbBefore0096(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const file of MIGRATIONS) {
    if (file.startsWith('0096_')) break;
    db.exec(fs.readFileSync(path.join(DIR, file), 'utf8'));
  }
  return db;
}

test('#1772 Step 1: 0096 backfills all 9 altered/merged tables cleanly, skips terminal interview leases, and leaves legacy tables & knowledge_gap_status intact', async () => {
  const db = dbBefore0096();

  // 2. member_nicks -> dashboard_pseudonyms.nick
  db.prepare('INSERT INTO dashboard_pseudonyms (hash, seq) VALUES (?, 1), (?, 2)').run('a'.repeat(16), 'b'.repeat(16));
  db.prepare("INSERT INTO member_nicks (label, nick) VALUES ('群友1', '合成昵称甲')").run();

  // 3. user_visits -> users.last_visit_at
  db.prepare("INSERT INTO users (id, email, created_at, status) VALUES ('u1', 'u1@example.org', ?, 'active'), ('u2', 'u2@example.org', ?, 'active')").run(T, T);
  db.prepare("INSERT INTO user_visits (user_id, seen_at) VALUES ('u1', '2026-10-21T01:00:00.000Z')").run();

  // 4. bind_confirmations -> binding_codes(pending_qq_id, confirm_expires_at)
  db.prepare("INSERT INTO binding_codes (code_hash, user_id, created_at, expires_at, used) VALUES ('code-1', 'u1', ?, '2026-10-20T00:10:00.000Z', 0)").run(T);
  db.prepare("INSERT INTO bind_confirmations (code_hash, qq_id, expires_at) VALUES ('code-1', 123456, '2026-10-20T00:05:00.000Z')").run();

  // 5. interview_review_leases -> interview_submissions(review_token, review_deadline)
  db.prepare("INSERT INTO interview_submissions (id, request, scope, owner, raw, state, reason, created) VALUES ('iv-pending', 'req-1', 's', 100, '{}', 'pending', 'processing', 1000)").run();
  db.prepare("INSERT INTO interview_submissions (id, request, scope, owner, raw, state, reason, created) VALUES ('iv-done', 'req-2', 's', 100, '{}', 'published', 'ok', 1000)").run();
  db.prepare("INSERT INTO interview_review_leases (id, token, deadline) VALUES ('iv-pending', 'tok-1', 999999), ('iv-done', 'tok-leak', 999999)").run();

  // 6 & 7. entry_pending + entry_nominations -> entries
  db.prepare(`INSERT INTO entries (id, title, conclusion, points, type, as_of, status, featured, created_at, updated_at)
    VALUES ('e1', '标题一', '结论一', '[]', 'method', '2026-10-01', 'published', 0, ?, ?)`).run(T, T);
  db.prepare("INSERT INTO entry_pending (entry_id, payload, summary, at) VALUES ('e1', '{\"id\":\"e1\"}', '待审更新', '2026-10-21T02:00:00.000Z')").run();
  db.prepare("INSERT INTO entry_nominations (entry_id, reason, nominated_at, decision, decided_at) VALUES ('e1', '值得精选', '2026-10-21T03:00:00.000Z', 'confirmed', '2026-10-21T04:00:00.000Z')").run();

  // 8. dashboard_knowledge_keys -> dashboard_knowledge_items.dedupe_key
  db.prepare("INSERT INTO dashboard_knowledge_items (id, created_at, kind, topic, summary, confidence, source_refs) VALUES ('k1', ?, 'qa', '主题', '摘要', 'high', '[]')").run(T);
  db.prepare("INSERT INTO dashboard_knowledge_keys (dedupe_key, item_id) VALUES (?, 'k1')").run('1'.repeat(16));

  // 9. group_recent_images -> group_message_images (object format + legacy array format + existing row preserved)
  const at1 = Date.parse('2026-10-20T04:00:00.000Z');
  const at2 = Date.parse('2026-10-20T04:01:00.000Z');
  db.prepare("INSERT INTO group_message_images (group_id, message_id, file, user_id, at, epoch, r2_key, reason) VALUES ('20002', '9001', 'keep.png', '30003', ?, 0, 'group-images/20002/' || ?, NULL)").run(at1, 'a'.repeat(64));
  db.prepare("INSERT INTO group_recent_images (group_id, user_id, at, epoch, files) VALUES ('20002', '30003', ?, 0, ?), ('20002', '30004', ?, 0, ?)")
    .run(at1, JSON.stringify({ message: '9001', files: ['keep.png', 'added.png'] }), at2, JSON.stringify(['legacy.png']));

  // 10. cloud_report_deliveries -> cloud_report_runs(delivery_*)
  db.prepare("INSERT INTO cloud_report_runs (window_key, kind, from_day, to_day, group_id, report_id, status, published, updated_at) VALUES ('daily-2026-10-20', 'daily', '2026-10-20', '2026-10-20', 20002, ?, 'review_accepted', 1, ?)").run('a'.repeat(64), T);
  db.prepare("INSERT INTO cloud_report_deliveries (window_key, target, report_id, delivery_id, group_id, payload_hash, state, attempts, message_id, reason, updated_at) VALUES ('daily-2026-10-20', 'qq', ?, 'del-1', 20002, ?, 'sent', 1, '7777', NULL, '2026-10-21T05:00:00.000Z')").run('a'.repeat(64), 'b'.repeat(64));

  // Apply 0096
  db.exec(fs.readFileSync(path.join(DIR, '0096_consolidate_wave2_1to1_fragments.sql'), 'utf8'));

  // Verify backfilled rows
  assert.deepEqual(
    (db.prepare('SELECT seq, nick FROM dashboard_pseudonyms ORDER BY seq').all() as { seq: number; nick: string | null }[]).map(r => ({ ...r })),
    [{ seq: 1, nick: '合成昵称甲' }, { seq: 2, nick: null }],
  );
  const maps = await readNicknameMaps(nodeSql(db));
  assert.equal(maps.toNickname.get('群友1'), '合成昵称甲');

  assert.equal(await seenAt({ sql: nodeSql(db) }, 'u1'), '2026-10-21T01:00:00.000Z');
  assert.equal(await seenAt({ sql: nodeSql(db) }, 'u2'), undefined);
  await markSeen({ sql: nodeSql(db) }, 'u2', '2026-10-22T00:00:00.000Z');
  assert.equal(await seenAt({ sql: nodeSql(db) }, 'u2'), '2026-10-22T00:00:00.000Z');

  assert.deepEqual(
    { ...db.prepare("SELECT pending_qq_id, confirm_expires_at FROM binding_codes WHERE code_hash = 'code-1'").get() },
    { pending_qq_id: 123456, confirm_expires_at: '2026-10-20T00:05:00.000Z' },
  );

  assert.deepEqual(
    (db.prepare('SELECT id, review_token, review_deadline FROM interview_submissions ORDER BY id').all() as any[]).map(r => ({ ...r })),
    [
      { id: 'iv-done', review_token: null, review_deadline: null },
      { id: 'iv-pending', review_token: 'tok-1', review_deadline: 999999 },
    ],
  );

  assert.deepEqual(
    { ...db.prepare("SELECT pending_payload, pending_summary, pending_at, nomination_reason, nominated_at, nomination_decision, nomination_decided_at FROM entries WHERE id = 'e1'").get() },
    {
      pending_payload: '{"id":"e1"}',
      pending_summary: '待审更新',
      pending_at: '2026-10-21T02:00:00.000Z',
      nomination_reason: '值得精选',
      nominated_at: '2026-10-21T03:00:00.000Z',
      nomination_decision: 'confirmed',
      nomination_decided_at: '2026-10-21T04:00:00.000Z',
    },
  );

  assert.equal((db.prepare("SELECT dedupe_key FROM dashboard_knowledge_items WHERE id = 'k1'").get() as { dedupe_key: string }).dedupe_key, '1'.repeat(16));

  const imgRows = (db.prepare('SELECT message_id, file, user_id, r2_key, reason FROM group_message_images ORDER BY user_id, file').all() as any[]).map(r => ({ ...r }));
  assert.deepEqual(imgRows, [
    { message_id: '9001', file: 'added.png', user_id: '30003', r2_key: null, reason: 'migrated_recent' },
    { message_id: '9001', file: 'keep.png', user_id: '30003', r2_key: `group-images/20002/${'a'.repeat(64)}`, reason: null },
    { message_id: `n:${at2}`, file: 'legacy.png', user_id: '30004', r2_key: null, reason: 'migrated_recent' },
  ]);

  assert.deepEqual(
    { ...db.prepare("SELECT delivery_report_id, delivery_id, delivery_payload_hash, delivery_state, delivery_attempts, delivery_message_id, delivery_reason, delivery_updated_at FROM cloud_report_runs WHERE window_key = 'daily-2026-10-20'").get() },
    {
      delivery_report_id: 'a'.repeat(64),
      delivery_id: 'del-1',
      delivery_payload_hash: 'b'.repeat(64),
      delivery_state: 'sent',
      delivery_attempts: 1,
      delivery_message_id: '7777',
      delivery_reason: null,
      delivery_updated_at: '2026-10-21T05:00:00.000Z',
    },
  );

  // Verify Step 1 leaves all 10 legacy tables AND knowledge_gap_status untouched
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(r => r.name));
  for (const kept of [
    'public_sources', 'member_nicks', 'user_visits', 'bind_confirmations', 'interview_review_leases',
    'entry_pending', 'entry_nominations', 'dashboard_knowledge_keys', 'group_recent_images', 'cloud_report_deliveries',
    'knowledge_gap_status',
  ]) {
    assert.ok(tables.has(kept), `Step 1 must not drop ${kept}`);
  }
  db.close();
});

test('#1772: binding_codes preserves atomic CAS confirmation and partial unique pending_qq_id', async () => {
  const db = openMigratedDb();
  const sql = d1Sql(fakeD1(db));
  const store = accountDb(sql);
  let now = Date.parse('2026-10-20T00:00:00.000Z');
  const binder = new BindingService(store, 's'.repeat(43), async () => true, () => now);
  db.prepare("INSERT INTO users(id, email, created_at, status) VALUES ('u1', 'a@example.org', ?, 'active'), ('u2', 'b@example.org', ?, 'active')").run(T, T);

  const started1 = await binder.start('u1') as { status: 'ok'; code: string };
  const started2 = await binder.start('u2') as { status: 'ok'; code: string };
  assert.equal(await binder.awaitingConfirm('u1'), false);

  // Claim code 1, then re-claim code 2 with the same QQ: code 1's pending_qq_id is cleared atomically.
  await binder.handleMessage(123456, started1.code);
  assert.equal(await binder.awaitingConfirm('u1'), true);
  assert.equal(await binder.intercepts(123456, '确认'), true);
  await binder.handleMessage(123456, started2.code);
  assert.equal(await binder.awaitingConfirm('u1'), false);
  assert.equal(await binder.awaitingConfirm('u2'), true);

  // Concurrent double confirm: exactly one wins, second returns null.
  const [r1, r2] = await Promise.all([binder.handleMessage(123456, '确认'), binder.handleMessage(123456, '确认')]);
  const nonNull = [r1, r2].filter(Boolean);
  assert.equal(nonNull.length, 1);
  assert.match(nonNull[0]!, /绑定成功/);
  assert.equal(await binder.intercepts(123456, '确认'), false);

  // Expired confirmation returns timeout and clears pending_qq_id.
  const started3 = await binder.start('u1') as { status: 'ok'; code: string };
  await binder.handleMessage(654321, started3.code);
  now += CONFIRM_TTL_MS + 1;
  const expired = await binder.handleMessage(654321, '确认');
  assert.match(expired ?? '', /超时|过期/);
  assert.equal(await binder.handleMessage(654321, '确认'), null);
  db.close();
});

test('#1772: interview_submissions enforces atomic CAS review lease and clears lease on terminal states', async () => {
  const db = openMigratedDb();
  const sql = nodeSql(db);
  const draft = { title: '一面经验', company: '某厂', role: '后端', round: '一面', date: '2026-10', questions: ['问了索引'], reverseQuestions: [], experience: ['准备充分'] };

  // 1. Atomic CAS claim + release + finish clears lease
  const { row: r1 } = await beginInterview(sql, 'g1', 1001, 'msg-1', 'raw-1', 1000);
  assert.equal(await claimInterviewReview(sql, r1.id, 'tok-a', Date.now() + 60_000), true);
  assert.equal(await claimInterviewReview(sql, r1.id, 'tok-b', Date.now() + 60_000), false, 'second claim must fail');
  assert.equal((await interviewStatuses(sql, 'g1', 1001))[0]?.reason, 'processing');
  await releaseInterviewReview(sql, r1.id, 'wrong-tok');
  assert.equal(await claimInterviewReview(sql, r1.id, 'tok-b', Date.now() + 60_000), false, 'wrong token cannot release');
  await finishInterview(sql, r1.id, draft, 'ok');
  assert.deepEqual(
    { ...db.prepare('SELECT state, review_token, review_deadline FROM interview_submissions WHERE id = ?').get(r1.id) },
    { state: 'published', review_token: null, review_deadline: null },
  );

  // 2. holdInterview clears lease, approveInterview keeps it cleared
  const { row: r2 } = await beginInterview(sql, 'g1', 1001, 'msg-2', 'raw-2', 2000);
  assert.equal(await claimInterviewReview(sql, r2.id, 'tok-2', Date.now() + 60_000), true);
  await holdInterview(sql, r2.id, draft, 'uncertain_privacy');
  assert.deepEqual(
    { ...db.prepare('SELECT state, review_token, review_deadline FROM interview_submissions WHERE id = ?').get(r2.id) },
    { state: 'hidden', review_token: null, review_deadline: null },
  );
  assert.equal(await approveInterview(sql, r2.id), true);
  assert.deepEqual(
    { ...db.prepare('SELECT state, review_token, review_deadline FROM interview_submissions WHERE id = ?').get(r2.id) },
    { state: 'published', review_token: null, review_deadline: null },
  );

  // 3. hideInterview clears lease on pending submission
  const { row: r3 } = await beginInterview(sql, 'g1', 1001, 'msg-3', 'raw-3', 3000);
  assert.equal(await claimInterviewReview(sql, r3.id, 'tok-3', Date.now() + 60_000), true);
  assert.equal(await hideInterview(sql, r3.id, 'g1', 1001), true);
  assert.deepEqual(
    { ...db.prepare('SELECT state, review_token, review_deadline FROM interview_submissions WHERE id = ?').get(r3.id) },
    { state: 'withdrawn', review_token: null, review_deadline: null },
  );
  db.close();
});

test('#1772: group_message_images handles null message_id, 10-min window, and indexed LATEST_OWN query plan', async () => {
  const db = openMigratedDb();
  const sql = nodeSql(db);
  const images = new MessageImages(sql);
  const t0 = Date.parse('2026-10-20T04:00:00.000Z');

  // Event without message_id is recorded with synthetic key and returned without messageId within 10 minutes.
  const recorded = await images.record({
    post_type: 'message', message_type: 'group', group_id: 20002, user_id: 30003, self_id: 10001,
    message: [{ type: 'image', data: { file: 'no-id-1.png' } }, { type: 'image', data: { file_id: 'no-id-2.png' } }],
  }, t0);
  assert.equal(recorded, true);
  assert.deepEqual(await images.recentOwn('20002', '30003', t0 + 60_000), { files: ['no-id-1.png', 'no-id-2.png'] });
  assert.deepEqual(await images.recentOwn('20002', '30003', t0 + RECENT_IMAGE_MAX_AGE_MS + 1), { files: [] });
  // Legacy group_recent_images was dropped in 0099.
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'group_recent_images'").get(), undefined);

  // Query plan for LATEST_OWN uses group_message_images_user index with zero bare SCAN (only final <=3-row rowid sort).
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${LATEST_OWN}`).all('20002', '30003', t0, 'group:20002', '20002', '30003', t0, 'group:20002') as { detail: string }[]).map(r => r.detail);
  assert.ok(plan.every(s => !/^SCAN /.test(s)), `unexpected SCAN: ${plan.join(' | ')}`);
  assert.ok(plan.filter(s => s.includes('group_message_images_user')).length === 2, `expected group_message_images_user in both outer & subquery: ${plan.join(' | ')}`);

  // Verify cloud-report-recover stateSql & recoverRunSql on consolidated columns
  db.prepare("INSERT INTO cloud_report_runs (window_key, kind, from_day, to_day, group_id, status, reason, published, updated_at) VALUES ('daily-2026-10-20', 'daily', '2026-10-20', '2026-10-20', 20002, 'failed', 'err', 0, ?)").run(T);
  assert.equal((db.prepare(stateSql('daily-2026-10-20')).get() as { deliveries: number }).deliveries, 0);
  db.prepare("UPDATE cloud_report_runs SET delivery_state = 'failed', delivery_attempts = 1 WHERE window_key = 'daily-2026-10-20'").run();
  assert.equal((db.prepare(stateSql('daily-2026-10-20')).get() as { deliveries: number }).deliveries, 1);
  assert.equal((db.prepare(recoverRunSql('daily-2026-10-20', T)).run() as { changes: number }).changes, 0);
  db.close();
});
