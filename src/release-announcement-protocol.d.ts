export const RELEASE_ANNOUNCE_PATH: "/api/internal/release-announcement";
export const RELEASE_ANNOUNCE_KEY_HEADER: "x-qqbot-release-announce-key";
export const RELEASE_ANNOUNCE_JOB_PATH: "/release/announce";
export const RELEASE_ANNOUNCE_BODY_MAX: number;
export type ReleaseAnswerStatus = "sent" | "held" | "failed" | "unknown" | "refused";
export const RELEASE_ANSWER_STATUSES: readonly ReleaseAnswerStatus[];
export interface ReleaseAnswer { status: ReleaseAnswerStatus; reason?: string }
export function releaseAnswer(body: unknown): ReleaseAnswer | undefined;
