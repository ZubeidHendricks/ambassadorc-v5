import {
  ClarificationRequired,
  type Dimension,
  type Plan,
  type PremiumField,
  type RegisterAiMode,
  type RegisterType,
} from "./contracts";

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};

const DIMENSIONS: Array<[RegExp, Dimension]> = [
  [/\b(?:by|per|each)\s+(?:product|products|product type)\b/i, "productType"],
  [/\b(?:by|per|each)\s+(?:sales )?agents?\b/i, "salesAgent"],
  [/\b(?:by|per|each)\s+(?:collection|deduction(?: type)?)\b/i, "deductionType"],
  [/\b(?:by|per|each)\s+(?:source )?sheets?\b/i, "sourceSheet"],
  [/\b(?:by|per|each)\s+groups?\b/i, "groupName"],
  [/\b(?:by|per|each)\s+register(?: type)?s?\b/i, "registerType"],
];

function forcedIntent(mode: RegisterAiMode): Plan["intent"] | undefined {
  return mode === "AUTO" ? undefined : mode;
}

function clean(value: string, maximum = 100): string {
  return value.trim().replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").slice(0, maximum);
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function clone(plan: Plan): Plan {
  return {
    ...plan,
    dimensions: [...plan.dimensions],
    filters: { ...plan.filters },
    registerTypes: [...plan.registerTypes],
    period: plan.period ? { ...plan.period } : undefined,
    identity: plan.identity ? { ...plan.identity } : undefined,
  };
}

function defaultPlan(previous?: Plan): Plan {
  return previous ? clone(previous) : {
    intent: "REGISTER_ANALYST",
    metric: "count",
    dimensions: [],
    filters: {},
    registerTypes: ["LIFESAVER_24", "LEGAL"],
  };
}

function inferredIntent(question: string): Plan["intent"] {
  if (/\b(?:duplicate|missing|malformed|invalid|data quality|quality check)\b/i.test(question)) return "DATA_QUALITY";
  if (/\b(?:find|lookup|look up|record|research|id number|cell(?:phone)?|email|persal)\b/i.test(question)) return "RECORD_RESEARCHER";
  return "REGISTER_ANALYST";
}

function extractIdentity(question: string): Plan["identity"] | undefined {
  const email = question.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i)?.[0];
  if (email) return { field: "email", value: email };
  const explicitPersal = question.match(/\bpersal(?:\s+(?:number|no\.?))?\s*[:#=]?\s*(\d[\d -]{6,14}\d)\b/i)?.[1]?.replace(/\D/g, "");
  if (explicitPersal) return { field: "persalNumber", value: explicitPersal };
  const numeric = question.match(/\b\d[\d -]{6,14}\d\b/)?.[0]?.replace(/\D/g, "");
  if (!numeric) return undefined;
  if (/\b(?:id(?:\s+number)?|identity\s+number)\b/i.test(question) && numeric.length !== 13) {
    throw new ClarificationRequired({ message: "An ID-number lookup needs exactly 13 digits; it will not be treated as a different identifier type.", suggestions: ["Find ID number: exact source value"] });
  }
  if (numeric.length === 13) return { field: "idNumber", value: numeric };
  if (numeric.length >= 10) return { field: "cellNo", value: numeric };
  return { field: "persalNumber", value: numeric };
}

function explicitAggregate(question: string): boolean {
  return /\b(?:count|how many|total|number of|break(?: it)? down|compare|chart|graph|premium|quality|duplicate|monthly|status|by product|by register)\b/i.test(question);
}

function extractDimensions(question: string): Dimension[] {
  const grouping = question.replace(/\b(and)\s+(?=(?:products?|registers?|agents?|collections?|deduction|sheets?|groups?)\b)/gi, "by ");
  return unique(DIMENSIONS.filter(([pattern]) => pattern.test(grouping)).map(([, dimension]) => dimension));
}

function extractFilters(question: string, pending?: Plan): Record<string, string> {
  const filters: Record<string, string> = {};
  const quoted: string[] = [];
  const masked = question.replace(/"([^"]*)"|'([^']*)'/g, (_match, double, single) => {
    quoted.push(double ?? single);
    return `FILTERQUOTE${quoted.length - 1}`;
  });
  const fields: Array<[string, string]> = [
    ["product", "product(?:\\s+type)?"], ["collection", "(?:collection|deduction(?:\\s+type)?)"],
    ["sheet", "(?:source\\s+)?sheet"], ["agent", "(?:sales\\s+)?agent"], ["group", "group"],
  ];
  const fieldStart = "(?:product(?:\\s+type)?|collection|deduction(?:\\s+type)?|(?:source\\s+)?sheet|(?:sales\\s+)?agent|group)";
  const boundary = new RegExp(`\\s+(?:(?:by|per|across)\\b|(?:and|with|for)\\s+(?=${fieldStart}\\b)|in\\s+(?:the\\s+)?(?:legal|lifesaver)\\b|(?:and\\s+)?(?:show|draw|plot)\\b)`, "i");
  for (const [key, field] of fields) {
    for (const match of masked.matchAll(new RegExp(`\\b${field}\\b`, "gi"))) {
      let tail = masked.slice(match.index! + match[0].length).trim().replace(/^[?.!,]+$/, "");
      const explicit = tail.match(/^(?:is\b|=|:|named\b)\s*/i);
      if (explicit) tail = tail.slice(explicit[0].length);
      else if (!tail || /^(?:by|per|each|across|and|or|in|for|with|from|to|type|types|registers?|counts?|totals?|values?|fields?|columns?|filters?|instead)\b/i.test(tail)) {
        if (!tail && /\bfor\s*$/i.test(masked.slice(0, match.index))) clarification(`Which ${key} should this filter use?`, [`Specify ${key}: exact source value`], pending);
        continue;
      }
      const candidate = tail.split(boundary)[0].split(/[,.?\n]/)[0].trim();
      const quotedIndex = candidate.match(/^FILTERQUOTE(\d+)$/);
      const value = quotedIndex ? quoted[Number(quotedIndex[1])] : candidate;
      if (!value || value.length > 255 || /["']|FILTERQUOTE|\s(?:or|and)\s/i.test(quotedIndex ? "" : value)) {
        clarification(`Please specify one exact ${key} value. Put complex source labels in quotes.`, [`Specify ${key}: "exact source value"`], pending);
      }
      if (filters[key] && filters[key] !== value) clarification(`More than one ${key} value was requested. Please choose one exact filter.`, [`Specify ${key}: exact source value`], pending);
      filters[key] = value;
    }
  }
  // Also support the ordinary reversed form "for Widget product".
  const reversed = masked.match(/\bfor\s+([A-Za-z][A-Za-z0-9 _-]*?)\s+products?\b/i)?.[1]?.trim();
  if (reversed && !/^(?:the|each|all|both|every|by)$/i.test(reversed)) {
    if (filters.product && filters.product !== reversed) clarification("Please specify one exact product filter.", ["Specify product: exact source value"], pending);
    filters.product = reversed;
  }
  return filters;
}

