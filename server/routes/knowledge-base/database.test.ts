import { describe, expect, test, vi } from 'vitest';
import {
  setupKnowledgeBaseDatabase,
  withUserTransaction,
  type KnowledgeBaseDatabase,
  type UserScopedClient,
} from './database';
import { setupLakebaseSchema } from '../lakebase/schema';

function createDatabase(
  queryHandler: (
    text: string,
    values?: unknown[]
  ) => Record<string, unknown>[] | Promise<Record<string, unknown>[]> = () => []
) {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  let released = false;
  let destroyed = false;
  const client: UserScopedClient = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]) {
      calls.push({ text, values });
      return {
        rows: (await queryHandler(text, values)) as T[],
        rowCount: 0,
      };
    },
    release(error) {
      released = true;
      destroyed = error === true || error instanceof Error;
    },
  };
  const database: KnowledgeBaseDatabase = {
    query(text, values) {
      calls.push({ text, values });
      return Promise.resolve({ rows: [] });
    },
    pool: {
      connect() {
        return Promise.resolve(client);
      },
    },
  };
  return { database, calls, wasReleased: () => released, wasDestroyed: () => destroyed };
}

describe('knowledge base database setup', () => {
  test('creates tenant-owned tables, RLS policies, indexes, and app-role grants without destructive SQL', async () => {
    const { database, calls } = createDatabase();

    await setupKnowledgeBaseDatabase(database);

    const sql = calls.map(({ text }) => text).join('\n');
    for (const table of ['notes', 'tags', 'note_tags', 'note_links', 'time_entries']) {
      expect(sql).toContain(`app.${table}`);
      expect(sql).toContain(`ALTER TABLE app.${table} FORCE ROW LEVEL SECURITY`);
    }
    expect(sql).toContain(`current_setting('app.user_id', true)`);
    expect(sql).toContain('GRANT USAGE, CREATE ON SCHEMA app TO CURRENT_USER');
    expect(sql).toContain('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA app TO CURRENT_USER');
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
  });

  test('continues startup when an ownership-required migration returns 42501', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const statements: string[] = [];
    const database = {
      async query(text: string) {
        statements.push(text);
        if (text.includes('ALTER TABLE app.note_versions ADD COLUMN IF NOT EXISTS version_number')) {
          throw Object.assign(new Error('must be owner'), { code: '42501' });
        }
        return { rows: [] };
      },
    };

    try {
      await setupLakebaseSchema(database);
      expect(statements).toContain(
        'ALTER TABLE app.note_versions ADD COLUMN IF NOT EXISTS version_number BIGINT'
      );
      expect(warn).toHaveBeenCalled();
      expect(warn.mock.calls[0]?.[0]).toContain('ownership or privilege is required');
    } finally {
      warn.mockRestore();
    }
  });

  test('rethrows unexpected migration errors', async () => {
    const database = {
      async query(text: string) {
        if (text.includes('ALTER TABLE app.note_versions ADD COLUMN IF NOT EXISTS version_number')) {
          throw Object.assign(new Error('syntax error'), { code: '42601' });
        }
        return { rows: [] };
      },
    };

    await expect(setupLakebaseSchema(database)).rejects.toMatchObject({ code: '42601' });
  });
});

describe('user-scoped database transactions', () => {
  test('sets the owner in a transaction and commits before releasing the connection', async () => {
    const { database, calls, wasReleased } = createDatabase();

    await withUserTransaction(database, 'alice', async (client) => {
      await client.query('SELECT 1');
    });

    expect(calls.map(({ text }) => text.trim())).toEqual([
      'BEGIN',
      `SELECT set_config('app.user_id', $1, true)`,
      'SELECT 1',
      'COMMIT',
    ]);
    expect(calls[1].values).toEqual(['alice']);
    expect(wasReleased()).toBe(true);
  });

  test('rolls back failed work and releases the connection', async () => {
    const { database, calls, wasReleased } = createDatabase();

    await expect(
      withUserTransaction(database, 'alice', () => Promise.reject(new Error('simulated failure')))
    ).rejects.toThrow('simulated failure');

    expect(calls[calls.length - 1]?.text).toBe('ROLLBACK');
    expect(wasReleased()).toBe(true);
  });

  test('destroys the connection if rollback also fails without masking the original error', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { database, wasReleased, wasDestroyed } = createDatabase((text) => {
      if (text === 'ROLLBACK') {
        throw new Error('rollback failure');
      }
      return [];
    });

    try {
      await expect(
        withUserTransaction(database, 'alice', () => Promise.reject(new Error('work failure')))
      ).rejects.toThrow('work failure');
      expect(wasReleased()).toBe(true);
      expect(wasDestroyed()).toBe(true);
      expect(logError).toHaveBeenCalledOnce();
    } finally {
      logError.mockRestore();
    }
  });
});
