import { describe, expect, it } from "vitest";
import { LOGOUT_FAILED_TEXT, runLogout } from "../src/session";

const setup = (result: boolean) => {
  const calls: string[] = [];
  const deps = {
    logout: async () => result,
    onSignedOut: () => calls.push("signedOut"),
    showError: (text: string) => calls.push(`error:${text}`),
    clearError: () => calls.push("clear"),
  };
  return { calls, deps };
};

describe("runLogout", () => {
  it("signs out only when the hub confirms", async () => {
    const ok = setup(true);
    await runLogout(ok.deps);
    expect(ok.calls).toContain("signedOut");
    const bad = setup(false);
    await runLogout(bad.deps);
    expect(bad.calls).not.toContain("signedOut");
  });

  it("shows the error text on failure", async () => {
    const { calls, deps } = setup(false);
    await runLogout(deps);
    expect(calls).toEqual([`error:${LOGOUT_FAILED_TEXT}`]);
    expect(LOGOUT_FAILED_TEXT).toBe("Gagal keluar. Periksa koneksi lalu coba lagi.");
  });

  it("clears an old error on success", async () => {
    const { calls, deps } = setup(true);
    await runLogout(deps);
    expect(calls).toEqual(["clear", "signedOut"]);
  });
});