function requestedRegisters(question: string, previous: RegisterType[]): RegisterType[] {
  const onlyLegal = /\b(?:only|just)\s+(?:the\s+)?legal\b/i.test(question);
  const onlyLife = /\b(?:only|just)\s+(?:the\s+)?lifesaver(?:\s*24)?\b/i.test(question);
  if (onlyLegal) return ["LEGAL"];
  if (onlyLife) return ["LIFESAVER_24"];
  const hasLegal = /\blegal\b/i.test(question);
  const hasLife = /\blifesaver(?:\s*24)?\b/i.test(question);
  const both = /\b(?:both|all)\s+(?:registers?|types?)\b/i.test(question) || (hasLegal && hasLife);
  if (both) return ["LIFESAVER_24", "LEGAL"];
  // A comparison follow-up adds rather than replaces the established scope.
  if (hasLegal && /\b(?:compare|against|versus|vs\.?|with)\b/i.test(question)) return unique([...previous, "LEGAL"]);
  if (hasLife && /\b(?:compare|against|versus|vs\.?|with)\b/i.test(question)) return unique([...previous, "LIFESAVER_24"]);
  if (hasLegal) return ["LEGAL"];
  if (hasLife) return ["LIFESAVER_24"];
  return previous;
}

function periodFromQuestion(question: string): Plan["period"] | undefined {
  const dates = [...question.matchAll(/\b((?:19|20)\d{2})-(0[1-9]|1[0-2])\b/g)]
    .map((match) => `${match[1]}-${match[2]}`);
  if (dates.length) {
    const ordered = dates.length > 1 ? [dates[0], dates[dates.length - 1]].sort() : [dates[0], dates[0]];
    return { start: ordered[0], end: ordered[1] };
  }
  const monthMatches = [...question.toLowerCase().matchAll(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/g)];
  const years = [...question.matchAll(/\b((?:19|20)\d{2})\b/g)].map((match) => ({ year: Number(match[1]), index: match.index || 0 }));
  if (!monthMatches.length || !years.length) return undefined;
  const selected = monthMatches.map((match) => {
    const index = match.index || 0;
    const following = years.find((year) => year.index >= index);
    const preceding = [...years].reverse().find((year) => year.index < index);
    return { month: MONTHS[match[1]], year: (following || preceding)?.year };
  });
  if (selected.some((item) => !item.month || !item.year)) return undefined;
  const first = selected[0];
  const last = selected[selected.length - 1];
  const start = `${first.year}-${String(first.month).padStart(2, "0")}`;
  const end = `${last.year}-${String(last.month).padStart(2, "0")}`;
  return start <= end ? { start, end } : undefined;
}

