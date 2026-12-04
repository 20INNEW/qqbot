export function cloudBinder(
  env: Record<string, unknown>,
  act: (req: { action: string; params?: Record<string, unknown>; timeoutMs?: number }) => Promise<unknown>,
  now?: () => number,
): {
  intercepts(qqId: number, text: string): Promise<boolean>;
  handleMessage(qqId: number, text: string): Promise<string | null>;
};
