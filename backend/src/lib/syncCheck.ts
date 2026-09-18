export async function hasSyncTables(): Promise<boolean> {
  // Existing legacy staging tables must never replace the operational records.
  return false;
}
