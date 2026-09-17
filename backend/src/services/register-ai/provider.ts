import { currentXaiModel } from "./xai";

/** Server-only provider selection. Credentials never enter the status response. */
export function registerAiProvider() {
  const selected = process.env.REGISTER_AI_PROVIDER || "replit";
  if (selected === "xai") {
    return {
      name: "Grok (xAI)",
      connector: "xai",
      baseUrl: undefined,
      apiKey: undefined,
      model: currentXaiModel(),
      setupMessage: "Connect xAI in Integrations. The server uses the managed connector, never GROQ_API_KEY.",
    };
  }
  if (selected === "groq") {
    return {
      name: "Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: process.env.GROQ_API_KEY,
      model: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
      setupMessage: "Groq is selected but GROQ_API_KEY is missing. Add it to server-side Secrets.",
    };
  }
  if (selected === "replit") {
    return {
      name: "Replit AI",
      baseUrl: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
      model: process.env.AI_INTEGRATIONS_OPENAI_MODEL || "gpt-4o-mini",
      setupMessage: "Replit AI is not configured. Enable its server-side managed credentials.",
    };
  }
  return {
    name: "Register AI",
    baseUrl: undefined,
    apiKey: undefined,
    model: "",
    setupMessage: "Unsupported REGISTER_AI_PROVIDER. Select xai, groq or replit; no provider fallback is used.",
  };
}

export function providerHttpError(provider: string, status: number): Error {
  // Never include provider response bodies: these may echo prompts or credentials.
  const detail = status === 401 || status === 403
    ? "rejected the server credentials or model permissions. Check the saved key and account access."
    : status === 429
      ? "rate limit or account quota reached. Try again later or check your provider quota."
      : status === 400 || status === 404
        ? "could not use the configured model or request. Check the selected model's availability."
        : "is temporarily unavailable. Please try again.";
  return Object.assign(new Error(`${provider} ${detail}`), { statusCode: status === 429 ? 429 : 502 });
}