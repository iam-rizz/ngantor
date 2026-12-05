import { DurableObject } from "cloudflare:workers";
import {
  applyEvent,
  emptyOffice,
  type NgantorEvent,
  type OfficeState,
  RateLimiter,
} from "@ngantor/core";

const STATE_KEY = "state";
const EVENTS_PER_SECOND = 20;

export class Office extends DurableObject<Env> {
  private state: OfficeState = emptyOffice();
  private readonly limiter = new RateLimiter({
    perSecond: EVENTS_PER_SECOND,
    now: () => Date.now(),
  });

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.state = (await ctx.storage.get<OfficeState>(STATE_KEY)) ?? emptyOffice();
    });
  }

  async ingest(ev: NgantorEvent, credId: string): Promise<"ok" | "rate_limited"> {
    if (!this.limiter.allow(credId)) return "rate_limited";
    const { state, changes } = applyEvent(this.state, ev, Date.now());
    if (changes.length > 0) {
      await this.ctx.storage.put(STATE_KEY, state);
      this.state = state;
    }
    return "ok";
  }
}
