import { randomUUID } from "node:crypto";
import { ClarificationRequired, type AnalysisFacts, type ConversationTurn, type ImportRef, type Plan, type Presentation, type RegisterAiMode, type Specialist } from "./contracts";

const TTL = 30 * 60_000;
const MAX_TURNS = 20;
const MAX_SESSIONS = 100;
type Session = { id: string; owner: number; expiresAt: number; turn: number; imports: ImportRef[]; previous?: Plan };
export interface CoordinatorTools {
  captureImports(): Promise<ImportRef[]>;
  resolvePlan(question: string, mode: RegisterAiMode, previous?: Plan): Promise<Plan>;
  analyze(plan: Plan, imports: ImportRef[], options: { deadline: number }): Promise<AnalysisFacts>;
  quality(plan: Plan, imports: ImportRef[], options: { deadline: number }): Promise<AnalysisFacts["quality"]>;
  present(plan: Plan, facts: AnalysisFacts): Presentation;
  generate(presentation: Presentation): Promise<Presentation>;
  now?: () => number;
}
function fail(message: string, statusCode: number): never { throw Object.assign(new Error(message), { statusCode }); }

/** Private process-local context. No chat text/results/shared response cache or DB writes. */
export class RegisterConversationCoordinator {
  private readonly sessions = new Map<string, Session>();
  private readonly busy = new Set<number>();
  private readonly now: () => number;
  constructor(private readonly tools: CoordinatorTools) { this.now = tools.now || Date.now; }
  clearOwner(owner: number) {
    for (const [id, session] of this.sessions) if (session.owner === owner) this.sessions.delete(id);
  }
  clear(owner: number, id: string) {
    this.assertAvailable(owner, id);
    this.sessions.delete(id);
  }
  assertAvailable(owner: number, id: string) {
    const session = this.sessions.get(id);
    if (!session || session.owner !== owner || session.expiresAt <= this.now()) fail("This conversation has expired or is unavailable. Start a new conversation.", 410);
  }
  private assertLive(session: Session) {
    if (session.expiresAt <= this.now() || this.sessions.get(session.id) !== session) {
      this.sessions.delete(session.id);
      fail("This conversation expired or was reset. Start a new conversation.", 410);
    }
  }
  async ask(owner: number, question: string, mode: RegisterAiMode, id?: string): Promise<ConversationTurn> {
    if (!Number.isSafeInteger(owner) || owner < 1) fail("Authentication required.", 401);
    if (this.busy.has(owner)) fail("An archive question is already running. Wait for it to finish.", 429);
    this.busy.add(owner);
    try {
      for (const [key, value] of this.sessions) if (value.expiresAt <= this.now()) this.sessions.delete(key);
      let session = id ? this.sessions.get(id) : undefined;
      if (id && (!session || session.owner !== owner)) fail("This conversation has expired or is unavailable. Start a new conversation.", 410);
      if (!session) {
        const owned = [...this.sessions.values()].filter(value => value.owner === owner);
        // Old tabs expire explicitly instead of retaining unlimited private contexts.
        if (owned.length >= 3) this.sessions.delete(owned[0].id);
        if (this.sessions.size >= MAX_SESSIONS) fail("Archive conversations are at capacity. Please try again later.", 503);
        const imports = await this.tools.captureImports();
        session = { id: randomUUID(), owner, imports: structuredClone(imports), turn: 0, expiresAt: this.now() + TTL };
        this.sessions.set(session.id, session);
      }
      this.assertLive(session);
      if (session.turn >= MAX_TURNS) fail("This conversation reached its 20-turn limit. Start a new conversation.", 410);
      const envelope = (): Pick<ConversationTurn, "conversationId" | "expiresAt" | "turn"> => ({
        conversationId: session!.id, expiresAt: new Date(session!.expiresAt).toISOString(), turn: session!.turn,
      });
      try {
        // Raw user text is consumed only by the local planner, never an AI tool.
        const plan = await this.tools.resolvePlan(question, mode, session.previous ? structuredClone(session.previous) : undefined);
        const deadline = Date.now() + 45_000;
        const facts = await this.tools.analyze(plan, structuredClone(session.imports), { deadline });
        const used = new Set<Specialist>(["REGISTER_ANALYST", "RECORD_RESEARCHER"]);
        if (plan.metric === "quality") { used.add("DATA_QUALITY"); facts.qualityReviewed = true; }
        else if (mode === "AUTO" && facts.matchingDataRows) {
          facts.quality = await this.tools.quality(plan, structuredClone(session.imports), { deadline });
          facts.qualityReviewed = true;
          used.add("DATA_QUALITY");
        }
        const presentation = this.tools.present(plan, facts);
        used.add("PRESENTATION");
        let rendered = presentation;
        let warning: string | undefined;
        if (facts.matchingDataRows) {
          try { rendered = await this.tools.generate(presentation); }
          catch {
            warning = "Grok answer generation is unavailable or returned unsupported content. Complete server-verified facts and charts are available without a generated answer.";
          }
        }
        this.assertLive(session);
        // Persist approved local scope, never model output or raw chat. Inferred
        // unambiguous field becomes explicit for consistent future comparisons.
        session.previous = structuredClone({ ...plan, ...(facts.premium ? { premiumField: facts.premium.field } : {}) });
        session.turn++;
        const { identity: _privateIdentity, ...publicPlan } = session.previous;
        const descriptions: Record<Specialist, string> = {
          REGISTER_ANALYST: "Computed complete historical matching-row counts and requested aggregates.",
          RECORD_RESEARCHER: "Retrieved retained source-row samples locally for provenance.",
          DATA_QUALITY: "Checked missing identifiers, malformed identifiers and preserved duplicate-ID flags.",
          PRESENTATION: "Prepared tables, charts and grounded answer sections from verified facts.",
        };
        return {
          ...envelope(), status: !facts.matchingDataRows ? "empty" : warning ? "facts_only" : "complete", warning,
          result: {
            answer: rendered.directAnswer, facts, citations: facts.citations,
            provenance: {
              imports: facts.imports.length, importSet: facts.imports, dataRowsMatched: facts.matchingDataRows,
              sampleOnly: facts.citations.length < facts.matchingDataRows,
              historicalNotice: "Complete calculations use retained historical DATA rows in the captured import set, including duplicate archive rows. Source labels do not establish live policy, collection, sales or earnings status. Cited source rows are samples, not proof of aggregate totals.",
            },
            plan: publicPlan, presentation: rendered,
            specialists: [...used].map(specialist => ({ id: specialist, status: "completed", description: descriptions[specialist] })),
          },
        };
      } catch (error) {
        this.assertLive(session);
        if (!(error instanceof ClarificationRequired)) throw error;
        if (error.pendingPlan) session.previous = structuredClone(error.pendingPlan);
        session.turn++;
        return { ...envelope(), status: "clarification", clarification: error.clarification };
      }
    } finally { this.busy.delete(owner); }
  }
}