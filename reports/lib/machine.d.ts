export const STEPS: readonly ["collect", "generate", "review", "archive", "deliver"];
export type ReportStep = (typeof STEPS)[number];
export const TERMINAL_RUN_STATUSES: readonly string[];
export const MAX_GENERATE_STEPS: number;
export const MAX_COLLECT_STEPS: number;
export const MAX_REVIEW_STEPS: number;
export const PART_WAIT: string;
export const SCHEDULER_TRANSITIONS: {
  pending: readonly string[];
  running: readonly string[];
  needs_reconciliation: readonly string[];
};
export function assertSchedulerTransition(from: string, to: string): void;
export function stepOptions(step: string): { retries: { limit: number; delay: string; backoff: string }; timeout: string };
export function instanceId(kind: "daily" | "weekly", from: string, to: string): string;
export function maySendChannel(journal: string, ledger: string): boolean;
export function shouldAlert(outcome: StepOutcome | undefined | null): boolean;
export function reasonCode(error: { code?: string } | null | undefined): string;
export interface StepOutcome {
  /** continue: collect, generate or review needs another request (#944, #1001); the next part runs as its own step. */
  disposition: "ok" | "retry" | "stop" | "wait" | "hold" | "continue";
  runStatus: "pending" | "running" | "sent" | "no_recommendations" | "not_public" | "disabled" | "failed" | "needs_reconciliation";
  reason?: string;
  sendAt?: string;
  channels?: { qq?: string; telegram?: string };
  skipped?: boolean;
  /** #1001: the step a failure or a step budget belongs to, and the last part's reason. */
  step?: string;
  last?: string;
}
export function interpretCollect(body: { status?: string }): StepOutcome;
export function interpretGenerate(body: { reportId?: string | null; manualReview?: boolean; digest?: boolean; failure?: { retryable?: boolean } }): StepOutcome;
export function interpretReview(body: { status?: string; public?: boolean; reason?: string }): StepOutcome;
export function interpretArchive(body: { due?: boolean; sendAt?: string }): StepOutcome;
export function interpretDeliver(body: { notPublic?: boolean; channels?: { qq?: string; telegram?: string } }): StepOutcome;
export function outcomeOf<T>(body: T, interpret: (body: T) => StepOutcome): StepOutcome;
export interface WorkflowCapture {
  collectStatus?: string;
  generate?: { reportId?: string | null; manualReview?: boolean; digest?: boolean; error?: boolean; retryable?: boolean };
  reviewStatus?: string;
  deliver?: boolean;
  channels?: { qq?: string; telegram?: string };
}
export interface WorkflowRunResult {
  status?: string;
  reason?: string;
  deliverAfter?: string;
}
export function receiptsFromCapture(capture: WorkflowCapture, result: WorkflowRunResult): Partial<Record<ReportStep, StepOutcome>>;
export interface ReportStepAdapter {
  do<T>(name: string, options: ReturnType<typeof stepOptions>, fn: () => Promise<T>): Promise<T>;
  sleepUntil?(name: string, when: Date): Promise<void>;
  sleep?(name: string, duration: string): Promise<void>;
}
export function productionAllowed(env: { ENVIRONMENT?: string; ALLOW_PRODUCTION?: string } | undefined): boolean;
export function reportsActive(env: { ENVIRONMENT?: string; ALLOW_PRODUCTION?: string } | undefined): boolean;
export interface ReportInstanceDeps {
  environment: string;
  /** #849: true only when the production Worker is allowed (productionAllowed). */
  production?: boolean;
  call(step: string, params: { kind: "daily" | "weekly"; from: string; to: string }): Promise<unknown>;
  alert?(params: { kind: "daily" | "weekly"; from: string; to: string }, outcome: StepOutcome): Promise<void>;
}
export function runReportInstance(params: { kind: "daily" | "weekly"; from: string; to: string; status?: string; reason?: string; attempts?: number; expired?: boolean; forceDue?: boolean }, step: ReportStepAdapter, deps: ReportInstanceDeps): Promise<StepOutcome>;
