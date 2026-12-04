import type { SqlDb, SqlStatement } from '../db/sql.js';

/**
 * What account code needs from a store (#324): the D1-shaped SQL and the event insert. The origin's
 * `AccountStore` (a local SQLite file) and the Worker's D1 binding both provide it, so the same code
 * runs on either. Nothing here may import Node-only modules: the Worker bundles this file.
 */
export const ACCOUNT_EVENT_TYPES = ['created', 'bound', 'unbound', 'membership_lost', 'deleted'] as const;
export type AccountEventType = typeof ACCOUNT_EVENT_TYPES[number];

export interface AccountDb {
  readonly sql: SqlDb;
  /** The event insert as a statement, so callers can put it in the same batch as the change it records. */
  eventStatement(userId: string, type: AccountEventType, at?: string): SqlStatement;
}

export const eventStatement = (sql: SqlDb, userId: string, type: AccountEventType, at = new Date().toISOString()): SqlStatement =>
  sql.prepare('INSERT INTO account_events(user_id,type,at) VALUES (?,?,?)').bind(userId, type, at);

/** An account store over any SQL implementation (the Worker passes `d1Sql(env.DB)`). */
export const accountDb = (sql: SqlDb): AccountDb => ({ sql, eventStatement: (userId, type, at) => eventStatement(sql, userId, type, at) });
