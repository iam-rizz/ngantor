// Obviously fake: only ever accepted by the throwaway hub that playwright.config.ts starts.
export const E2E_TOKEN = "ngt_live_e2e_not_a_real_token_0000000000";
export const E2E_PORT = 8799;

// Fake admin login for the throwaway hub only. The password is hashed in playwright.config.ts.
export const E2E_USER = "e2e";
export const E2E_PASSWORD = "e2e-password-not-secret";
export const E2E_SESSION_SECRET = "e2e-session-secret-not-real-0123456789abcdef";

// Fake Hermes webhook secret (32+ chars) for the throwaway hub only.
export const E2E_HERMES_SECRET = "e2e-hermes-secret-not-real-0123456789abcdef";
