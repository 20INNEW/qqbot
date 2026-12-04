import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateImageTokens, estimateTextTokens, textWithinTokens } from '../src/token-estimate.js';

test('#1151: the cut prefix is the longest that fits, on whole code points', () => {
  assert.equal(textWithinTokens('汉字abcdef', 3), '汉字abc');
  assert.equal(textWithinTokens('汉字abcdef', 4), '汉字abcdef');
  assert.equal(textWithinTokens('😀😀😀', 1), '😀😀😀');
  assert.equal(textWithinTokens('全文', 0), '');
  for (const n of [0, 5, 17]) assert.ok(estimateTextTokens(textWithinTokens('混合 mixed 文本 text '.repeat(9), n)) <= n);
});

test('a phone screenshot fits the 128k backup window with room to spare (#70)', () => {
  const tokens = estimateImageTokens(1080, 2400);
  assert.ok(tokens > 1000 && tokens < 10_000, String(tokens));
  // Four such images plus the 32k reserve still fit where the old bytes-based check saw ~41M.
  assert.ok(4 * tokens + 32_768 < 128_000);
  assert.ok(estimateImageTokens(8000, 8000) < 6000, 'downscaling bounds any image');
  assert.equal(estimateImageTokens(0, 100), Number.POSITIVE_INFINITY, 'unreadable dimensions never pass');
});

test('Chinese text is counted per character, not per UTF-8 byte', () => {
  const chinese = '面经'.repeat(5000); // 10k characters, 30k UTF-8 bytes
  assert.equal(estimateTextTokens(chinese), 10_000);
  assert.ok(Buffer.byteLength(chinese) === 30_000);
  assert.equal(estimateTextTokens('abcdef'), 2);
  assert.equal(estimateTextTokens('你好 world'), 2 + Math.ceil(6 / 3));
});

test('a genuinely oversized context is still over half of a 128k window', () => {
  assert.ok(estimateTextTokens('x'.repeat(250_000)) > 64_000);
  assert.ok(estimateTextTokens('字'.repeat(70_000)) > 64_000);
});
