// Types for the parts of protocol.js that TypeScript code imports (the bot's shadow counts, #328).
export declare const PROTOCOL_VERSION: number;
export declare const CODES: Readonly<Record<"OK" | "REJECTED" | "NOT_CONNECTED" | "REFUSED" | "TIMEOUT" | "CONNECTION_CLOSED", string>>;
export declare const PROVABLY_NOT_SENT: ReadonlySet<string>;
export declare function actionKind(action: string): "read" | "send";
export declare function eventKind(event: unknown): string;
export declare function dedupeMaterial(event: unknown): string;
export declare const PING: string;
export declare const PONG: string;
