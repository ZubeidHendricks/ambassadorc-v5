import type sql from "mssql";

/**
 * The app now operates from its local registers and CRM, not the legacy server.
 * Guard the connection boundary as well as UI/scheduler entry points so neither
 * sync nor writeback can accidentally connect.
 */
export async function getMssqlPool(): Promise<sql.ConnectionPool> {
  throw new Error("Legacy database connections are disabled. Use register-backed operations.");
}

export async function closeMssqlPool(): Promise<void> {
  // No legacy connection is opened.
}