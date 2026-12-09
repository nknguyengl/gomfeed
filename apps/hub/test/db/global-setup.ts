import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';
import { runMigrations } from '../../src/platform/db/migrate.ts';
import { bootstrapRoles, containerBackup, TEST_PASSWORDS, withCredentials } from './helpers.ts';

declare module 'vitest' {
  export interface ProvidedContext {
    containerId: string;
    superUrl: string;
    ownerUrl: string;
    appUrl: string;
    systemUrl: string;
    backupDir: string;
  }
}

let container: StartedPostgreSqlContainer | undefined;
let backupDir: string | undefined;

export async function setup(project: TestProject): Promise<void> {
  // Only this container is stopped in teardown; other containers on the machine are never touched.
  container = await new PostgreSqlContainer('postgres:18').start();
  backupDir = await mkdtemp(path.join(tmpdir(), 'hub-test-backups-'));
  const superUrl = container.getConnectionUri();
  await bootstrapRoles(superUrl);

  const ownerUrl = withCredentials(superUrl, 'hub_owner', TEST_PASSWORDS.hub_owner);
  await runMigrations({ connectionString: ownerUrl, backupDir, backup: containerBackup(container.getId()) });

  project.provide('containerId', container.getId());
  project.provide('superUrl', superUrl);
  project.provide('ownerUrl', ownerUrl);
  project.provide('appUrl', withCredentials(superUrl, 'hub_app', TEST_PASSWORDS.hub_app));
  project.provide('systemUrl', withCredentials(superUrl, 'hub_system', TEST_PASSWORDS.hub_system));
  project.provide('backupDir', backupDir);
}

export async function teardown(): Promise<void> {
  await container?.stop();
  if (backupDir) await rm(backupDir, { recursive: true, force: true });
}
