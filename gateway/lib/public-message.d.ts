export const HEX24: RegExp;
export interface PublicMessageRow { id: string; t: string; role: string; speaker: string; text: string }
export function validMessage(row: PublicMessageRow): { id: string; t: string; role: 'user' | 'bot'; speaker: string; text: string } | undefined;
