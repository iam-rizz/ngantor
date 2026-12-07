import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { timerScheduler } from "../src/scheduler";

const MAX_TIMEOUT_MS = 2_147_483_647;

describe("timerScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires once at the deadline and a new set replaces the old one", async () => {
    const fire = vi.fn();
    const s = timerScheduler(fire);
    await s.set(1000);
    await s.set(2000);
    vi.advanceTimersByTime(1999);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("null cancels the pending wake-up", async () => {
    const fire = vi.fn();
    const s = timerScheduler(fire);
    await s.set(1000);
    await s.set(null);
    vi.advanceTimersByTime(5000);
    expect(fire).not.toHaveBeenCalled();
  });

  it("re-arms deadlines beyond the setTimeout limit instead of firing early", async () => {
    const fire = vi.fn();
    const s = timerScheduler(fire);
    const at = MAX_TIMEOUT_MS * 2 + 10;
    await s.set(at);
    vi.advanceTimersByTime(MAX_TIMEOUT_MS * 2);
    expect(fire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10);
    expect(fire).toHaveBeenCalledTimes(1);
  });

  it("fires right away for a deadline in the past", async () => {
    const fire = vi.fn();
    await timerScheduler(fire).set(-5);
    vi.advanceTimersByTime(0);
    expect(fire).toHaveBeenCalledTimes(1);
  });
});
