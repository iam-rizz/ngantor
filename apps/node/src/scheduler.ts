import type { Scheduler } from "@ngantor/hub";

// setTimeout overflows above 2^31-1 ms and fires at once, so longer waits are re-armed in steps.
const MAX_TIMEOUT_MS = 2_147_483_647;

// One pending wake-up, like a Durable Object alarm: each set replaces the previous one.
export function timerScheduler(onFire: () => void): Scheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const arm = (at: number) => {
    const delay = at - Date.now();
    if (delay > MAX_TIMEOUT_MS) {
      timer = setTimeout(() => arm(at), MAX_TIMEOUT_MS);
    } else {
      timer = setTimeout(
        () => {
          timer = undefined;
          onFire();
        },
        Math.max(0, delay),
      );
    }
  };

  return {
    async set(at) {
      clearTimeout(timer);
      timer = undefined;
      if (at !== null) arm(at);
    },
  };
}
