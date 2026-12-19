/**
 * Server-owned practice session liveness and stale-session recovery timing constants.
 *
 * - Browser heartbeat interval: 30 seconds
 * - Stale active-session timeout: 120 seconds
 * - Server recovery sweep interval: 30 seconds
 */
export const SESSION_HEARTBEAT_INTERVAL_MS = 30_000;
export const SESSION_STALE_TIMEOUT_MS = 120_000;
export const SESSION_RECOVERY_SWEEP_INTERVAL_MS = 30_000;
