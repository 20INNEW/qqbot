export const REPORT_PUBLIC_ID: RegExp;
export function parseReportPath(pathname: string): string;
export function reportPath(publicId: string): string;
export function reportPublicId(item: { publicId?: unknown; kind?: unknown; from?: unknown; to?: unknown; date?: unknown } | null | undefined): string;
