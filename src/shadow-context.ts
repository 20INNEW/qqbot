/** Provenance travels with the exact fragments selected for the main prompt. */
export interface ShadowSource {
  kind: 'group'; groupId: number; epoch: number;
  privateKnowledge: boolean; plainText: boolean; final: boolean;
  withheld?: 'derived_unknown' | 'legacy_unknown';
  unsafe?: boolean;
}
export interface ShadowFragment {
  text: string;
  source?: ShadowSource;
  /** Only application-generated framing may omit a source. */
  framing?: true;
  role?: 'user' | 'assistant';
  speaker?: { prefix: string; userId: number };
}
export const framing = (text: string): ShadowFragment => ({text, framing:true});
export function joinFragments(parts: ShadowFragment[][], separator: string): ShadowFragment[] {
  return parts.filter(p=>p.some(f=>f.text)).flatMap((p,i)=>i?[framing(separator),...p]:p);
}
export const contextText = (parts: ShadowFragment[]) => parts.map(p=>p.text).join('');
export const safeSource = (source: ShadowSource | undefined, groupId: number, epoch: number) =>
  source?.kind==='group' && source.groupId===groupId && source.epoch===epoch &&
  !source.unsafe && source.privateKnowledge===false && source.plainText===true && source.final===true;
