/** Read-only, bounded historical-register analysis contracts. No model SQL/tools. */
export type RegisterAiMode = "AUTO" | "REGISTER_ANALYST" | "RECORD_RESEARCHER" | "DATA_QUALITY";
export type Specialist = Exclude<RegisterAiMode, "AUTO"> | "PRESENTATION";
export type RegisterType = "LIFESAVER_24" | "LEGAL";
export type Metric = "count" | "distinct" | "premium_stats" | "records" | "quality" | "monthly_status";
export type Dimension = "productType" | "salesAgent" | "deductionType" | "sourceSheet" | "registerType" | "groupName";
export type PremiumField = "GRPREMIUM" | "PREMIUM";
export type ChartKind = "bar" | "stacked-bar" | "line";
export interface Plan {
  intent: Exclude<RegisterAiMode, "AUTO">;
  metric: Metric;
  dimensions: Dimension[];
  filters: Record<string, string>;
  registerTypes: RegisterType[];
  premiumField?: PremiumField;
  period?: { start: string; end: string };
  chart?: ChartKind;
  identity?: { field: "idNumber" | "cellNo" | "email" | "persalNumber"; value: string };
}
export type PublicPlan = Omit<Plan, "identity">;
export interface Clarification {
  message: string;
  suggestions: string[];
}
export class ClarificationRequired extends Error {
  constructor(readonly clarification: Clarification, readonly pendingPlan?: Plan) {
    super(clarification.message);
    this.name = "ClarificationRequired";
  }
}
/** No supported query refinement can distinguish columns inside one source row. */
export class UnsupportedArchiveAmbiguity extends Error {
  readonly statusCode = 422;
  readonly retryable = false;
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedArchiveAmbiguity";
  }
}
export interface ImportRef { id: number; contentHash: string; registerType: RegisterType; committedAt: string }
export interface Citation { number: number; rowId: number; sourceSheet: string; sourceRowNumber: number; registerType: RegisterType }
/** All monetary values are decimal strings derived from integer minor units. */
export interface PremiumStats {
  field: PremiumField;
  usable: number;
  missing: number;
  invalid: number;
  zero: number;
  sum: string;
  average: string | null;
  minimum: string | null;
  maximum: string | null;
}
export interface QualityFacts {
  missingId: number;
  malformedId: number;
  duplicateIdFlags: number;
  missingSalesAgent: number;
}
export interface AnalysisFacts {
  matchingDataRows: number;
  imports: ImportRef[];
  citations: Citation[];
  quality: QualityFacts;
  qualityReviewed?: boolean;
  breakdown: Array<{ labels: string[]; count: number; premium?: PremiumStats }>;
  premium?: PremiumStats;
  monthly?: Array<{ month: string; registerType: RegisterType; status: string; count: number }>;
  monthlyCoverage?: Array<{ month: string; present: number; missingColumn: number; blank: number }>;
  distinctCount?: number;
  recordsReturned?: number;
  caveats: string[];
}
export interface TableSpec {
  id: string;
  title: string;
  columns: Array<{ key: string; label: string; unit: "text" | "rows" | "ZAR" }>;
  rows: Array<Record<string, string | number | null>>;
}
export interface ChartSpec {
  id: string;
  title: string;
  kind: ChartKind;
  scope: string;
  period?: string;
  unit: "rows" | "ZAR";
  tableId: string;
  categoryKey: string;
  series: Array<{ key: string; label: string }>;
  /** Data lives only in the referenced accessible table; no model chart payload. */
}
export interface Presentation {
  directAnswer: string;
  observations: string[];
  caveats: string[];
  suggestions: string[];
  kpis: Array<{ label: string; value: string; unit: "rows" | "ZAR" | "text" }>;
  tables: TableSpec[];
  charts: ChartSpec[];
  generated: boolean;
}
export interface RegisterAiAnswer {
  answer: string;
  facts: AnalysisFacts;
  citations: Citation[];
  provenance: {
    imports: number;
    importSet: ImportRef[];
    dataRowsMatched: number;
    sampleOnly: boolean;
    historicalNotice: string;
  };
  plan: PublicPlan;
  presentation: Presentation;
  specialists: Array<{ id: Specialist; status: "completed"; description: string }>;
}
export interface ConversationTurn {
  conversationId: string;
  expiresAt: string;
  turn: number;
  status: "complete" | "facts_only" | "clarification" | "empty";
  result?: RegisterAiAnswer;
  clarification?: Clarification;
  warning?: string;
}