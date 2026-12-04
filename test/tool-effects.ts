import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolEffects } from '../src/tool-effects.js';

test('completed reads permit retry; write/unknown are monotonic across later reads and attempts', () => {
  for (const unsafe of ['write','unknown'] as const) {
    const effects = new ToolEffects(), a = effects.attempt();
    a.notice('read'); a.start('read','read')(true);
    assert(effects.snapshot().replayAllowed);
    a.start('unsafe',unsafe)(true); a.start('last','read')(true);
    assert.equal(effects.snapshot().effects,unsafe); assert(!effects.snapshot().replayAllowed);
    a.close(); const b=effects.attempt(); b.start('read','read')(true);
    assert.equal(effects.snapshot().effects,unsafe); assert(!effects.snapshot().replayAllowed);
  }
});
test('parallel reads must all settle; unknown SDK notice and failed read block replay', () => {
  const effects=new ToolEffects(), a=effects.attempt();
  const first=a.start('first','read'), second=a.start('second','read');
  second(true); assert(!effects.snapshot().replayAllowed); first(true); assert(effects.snapshot().replayAllowed);
  a.notice('validation-failed'); assert(!effects.snapshot().replayAllowed); assert.equal(effects.snapshot().effects,'unknown');
  const failed=new ToolEffects(); failed.attempt().start('failed','read')(false);
  assert.equal(failed.snapshot().effects,'read'); assert(!failed.snapshot().replayAllowed);
});
test('closure fences late completion and duplicate IDs cannot replace writes', () => {
  const effects=new ToolEffects(), a=effects.attempt(), late=a.start('pending','read');
  a.close(); late(true); a.notice('late');
  assert.equal(effects.snapshot().pending,1); assert(!effects.snapshot().replayAllowed);
  assert.throws(()=>a.start('late','read'));
  const other=new ToolEffects(), b=other.attempt(); b.start('same','write')(true);
  assert.throws(()=>b.start('same','read')); assert.equal(other.snapshot().effects,'write'); assert(!other.snapshot().replayAllowed);
  const pending=new ToolEffects(), c=pending.attempt(), finish=c.start('same','write');
  assert.throws(()=>c.start('same','read'));finish(true);assert(pending.snapshot().failed);
});

test('idempotent external lookups (web_search etc.) keep the backup model available', () => {
  const effects = new ToolEffects(); const attempt = effects.attempt();
  const tool = {};
  attempt.start('search-1', 'external_read', tool)(true);
  attempt.start('read-1', 'read')(true);
  const snap = effects.snapshot();
  assert.equal(snap.effects, 'read');
  assert.equal(snap.replayAllowed, true);
  assert.equal(snap.completedReads, 2);
  assert.ok(effects.hasCompletedRead(tool));
  const failed = new ToolEffects(); failed.attempt().start('search-2', 'external_read')(false);
  assert.equal(failed.snapshot().replayAllowed, false, 'a failed lookup still blocks replay');
});
