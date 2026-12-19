/**
 * Agents who no longer work for LifeSaver.
 *
 * Their historical register sales stay in the database (nothing is deleted),
 * but the Sales dashboard, pipeline and agent filter hide them by default.
 * Users can tick "Show former agents" on the Sales page to see them again.
 *
 * Names are matched against the register agent name, ignoring case and
 * extra spaces. Add or remove names here and republish.
 */
export const FORMER_REGISTER_AGENTS: string[] = [
  "Cheryl Jonker",
];
