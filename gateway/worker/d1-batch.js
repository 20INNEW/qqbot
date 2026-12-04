import { d1Sql } from "../../src/db/sql.js";

export { clientIp, cookie, csrfOk, json, readJson } from "./http.js";

// One wrapper per binding, so projection-cache.js can key its slots on it: a cache never outlives its database.
const wrappers = new WeakMap();

export function sqlOf(env) {
  if (!env?.DB) return undefined;
  let sql = wrappers.get(env.DB);
  if (!sql) {
    sql = d1Sql(env.DB);
    wrappers.set(env.DB, sql);
  }
  return sql;
}

/** One D1 batch. Statements come from this Worker, not from the client. */
export async function runBatch(db, stmts) {
  if (!stmts.length) return;
  await db.batch(stmts.map((s) => (s.params?.length ? db.prepare(s.sql).bind(...s.params) : db.prepare(s.sql))));
}
