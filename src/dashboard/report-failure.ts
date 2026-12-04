/** Closed vocabulary only: never persist provider text, URLs, prompts or stacks. */
export type ReportStage = 'source_review' | 'generation' | 'coverage_map' | 'coverage_reduce' | 'digest' | 'source_validation' | 'report_review' | 'delivery';
export class ReportFailure extends Error {
  constructor(readonly code: string, readonly stage: ReportStage, message = code) { super(message); }
}
const codes = new Map([
  ['unsafe coverage summary', 'coverage_unsafe'], ['invalid coverage summary schema', 'coverage_schema'],
  ['coverage output exceeds budget', 'coverage_output_budget'],
  ['coverage summary too long', 'coverage_length'], ['empty coverage summary', 'model_empty'],
  ['invalid digest schema', 'digest_schema'], ['invalid digest item', 'digest_schema'],
  ['invalid digest prose', 'digest_prose'], ['unknown digest source', 'digest_source'],
  ['duplicate digest source', 'digest_source'], ['digest too long', 'digest_length'],
  ['report sources changed during generation', 'sources_changed'],
  ['generation attempt held; inspect diagnostics before explicit recovery', 'generation_safety_hold'],
  ['report generation locked', 'generation_locked'], ['public inputs changed during projection', 'source_projection_changed'],
  ['recommendation candidate exceeds context budget', 'context_budget'], ['coverage part exceeds context budget', 'context_budget'],
  ['timeout', 'model_timeout'], ['override state unavailable', 'source_state_unavailable'],
  ['coverage manifest unavailable after generation', 'coverage_state_unavailable'],
  ['coverage evidence unavailable', 'coverage_state_unavailable'],
]);
const providers = new Set(['authentication', 'cancelled', 'context', 'quota', 'rate_limit', 'overload', 'service', 'provider_unknown', 'quota_state']);
// Transient infrastructure plus ordinary model slips (format, digest length, a hallucinated
// source, a timeout) and source edits mid-generation. The run budget (10 attempts / 12 h)
// bounds them. Safety findings and structural limits stay terminal. coverage_length is
// excluded: it already had its one compression repair, and the coverage checkpoint holds
// compressed calls (simplified in #86). Since #1010 (execution version 3) it only remains when
// splitting cannot help either (one message part, or more than three summaries none of which
// merge); a retry would make the same calls again.
const RETRYABLE = new Set(['generation_locked', 'generation_interrupted', 'source_projection_changed', 'sources_changed',
  'model_rate_limit', 'model_overload', 'model_service', 'model_provider_unknown', 'model_timeout', 'model_empty',
  'invalid_json', 'digest_schema', 'digest_prose', 'digest_source', 'digest_length', 'coverage_schema',
  // The model configuration changed mid-coverage: the next attempt restarts coverage under the new model (#90).
  'coverage_model_changed',
  // Group Worker only (#944): a call that may still be running, one settled as interrupted after its time, another
  // writer's checkpoint, and a generate request that stops before a call it might be cut off in.
  'coverage_call_in_flight', 'coverage_call_interrupted', 'coverage_checkpoint_conflict', 'coverage_step_yield']);
export function reportFailure(error: unknown, stage: ReportStage = 'generation') {
  const message = error instanceof Error ? error.message : '';
  const category = (error as { category?: string } | null)?.category;
  const code = error instanceof ReportFailure && /^[a-z_]+$/.test(error.code) ? error.code
    : category && providers.has(category) ? `model_${category}`
    : error instanceof Error && error.name === 'AbortError' ? 'model_cancelled'
    : error instanceof SyntaxError ? 'invalid_json' : codes.get(message) ?? 'unclassified';
  return { at: new Date().toISOString(), stage: error instanceof ReportFailure ? error.stage : code.startsWith('digest_') ? 'digest' as const : stage, code,
    retryable: RETRYABLE.has(code),
    summary: code }; // Safe identifier, deliberately not error.message.
}
