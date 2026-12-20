import { describe, expect, test } from 'vitest';
import {
  type ApplicationKubernetesApiTransport,
  applicationCnpgArchiveIsReady,
} from '../src/aws-platform-final-backup.js';

const destinationPath = 's3://example-platform-backups-123456789012/postgres/platform';
const destination = `${destinationPath}/platform-g2`;

function clusterTransport(status: number, body: unknown): ApplicationKubernetesApiTransport {
  return async () => ({ status, body });
}

describe('applicationCnpgArchiveIsReady', () => {
  test('returns true for a healthy cluster archiving to the expected generation', async () => {
    const ready = await applicationCnpgArchiveIsReady(
      clusterTransport(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: { conditions: [{ type: 'Ready', status: 'True' }] },
      }),
      'platform-postgres',
      'platform',
      destination,
    );
    expect(ready).toBe(true);
  });

  test('returns true for a degraded existing cluster with a live primary and ContinuousArchiving=True', async () => {
    const withReadyInstances = await applicationCnpgArchiveIsReady(
      clusterTransport(200, {
        spec: { backup: { barmanObjectStore: { destinationPath: `${destinationPath}/`, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ClusterIsNotReady' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
      'platform-postgres',
      'platform',
      destination,
    );
    expect(withReadyInstances).toBe(true);

    const withPrimaryOnly = await applicationCnpgArchiveIsReady(
      clusterTransport(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
      'platform-postgres',
      'platform',
      destination,
    );
    expect(withPrimaryOnly).toBe(true);
  });

  test('throws POSTGRES_ARCHIVE_GENERATION_MISMATCH when a degraded live cluster archives to another generation', async () => {
    await expect(applicationCnpgArchiveIsReady(
      clusterTransport(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g1' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
      'platform-postgres',
      'platform',
      destination,
    )).rejects.toThrow(/^POSTGRES_ARCHIVE_GENERATION_MISMATCH/u);
  });

  test('returns false for missing, deleting, unbootstrapped, or non-archiving clusters so preflight fails closed', async () => {
    expect(await applicationCnpgArchiveIsReady(
      clusterTransport(404, { message: 'not found' }),
      'platform-postgres',
      'platform',
      destination,
    )).toBe(false);

    expect(await applicationCnpgArchiveIsReady(
      clusterTransport(200, {
        metadata: { deletionTimestamp: '2026-12-06T03:45:00Z' },
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
      'platform-postgres',
      'platform',
      destination,
    )).toBe(false);

    expect(await applicationCnpgArchiveIsReady(
      clusterTransport(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 0,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
      'platform-postgres',
      'platform',
      destination,
    )).toBe(false);

    expect(await applicationCnpgArchiveIsReady(
      clusterTransport(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'False' },
          ],
        },
      }),
      'platform-postgres',
      'platform',
      destination,
    )).toBe(false);
  });

  test('throws POSTGRES_RESTORE_CHECK_FAILED on unexpected API status', async () => {
    await expect(applicationCnpgArchiveIsReady(
      clusterTransport(500, { message: 'internal error' }),
      'platform-postgres',
      'platform',
      destination,
    )).rejects.toThrow(/^POSTGRES_RESTORE_CHECK_FAILED/u);
  });
});
