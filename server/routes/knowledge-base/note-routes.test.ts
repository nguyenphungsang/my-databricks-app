import express from 'express';
import { describe, expect, test, vi } from 'vitest';
import type { KnowledgeBaseDatabase, UserScopedClient } from './database';
import { setupKnowledgeBaseRoutes } from './note-routes';

type QueryCall = { text: string; values?: unknown[] };
type QueryHandler = (
  text: string,
  values?: unknown[]
) => Record<string, unknown>[] | Promise<Record<string, unknown>[]>;

function createDatabase(queryHandler: QueryHandler = () => []) {
  const calls: QueryCall[] = [];
  let connectionCount = 0;
  let released = 0;
  const client: UserScopedClient = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]) {
      calls.push({ text, values });
      const rows = await queryHandler(text, values);
      return { rows: rows as T[], rowCount: rows.length };
    },
    release() {
      released += 1;
    },
  };
  const database: KnowledgeBaseDatabase = {
    query() {
      return Promise.resolve({ rows: [] });
    },
    pool: {
      connect() {
        connectionCount += 1;
        return Promise.resolve(client);
      },
    },
  };
  return {
    database,
    calls,
    get connectionCount() {
      return connectionCount;
    },
    get released() {
      return released;
    },
  };
}

async function startApi(database: KnowledgeBaseDatabase) {
  const app = express();
  app.use(express.json());
  setupKnowledgeBaseRoutes({
    lakebase: database,
    server: {
      extend(register) {
        register(app);
      },
    },
  });

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind the test server to a TCP port');
  }
  const port = address.port;
  return {
    url: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

describe('knowledge base note routes', () => {
  test('requires a user identity in production before acquiring a database connection', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const db = createDatabase();
    const api = await startApi(db.database);

    try {
      const response = await fetch(`${api.url}/api/notes`);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'Authenticated user identity is required' });
      expect(db.connectionCount).toBe(0);
    } finally {
      await api.close();
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
    }
  });

  test('sets the forwarded user identity in the transaction before listing notes', async () => {
    const db = createDatabase();
    const api = await startApi(db.database);

    try {
      const response = await fetch(`${api.url}/api/notes?priority=high`, {
        headers: { 'x-forwarded-user': 'alice@example.com' },
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([]);
      expect(db.calls.find(({ text }) => text.includes('set_config'))?.values).toEqual(['alice@example.com']);
      expect(db.calls.find(({ text }) => text.includes('FROM app.notes n'))?.text).toContain('n.user_id = $1');
      expect(db.calls[db.calls.length - 1]?.text).toBe('COMMIT');
      expect(db.released).toBe(1);
    } finally {
      await api.close();
    }
  });

  test('creates a note and tags atomically and returns the complete note', async () => {
    const db = createDatabase((text) => {
      if (text.includes('INSERT INTO app.notes')) return [{ id: '42' }];
      if (text.includes('INSERT INTO app.tags')) return [{ id: '9' }];
      if (text.includes('SELECT COALESCE(MAX(version_number), 0) + 1')) return [{ next_version: '1' }];
      if (text.includes('INSERT INTO app.note_versions')) return [];
      if (text.includes('SELECT\n        n.id')) {
        return [
          {
            id: '42',
            title: 'Research',
            content: 'Keep findings here',
            priority: 'high',
            status: 'published',
            tags: [{ id: '9', name: 'Work', color: null }],
            outgoing_links: [],
            backlinks: [],
            total_time_seconds: '0',
          },
        ];
      }
      return [];
    });

    async function runVersionHistoryTest() {
      const db = createDatabase((text) => {
        if (text.includes('SELECT title, content, priority, status') && text.includes('FOR UPDATE')) {
          return [{ title: 'Original', content: 'Old content', priority: 'medium', status: 'draft' }];
        }
        if (text.includes('UPDATE app.notes SET') && text.includes('RETURNING id')) return [{ id: '42' }];
        if (text.includes('SELECT COALESCE(MAX(version_number), 0) + 1')) return [{ next_version: '2' }];
        if (text.includes('INSERT INTO app.note_versions')) return [];
        if (text.includes('SELECT id FROM app.notes')) return [{ id: '42' }];
        if (text.includes('FROM app.note_versions WHERE user_id = $1 AND note_id = $2')) {
          return [{
            id: '8',
            note_id: '42',
            version_number: '2',
            title: 'Updated',
            content: 'New content',
            priority: 'high',
            status: 'published',
            change_summary: 'Updated title, content',
            created_by: 'alice@example.com',
            created_at: '2026-12-29T14:00:00Z',
          }];
        }
        if (text.includes('SELECT id, version_number, title, content, priority, status')) {
          return [{
            id: '8',
            version_number: '2',
            title: 'Updated',
            content: 'New content',
            priority: 'high',
            status: 'published',
          }];
        }
        if (text.includes('UPDATE app.notes') && text.includes('SET title = $3')) return [];
        if (text.includes('SELECT\n        n.id')) {
          return [{
            id: '42',
            title: 'Updated',
            content: 'New content',
            priority: 'high',
            status: 'published',
            tags: [],
            outgoing_links: [],
            backlinks: [],
            total_time_seconds: '0',
          }];
        }
        return [];
      });
      const api = await startApi(db.database);

      try {
        const updateResponse = await fetch(`${api.url}/api/notes/42`, {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-user': 'alice@example.com',
          },
          body: JSON.stringify({ title: 'Updated', content: 'New content', priority: 'high', status: 'published' }),
        });
        expect(updateResponse.status).toBe(200);
        expect(db.calls.some(({ text }) => text.includes('INSERT INTO app.note_versions'))).toBe(true);

        const listResponse = await fetch(`${api.url}/api/notes/42/versions`, {
          headers: { 'x-forwarded-user': 'alice@example.com' },
        });
        expect(listResponse.status).toBe(200);
        expect(await listResponse.json()).toEqual([{
          id: '8',
          note_id: '42',
          version_number: '2',
          title: 'Updated',
          content: 'New content',
          priority: 'high',
          status: 'published',
          change_summary: 'Updated title, content',
          created_by: 'alice@example.com',
          created_at: '2026-12-29T14:00:00Z',
        }]);
        expect(db.calls.find(({ text }) => text.includes('ORDER BY version_number DESC'))?.text).toContain(
          'version_number DESC, created_at DESC'
        );

        const restoreResponse = await fetch(`${api.url}/api/notes/42/versions/8/restore`, {
          method: 'POST',
          headers: { 'x-forwarded-user': 'alice@example.com' },
        });
        expect(restoreResponse.status).toBe(200);
        expect(db.calls.filter(({ text }) => text.includes('INSERT INTO app.note_versions')).length).toBe(2);
        expect(db.calls.some(({ text }) => text.includes('SET title = $3, content = $4, priority = $5, status = $6'))).toBe(
          true
        );
      } finally {
        await api.close();
      }
    }
    await runVersionHistoryTest();
    const api = await startApi(db.database);

    try {
      const response = await fetch(`${api.url}/api/notes`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-user': 'alice@example.com',
        },
        body: JSON.stringify({
          title: 'Research',
          content: 'Keep findings here',
          priority: 'high',
          status: 'published',
          tags: ['Work'],
        }),
      });
      const note = (await response.json()) as { tags: Array<{ id: string; name: string; color: null }> };

      expect(response.status).toBe(201);
      expect(note.tags).toEqual([{ id: '9', name: 'Work', color: null }]);
      expect(db.calls.some(({ text, values }) => text.includes('INSERT INTO app.tags') && values?.[2] === 'work')).toBe(
        true
      );
      expect(db.calls[db.calls.length - 1]?.text).toBe('COMMIT');
    } finally {
      await api.close();
    }
  });

  test('rolls back a note when tag creation fails and returns no database details', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const db = createDatabase((text) => {
      if (text.includes('INSERT INTO app.notes')) return [{ id: '42' }];
      if (text.includes('INSERT INTO app.tags')) throw new Error('private database detail');
      return [];
    });
    const api = await startApi(db.database);

    try {
      const response = await fetch(`${api.url}/api/notes`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-user': 'alice@example.com',
        },
        body: JSON.stringify({ title: 'Research', tags: ['Work'] }),
      });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'Failed to create note' });
      expect(db.calls[db.calls.length - 1]?.text).toBe('ROLLBACK');
      expect(db.released).toBe(1);
    } finally {
      logError.mockRestore();
      await api.close();
    }
  });

  test('uses the configured local-only identity fallback in development', async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousLocalUser = process.env.LOCAL_DEV_USER_ID;
    process.env.NODE_ENV = 'development';
    process.env.LOCAL_DEV_USER_ID = 'local-alex';
    const db = createDatabase();
    const api = await startApi(db.database);

    try {
      const response = await fetch(`${api.url}/api/notes`);
      expect(response.status).toBe(200);
      expect(db.calls.find(({ text }) => text.includes('set_config'))?.values).toEqual(['local-alex']);
    } finally {
      await api.close();
      if (previousNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousNodeEnv;
      }
      if (previousLocalUser === undefined) {
        delete process.env.LOCAL_DEV_USER_ID;
      } else {
        process.env.LOCAL_DEV_USER_ID = previousLocalUser;
      }
    }
  });
});
