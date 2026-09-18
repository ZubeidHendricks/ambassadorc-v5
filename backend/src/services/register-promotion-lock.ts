// Promotion and verified corrections must serialize on the same transaction
// lock. Otherwise a promotion chunk could read an old correction state and
// create stale NEW/PENDING or unassigned records after corrections are saved.
export const HISTORICAL_REGISTER_OPERATION_LOCK_KEY =
  "historical-register-operational-promotion-v1";