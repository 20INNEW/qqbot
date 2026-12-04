export function mentionsBot(message: unknown, selfId: number): boolean;
export function groupQuestionText(message: unknown): string;
export function questionTooLong(question: string, max: number | undefined): boolean;
export function managesGroup(userId: number, groupId: number, policy?: {
  groups?: readonly number[];
  admins?: readonly number[];
  groupAdmins?: Record<string, readonly number[] | undefined>;
}): boolean;
export const GROUP_REPLIES: { readonly emptyPing: string; readonly tooLong: string; readonly globalLimited: string };
export function admitGroupMessage(event: unknown, opts: {
  selfId: number;
  inScope?: boolean;
  isAdmin?: boolean;
  limits?: { maxQuestionLen?: number; perUserPerMin?: number; globalPerHour?: number };
  selected?: { provider?: string; id?: string };
  now?: number;
  rateCheck: (userId: number, isAdmin: boolean, scope: string, now: number) => { ok: boolean; reason?: string };
}): { kind: "ignore" | "silent" | "reply" | "model"; text?: string; question?: string; reason?: string; selected?: { provider: string; id: string } };
