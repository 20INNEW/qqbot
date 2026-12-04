/**
 * Which catalog models this group Worker can actually call (#988): the admin page offers only those, and the group's
 * switch_model refuses the rest. Only names and booleans, never a secret value.
 */
import { GROUP_API_MODELS, type CatalogModel, type GroupSecretName } from "./catalog.js";
import { gatewayBaseUrl, resolveGateway, type GatewayEnv } from "./gateway.js";

/** Reached only through the dashboard Worker's GROUP_JOBS service binding, like /content/run. */
export const MODEL_AVAILABILITY_PATH = "/models/available";

export type ModelAvailabilityEnv = GatewayEnv & Partial<Record<GroupSecretName, string>>;

export interface ModelAvailability {
  provider: string;
  id: string;
  /** The Worker secret a direct call needs. */
  secret: GroupSecretName;
  available: boolean;
  /** gateway: through the AI Gateway (#722); secret: a direct call with the Worker secret. */
  via?: "gateway" | "secret";
  /** Set when unavailable: the Worker secret is missing. */
  reason?: "missing_secret";
}

/**
 * Through the gateway (MODEL_VIA_AI_GATEWAY on with CF_AIG_TOKEN, CF_AIG_ACCOUNT_ID and CF_AIG_GATEWAY_ID set, and a
 * provider with a gateway path: every catalog model has one) the key is the one stored in the gateway, so the Worker
 * secret is not needed; that stored key cannot be checked from here. A keyOnRequest model (Google AI Studio) sends the
 * Worker secret also through the gateway, so it still needs it. Otherwise the call is direct and needs a non-empty
 * Worker secret, the same test as envSecrets (object.ts).
 */
export function modelAvailability(env: ModelAvailabilityEnv, options: {
  /** The loop's secret source (object.ts envSecrets, or a test's). Defaults to the env value. */
  secret?: (name: GroupSecretName) => string | undefined;
  catalog?: readonly CatalogModel[];
} = {}): ModelAvailability[] {
  const gateway = resolveGateway(env).config;
  return (options.catalog ?? GROUP_API_MODELS).map(model => {
    const base = { provider: model.provider, id: model.id, secret: model.secret };
    const viaGateway = Boolean(gatewayBaseUrl(gateway, model.provider));
    if (viaGateway && !model.keyOnRequest) return { ...base, available: true, via: "gateway" as const };
    const value = options.secret ? options.secret(model.secret) : env[model.secret];
    if (typeof value === "string" && value.length > 0) return { ...base, available: true, via: viaGateway ? "gateway" as const : "secret" as const };
    return { ...base, available: false, reason: "missing_secret" as const };
  });
}

/** GET /models/available → { models: ModelAvailability[] }. */
export function handleModelAvailability(request: Request, env: ModelAvailabilityEnv): Response {
  if (request.method !== "GET") return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ models: modelAvailability(env) }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
