import type { AccountDb } from './account-db.js';
import type { UserSession } from './login.js';

/**
 * Who is looking (#214). Every public endpoint asks this one function; no endpoint decides on
 * its own. Admins are a separate session and never inherit from, or grant, these tiers.
 *
 * - visitor: no user session;
 * - email: a user session without a live QQ binding, or bound but no longer in the group;
 * - member: bound QQ that is still in the group.
 *
 * The QQ id stays inside this object for server-side checks and is never serialised.
 */
export type Tier = 'visitor' | 'email' | 'member';
export interface Viewer { tier: Tier; userId?: string; readonly qqId?: number }
/** Membership comes from #213 (binding and group_decrease). Until then nobody is a member. */
export type InGroup = (qqId: number) => boolean | Promise<boolean>;

export async function resolveViewer(session: UserSession | undefined, store: AccountDb | undefined, inGroup: InGroup): Promise<Viewer> {
  if (!session || !store) return { tier: 'visitor' };
  const row = await store.sql.prepare("SELECT qq_id FROM qq_bindings WHERE user_id=? AND status='bound'").bind(session.userId).first<{ qq_id: number }>();
  if (!row || !(await inGroup(row.qq_id))) return { tier: 'email', userId: session.userId };
  return memberViewer(session.userId, row.qq_id);
}

export function memberViewer(userId: string, qqId: number): Viewer {
  const viewer: Viewer = { tier: 'member', userId };
  // Not enumerable: JSON.stringify and object spread never carry the QQ id.
  Object.defineProperty(viewer, 'qqId', { value: qqId, enumerable: false });
  return viewer;
}

/** Original nicknames only for members; everyone else sees pseudonyms, in speakers and in text. */
export const showsOriginalNicknames = (v: Viewer) => v.tier === 'member';
/** Entries: visitors get the configured visitor scope; logged-in users get every published entry. */
export const entryScopeFor = (v: Viewer, visitorScope: 'featured' | 'all'): 'featured' | 'all' => v.tier === 'visitor' ? visitorScope : 'all';
