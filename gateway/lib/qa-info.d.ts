export function isPhaticQuestion(question: string): boolean;
export function isClarificationAnswer(answer: string): boolean;
export function isLowInfoQuestion(question: string): boolean;
export function lowInfoField(question: string, answer?: string): { lowInfo?: true };
export function qaQuestionKey(question: string): string;
