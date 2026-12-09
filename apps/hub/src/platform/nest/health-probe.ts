import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { APP_POOL } from './db-tokens.ts';

/** Readiness: the app pool answers a trivial query. */
@Injectable()
export class HealthProbe {
  constructor(@Inject(APP_POOL) private readonly pool: pg.Pool) {}

  async ready(): Promise<boolean> {
    try {
      await this.pool.query('select 1');
      return true;
    } catch {
      return false;
    }
  }
}
