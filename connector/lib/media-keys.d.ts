// Types for the parts of media-keys.js that TypeScript code imports (#329).
export declare const FILE_BYTES: number;
export declare const IMAGE_BYTES: number;
export declare const IMAGE_TTL_MS: number;
export declare function mediaKeyMatches(
  key: unknown,
  scope: { kind: string; id: string } | null | undefined,
  role?: "file" | "image",
): boolean;
