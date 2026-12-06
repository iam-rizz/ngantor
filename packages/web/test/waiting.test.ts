import { describe, expect, it } from "vitest";
import { headerText, titleText, waitingCount, waitingLabel } from "../src/waiting";

const NOW = Date.parse("2026-12-06T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("waitingLabel", () => {
  it("says under a minute at 59 s", () => {
    expect(waitingLabel(ago(59_000), NOW)).toBe("Menunggu kamu · < 1 mnt");
  });
  it("says 1 mnt at 60 s", () => {
    expect(waitingLabel(ago(60_000), NOW)).toBe("Menunggu kamu · 1 mnt");
  });
  it("floors minutes at 61 min", () => {
    expect(waitingLabel(ago(61 * 60_000 + 30_000), NOW)).toBe("Menunggu kamu · 61 mnt");
  });
  it("treats a future since as under a minute", () => {
    expect(waitingLabel(ago(-5_000), NOW)).toBe("Menunggu kamu · < 1 mnt");
  });
  it("drops the duration for an invalid date", () => {
    expect(waitingLabel("not a date", NOW)).toBe("Menunggu kamu");
  });
});

describe("waitingCount", () => {
  it("counts only waiting agents", () => {
    const agents = [{ status: "waiting" }, { status: "coding" }, { status: "waiting" }];
    expect(waitingCount(agents)).toBe(2);
    expect(waitingCount(new Set(agents).values())).toBe(2);
    expect(waitingCount([])).toBe(0);
  });
});

describe("headerText", () => {
  it("omits the waiting part at zero", () => {
    expect(headerText(3, 0)).toBe("3 agent di kantor");
  });
  it("appends the waiting count", () => {
    expect(headerText(3, 2)).toBe("3 agent di kantor · 2 menunggu kamu");
  });
});

describe("titleText", () => {
  it("is the bare name at zero", () => {
    expect(titleText("Ngantor", 0)).toBe("Ngantor");
  });
  it("prefixes the count", () => {
    expect(titleText("Ngantor", 2)).toBe("(2) Ngantor");
  });
});
