// 公开页共用导航（#1446）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { PUBLIC_NAV_LINKS, publicNavHtml } from '../lib/public-nav.js';
import { SPA_ROUTES } from '../lib/spa-routes.js';

test('public nav: every link is a public SPA page, none needs login', () => {
  for (const { href } of PUBLIC_NAV_LINKS) assert.ok(SPA_ROUTES.includes(href), href);
  assert.ok(PUBLIC_NAV_LINKS.every(({ href }) => !/^\/(admin|account|home|login)/.test(href)));
});

test('public nav: current page is marked and not linked to itself; no script', () => {
  const html = publicNavHtml('/updates');
  assert.match(html, /<span aria-current="page">更新公告<\/span>/);
  assert.doesNotMatch(html, /href="\/updates"/);
  assert.equal((html.match(/<a href=/g) ?? []).length, PUBLIC_NAV_LINKS.length - 1);
  assert.doesNotMatch(html, /<script/);
  assert.equal((publicNavHtml().match(/<a href=/g) ?? []).length, PUBLIC_NAV_LINKS.length);
});
