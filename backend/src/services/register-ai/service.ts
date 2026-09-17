import { registerAiProvider } from "./provider";
import { analyzeRegisters, captureImportSet, computeQualityFacts } from "./analysis";
import { resolveRegisterPlan } from "./planner";
import { buildRegisterPresentation, generateRegisterAnswer } from "./presentation";
import { RegisterConversationCoordinator } from "./conversations";
import type { RegisterAiMode } from "./contracts";

export type { RegisterAiMode, RegisterAiAnswer } from "./contracts";
export function getRegisterAiStatus() {
  const provider = registerAiProvider();
  const configured = provider.connector === "xai" || Boolean(provider.baseUrl && provider.apiKey);
  return {
    configured, provider: provider.name, model: configured ? provider.model : null,
    message: configured
      ? `${provider.name} is configured for grounded answer presentation. Read-only specialists calculate historical facts locally; customer identifiers and spreadsheet content stay on the server.`
      : `${provider.setupMessage} Complete local historical facts remain available without generated prose.`,
  };
}
const coordinator = new RegisterConversationCoordinator({
  captureImports: captureImportSet, resolvePlan: resolveRegisterPlan, analyze: analyzeRegisters,
  quality: computeQualityFacts, present: buildRegisterPresentation, generate: generateRegisterAnswer,
});
export function askRegisterAi(question: string, mode: RegisterAiMode, adminId: number, conversationId?: string) {
  return coordinator.ask(adminId, question, mode, conversationId);
}
export function clearRegisterConversation(adminId: number, id: string) { coordinator.clear(adminId, id); }
export function clearRegisterConversationsForAdmin(adminId: number) { coordinator.clearOwner(adminId); }
export function assertRegisterConversationAvailable(adminId: number, id: string) { coordinator.assertAvailable(adminId, id); }