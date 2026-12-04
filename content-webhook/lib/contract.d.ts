export const WEBHOOK_PATH: '/webhooks/vercel/content';
export const BLOG_PROJECT: string;
export const BLOG_TEAM: string;
export const MAX_BODY: number;
export const MESSAGE_VERSION: 1;
export type TrustedEvent = {
  id: string;
  deployment: string;
  project: string;
  team: string;
  type: 'deployment.promoted';
  environment: 'production';
  createdAt: number;
};
export function parseEvent(raw: Uint8Array, ignored?: (reason: string) => void): TrustedEvent | null;
export function trustedScope(e: TrustedEvent): boolean;
export function verifyVercelSignature(raw: Uint8Array, signature: unknown, secret: string): Promise<boolean>;
export function encodeQueueMessage(event: TrustedEvent): string;
export function decodeQueueMessage(text: string): TrustedEvent | null;
