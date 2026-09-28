import type { AgentResult } from "./index";
import { prepareDailyWelcomePacks } from "../lib/welcome-pack-preparation";

// Generation only. Never enqueue SMS, invent a public link, or claim delivery.
export async function runWelcomePackSender(): Promise<AgentResult> {
  try {
    const result = await prepareDailyWelcomePacks();
    return {
      agentName: "welcome-pack-sender",
      success: result.errors.length === 0,
      processed: result.generated,
      actions: [`Examined ${result.examined} active policies (batch limit ${result.limit}); generated ${result.generated} packs, ${result.alreadyExists} already prepared. No messages sent.`],
      errors: result.errors,
      duration: 0,
    };
  } catch (error) {
    return {
      agentName: "welcome-pack-sender", success: false, processed: 0, actions: [],
      errors: [error instanceof Error ? error.message : String(error)], duration: 0,
    };
  }
}