import { ReplitConnectors } from "@replit/connectors-sdk";

// Only public model metadata is cached. SDK clients/auth headers are never cached.
let modelCache: { id: string; expiresAt: number; requested: string } | undefined;
let testTransport: typeof fetch | undefined;

export function setXaiTransportForTests(transport?: typeof fetch) {
  testTransport = transport;
  modelCache = undefined;
}

export function currentXaiModel(): string {
  return modelCache?.id || process.env.XAI_MODEL || "Selected from xAI's available models on first question";
}

export async function xaiRequest(path: string, init: RequestInit): Promise<Response> {
  // createProxyFetch preserves AbortSignal, unlike SDK proxy options, while
  // retaining the SDK's managed identity, credential injection and refresh.
  const transport = testTransport || new ReplitConnectors().createProxyFetch("xai");
  return transport(path, init);
}

export async function discoverXaiModel(signal: AbortSignal): Promise<string> {
  const requested = process.env.XAI_MODEL || "";
  if (modelCache && modelCache.requested === requested && modelCache.expiresAt > Date.now()) return modelCache.id;
  const response = await xaiRequest("/v1/models", { method: "GET", signal });
  if (!response.ok) throw Object.assign(
    new Error(`Grok model discovery failed (HTTP ${response.status}). Check the xAI connection and account access.`),
    { statusCode: response.status === 429 ? 429 : 502 },
  );
  const body = await response.json() as { data?: Array<{ id?: unknown; aliases?: unknown }> };
  const models = (Array.isArray(body.data) ? body.data : []).filter(
    (model): model is { id: string; aliases: string[] } =>
      typeof model.id === "string" && model.id.startsWith("grok-") &&
      !/image|video|audio|voice|multi-agent|build|code/i.test(model.id),
  );
  let chosen: (typeof models)[number] | undefined;
  if (requested) {
    chosen = models.find((model) => model.id === requested || (Array.isArray(model.aliases) && model.aliases.includes(requested)));
    if (!chosen) throw new Error("The selected XAI_MODEL is not available as a Grok chat model. No substitute model was used.");
  } else {
    // Prefer low-latency non-reasoning chat for bounded JSON tasks, but select
    // from the live catalog rather than embedding a possibly retired model ID.
    chosen = models.filter((model) => /non-reasoning/.test(model.id)).sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0]
      || models.filter((model) => !/beta|experimental|preview|reasoning/.test(model.id)).sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }))[0];
  }
  if (!chosen) throw new Error("No suitable Grok chat model is available through the xAI connection.");
  modelCache = { id: chosen.id, requested, expiresAt: Date.now() + 5 * 60_000 };
  return chosen.id;
}