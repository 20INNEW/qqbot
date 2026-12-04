/** Query parameter names whose values are secrets. No imports: the group Worker's desensitizer loads it too (#334). */
export const SECRET_KEY = /(?:token|secret|password|passwd|signature|credential|authorization|api[-_]?key|access[-_]?key|session|ticket|rkey|invite|reset|^auth$|^code$|^key$|^sig$|^jwt$)/i;
