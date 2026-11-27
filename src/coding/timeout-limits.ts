/**
 * A coding run's timeout bounds (codingProfile.timeoutSec). Imports nothing, so a launcher's spec
 * checks (command-timeouts.ts via providers/jobs/run-settings-env.ts) can use them without importing
 * profile.ts, which imports the Docker launcher's isolation module. profile.ts re-exports both.
 */
export const MIN_CODING_TIMEOUT_SEC = 60;
export const MAX_CODING_TIMEOUT_SEC = 7200;