function explicitPremium(question: string): PremiumField | undefined {
  if (/\bgrpremium\b/i.test(question) || /\bgr\s*premium\s+(?:field|column)\b/i.test(question)) return "GRPREMIUM";
  if (/\bpremium\s+(?:field|column)\b/i.test(question) && !/\bgr\s*premium\b/i.test(question)) return "PREMIUM";
  return undefined;
}

function unsupported(question: string): boolean {
  return /\b(?:forecast|predict(?:ion)?|why|cause|causal|payment|paid|payout|collection status|live status|future|recommend)\b/i.test(question);
}

function supported(question: string): boolean {
  return /\b(?:count|how many|total|number|distinct|unique|premium|grpremium|rows?|records?|find|lookup|research|duplicate|duplicates|missing|malformed|invalid|quality|monthly|month|status|statuses|chart|graph|break(?: it)? down|compare|versus|against|registers?|products?|agents?|collections?|deductions?|sheets?|groups?|lifesaver|legal)\b/i.test(question);
}

function clarification(message: string, suggestions: string[], pending?: Plan): never {
  throw new ClarificationRequired({ message, suggestions }, pending);
}

/** Deterministic, bounded local planning. Customer text is never sent to a model. */
export async function resolveRegisterPlan(question: string, mode: RegisterAiMode, previous?: Plan): Promise<Plan> {
  const input = clean(question, 1_200);
  const fresh = input.match(/^(?:new\s+(?:question|analysis|request)|start\s+(?:over|again)|reset\s+scope)\s*[:,-]?\s*/i);
  const text = fresh ? input.slice(fresh[0].length) : input;
  if (!text) clarification(fresh ? "The previous filters and register selection were cleared. What would you like to analyze in the captured archive?" : "Please ask a historical-register question.", ["Count rows by product", "Show monthly statuses for 2024-01"], fresh ? defaultPlan() : undefined);
  if (unsupported(text)) {
    clarification(
      "I can only analyze retained historical register data, not forecasts, causes, payments, or live operational status.",
      ["Count rows by product", "Check duplicate identifier flags", "Show monthly status counts for 2024-01"],
      previous && !fresh ? clone(previous) : undefined,
    );
  }

  const prior = previous && !fresh ? clone(previous) : undefined;
  const identity = extractIdentity(text);
  const periodAnswer = prior?.metric === "monthly_status" && Boolean(periodFromQuestion(text)) && !explicitAggregate(text);
  const fieldAnswer = prior?.metric === "premium_stats" && /^(?:(?:analyze|analyse|use)(?: the)?\s+)?(?:gr\s*premium|premium)(?:\s+(?:field|column))?[.!]?$/i.test(text);
  if (!supported(text) && !periodAnswer && !identity) clarification("I can help with bounded historical register counts, breakdowns, premiums, record lookups, monthly statuses, or data-quality flags.", ["Count rows by product", "Show quality flags", "Show monthly statuses for 2024-01"], prior);
  // A live conversation is scoped by default, not only when a phrase happens
  // to match a continuation regex. Reset/new-question is the explicit boundary.
  const followsPrior = Boolean(prior);

  if (!followsPrior && !identity && !/\b(?:count|how many|total|number of|distinct|unique|premium|grpremium|find|lookup|research|duplicate|duplicates|missing|malformed|invalid|quality|monthly|statuses|status|compare)\b/i.test(text) && !extractDimensions(text).length) {
    clarification("What would you like to measure in the historical registers?", ["Count retained rows by register", "Total and average GRPREMIUM by product", "Check missing ID flags"], prior);
  }
  const inferred = identity ? "RECORD_RESEARCHER" : inferredIntent(text);
  const forced = forcedIntent(mode);
  if (forced && forced !== inferred && (identity || inferred !== "REGISTER_ANALYST")) {
    clarification(
      `This request needs ${inferred === "RECORD_RESEARCHER" ? "Record researcher" : "Data quality"} mode; the selected mode cannot safely change that constraint.`,
      [inferred === "RECORD_RESEARCHER" ? "Use Record researcher mode for an exact identifier lookup" : "Use Data quality mode for quality checks"],
      prior,
    );
  }

  const plan = defaultPlan(followsPrior ? prior : undefined);
  if (/\b(?:all|every)\s+(?:retained\s+)?(?:rows?|records?)\b/i.test(text)) {
    // Explicit widening: all rows means the entire frozen archive, rather
    // than every row inside a previously retained customer/product filter.
    plan.filters = {};
    plan.registerTypes = ["LIFESAVER_24", "LEGAL"];
    delete plan.identity;
    delete plan.period;
  }
  const clearableFilters: Array<[string, string]> = [
    ["product", "products?"], ["agent", "(?:sales\\s+)?agents?"],
    ["sheet", "(?:source\\s+)?sheets?"], ["collection", "(?:collections?|deductions?)"],
    ["group", "groups?"],
  ];
  for (const [key, label] of clearableFilters) {
    if (new RegExp(`\\b(?:all|every)\\s+${label}\\b|\\b(?:remove|clear|without)\\s+(?:the\\s+)?${label}\\s+filter\\b`, "i").test(text)) delete plan.filters[key];
  }
  plan.intent = forced || inferred;
  if (identity) {
    plan.metric = "records";
    plan.dimensions = [];
    plan.identity = identity;
  } else if (explicitAggregate(text) && !followsPrior) {
    // An explicit unrelated aggregate request must not inherit a customer identifier.
    delete plan.identity;
  }

  const premiumField = fieldAnswer ? /\bgr\s*premium\b/i.test(text) ? "GRPREMIUM" : "PREMIUM" : explicitPremium(text);
  const ambiguousPremium = /\b(?:gr\s+premium|premium)\b/i.test(text) && !premiumField && !(followsPrior && prior?.premiumField);
  if (ambiguousPremium) plan.metric = "premium_stats";
  if (premiumField) {
    plan.metric = "premium_stats";
    plan.premiumField = premiumField;
  }

  if (/\b(?:monthly|month(?:ly)? status|statuses)\b/i.test(text)) {
    plan.metric = "monthly_status";
    const period = periodFromQuestion(text);
    if (period) plan.period = period;
    else if (!followsPrior) delete plan.period;
  } else {
    const explicitPeriod = periodFromQuestion(text);
    if (explicitPeriod) plan.period = explicitPeriod;
  }

  if (/\b(?:distinct|unique)\b/i.test(text)) plan.metric = "distinct";
  if (/\b(?:count|how many|total|number of)\b/i.test(text) && !premiumField && !ambiguousPremium && plan.metric !== "monthly_status") plan.metric = "count";
  if (/\b(?:duplicate|duplicates|missing|malformed|invalid|data quality|quality(?:\s+flags?)?)\b/i.test(text)) plan.metric = "quality";
  if (/\b(?:find|lookup|look up|research)\b/i.test(text) && !identity && !/\b(?:count|total|how many|quality|duplicate|duplicates|missing|malformed|invalid)\b/i.test(text)) plan.metric = "records";
  if (/\b(?:show|list|retrieve)\s+(?:(?:the|retained|matching|historical|source)\s+)*records?\b/i.test(text)) plan.metric = "records";

  const dimensions = extractDimensions(text);
  if (dimensions.length > 2) {
    clarification("Please choose at most two breakdown dimensions so the historical result remains readable.", ["Break down by product", "Break down by product and register"], plan);
  }
  if (dimensions.length) plan.dimensions = dimensions;
  if (/\b(?:compare|versus|vs\.?|against)\b/i.test(text) && !plan.dimensions.includes("registerType")) {
    if (plan.dimensions.length >= 2) clarification("A register comparison needs a register dimension; please choose at most one other breakdown dimension.", ["Compare by register", "Compare products by register"], plan);
    plan.dimensions = [...plan.dimensions, "registerType"];
  }
  const suppliedFilters = extractFilters(text, plan);
  plan.filters = { ...plan.filters, ...suppliedFilters };
  let registerQuestion = text;
  for (const value of Object.values(suppliedFilters)) registerQuestion = registerQuestion.split(value).join(" ");
  plan.registerTypes = requestedRegisters(registerQuestion, plan.registerTypes);
  if (plan.metric === "records") {
    const lookupSubject = text.match(/\b(?:find|lookup|look up|research)\s+(.+)/i)?.[1]
      ?.split(/\b(?:for|where|with|by|product|collection|deduction|sheet|agent|group)\b/i)[0].trim();
    const genericSubject = !lookupSubject || /^(?:(?:the|retained|historical|matching|source|all)\s+)*(?:records?|rows?|evidence)?$/i.test(lookupSubject);
    if ((!identity && !genericSubject) || (!plan.identity && !Object.keys(plan.filters).length)) {
      clarification("Please use an exact ID number, cellphone, email or PERSAL number, or specify a product/source-sheet filter. Name and policy-reference searches are not supported here; unrelated archive rows will not be returned.", ["Specify PERSAL number: exact source value", "Specify product: exact source value", "Specify source sheet: exact source value"], prior || plan);
    }
  }
  if (plan.identity && plan.metric !== "records") {
    clarification("This conversation is scoped to an exact record lookup. Start a new question to analyze an unfiltered register, rather than silently dropping that identity.", ["New question: Count rows by product"], prior || plan);
  }
  if (/\b(?:chart|graph)\b/i.test(text)) plan.chart = plan.metric === "monthly_status" ? "line" : plan.dimensions.includes("registerType") ? "stacked-bar" : "bar";
  if (plan.metric === "monthly_status" && !plan.period) {
    clarification("Monthly status analysis needs a month or month range with a year.", ["2026-01", "2026-01 to 2026-03"], plan);
  }
  if (plan.metric === "distinct" && plan.dimensions.length !== 1) {
    clarification("Which single source field should I count distinct values for?", ["Count distinct values by product", "Count distinct values by register"], plan);
  }
  if (plan.chart && (plan.metric === "count" || plan.metric === "premium_stats") && !plan.dimensions.length) {
    clarification("Choose how to group this result before charting it. Your current filters and register scope will be kept.", ["Break down the result by product", "Compare both registers"], plan);
  }
  if (plan.metric === "premium_stats" && plan.period) {
    if (!plan.filters.sheet) clarification("Premium totals cannot be filtered by a month header. Use an explicit source-sheet filter or start a new question.", ["New question: Analyze GRPREMIUM field", "Count monthly statuses for 2024-01"], prior || plan);
    delete plan.period;
  }
  if (plan.metric !== "monthly_status" && plan.period) {
    if (!plan.filters.sheet) clarification("This metric has no month filter. Specify a source sheet, or ask for monthly source-status counts.", ["Show monthly source statuses for 2026-01"], prior || plan);
    delete plan.period;
  }
  if (ambiguousPremium) {
    clarification(
      "Please specify the exact premium column: GRPREMIUM or PREMIUM.",
      ["Analyze the GRPREMIUM field", "Analyze the PREMIUM field"],
      plan,
    );
  }

  const expectedIntent = plan.metric === "quality" ? "DATA_QUALITY" : plan.metric === "records" ? "RECORD_RESEARCHER" : "REGISTER_ANALYST";
  if (forced && forced !== expectedIntent) {
    clarification(
      `The selected mode is limited to ${forced.replace(/_/g, " ").toLowerCase()} requests, but this request needs ${expectedIntent.replace(/_/g, " ").toLowerCase()} handling.`,
      [`Use ${expectedIntent.replace(/_/g, " ").toLowerCase()} mode`, "Ask a question that matches the selected mode"],
      plan,
    );
  }
  plan.intent = forced || expectedIntent;
  return plan;
}