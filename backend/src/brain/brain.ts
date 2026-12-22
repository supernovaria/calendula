import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';
import { BrainCore } from './brain-core';
import { FEATURES } from '../features';
import { durableObjectSql } from './sql';

/**
 * The Durable Object holding the brain. One per installation (addressed by the name
 * "owner"). All logic lives in BrainCore; this class only connects it to the runtime.
 */
export class Brain extends DurableObject<Env> {
  private readonly core: BrainCore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.core = new BrainCore({
      sql: durableObjectSql(ctx.storage),
      env,
      alarm: {
        get: () => ctx.storage.getAlarm(),
        set: (at) => ctx.storage.setAlarm(at),
      },
      fetch: (input, init) => fetch(input, init),
      features: FEATURES,
    });
  }

  override fetch(request: Request): Promise<Response> {
    return this.core.fetch(request);
  }

  override alarm(): Promise<void> {
    return this.core.alarm();
  }

  /** Called by the hourly cron over RPC. */
  nudge(): Promise<void> {
    return this.core.nudge();
  }
}
