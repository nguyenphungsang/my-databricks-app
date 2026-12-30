import express from 'express';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { KnowledgeBaseDatabase, UserScopedClient } from './database';
import { setupAssistantRoutes } from './assistant-routes';

function createDatabase(rows: Record<string, unknown>[] = []) {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const client: UserScopedClient = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]) {
      calls.push({ text, values });
      return { rows: (text.includes('FROM app.notes n') ? rows : []) as T[], rowCount: rows.length };
    },
    release() {},
  };
  const database: KnowledgeBaseDatabase = {
    query: async () => ({ rows: [] }),
    pool: { connect: async () => client },
  };
  return { database, calls };
}

function createDatabaseWithHandler(
  handler: (text: string) => Record<string, unknown>[]
) {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const client: UserScopedClient = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]) {
      calls.push({ text, values });
      const rows = handler(text);
      return { rows: rows as T[], rowCount: rows.length };
    },
    release() {},
  };
  const database: KnowledgeBaseDatabase = {
    query: async () => ({ rows: [] }),
    pool: { connect: async () => client },
  };
  return { database, calls };
}

async function startApi(database: KnowledgeBaseDatabase, invoke?: (body: Record<string, unknown>) => Promise<unknown>) {
  const app = express();
  app.use(express.json());
  const appkit = {
    lakebase: database,
    asUser: invoke
      ? () => ({
          serving: () => ({ invoke }),
        })
      : undefined,
    server: {
      extend(register: (registeredApp: express.Application) => void) {
        register(app);
      },
    },
  };
  setupAssistantRoutes(appkit);
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Failed to bind test server');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

describe('assistant routes', () => {
  afterEach(() => {
    delete process.env.DATABRICKS_ENDPOINT;
    delete process.env.DATABRICKS_SERVING_ENDPOINT_NAME;
  });

  test('reports Lakebase retrieval and optional model status', async () => {
    const db = createDatabase();
    const api = await startApi(db.database);
    try {
      const response = await fetch(`${api.url}/api/assistant/status`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        configured: false,
        endpointName: null,
        retrieval: 'lakebase',
        authenticated: false,
      });
    } finally {
      await api.close();
    }
  });

  test('uses a parameterized user transaction and retrieval-only fallback', async () => {
    const db = createDatabase([{
      id: '42',
      title: 'Databricks plan',
      priority: 'high',
      status: 'published',
      snippet: 'Use Lakebase and AppKit.',
      tags: [{ id: '7', name: 'Architecture', color: null }],
      links: [],
    }]);
    const api = await startApi(db.database);
    try {
      const response = await fetch(`${api.url}/api/assistant/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-user': 'alice@example.com',
        },
        body: JSON.stringify({ message: 'Lakebase architecture' }),
      });

      expect(response.status).toBe(200);
      const payload = await response.json() as { answer: string; mode: string; sources: unknown[] };
      expect(payload.mode).toBe('retrieval');
      expect(payload.answer).toBe('Based on 1 relevant note:');
      expect(payload.sources).toHaveLength(1);
      expect(db.calls.find(({ text }) => text.includes('FROM app.notes n'))?.values).toEqual([
        'alice@example.com',
        'Lakebase architecture',
      ]);
      expect(db.calls.find(({ text }) => text.includes('set_config'))?.values).toEqual(['alice@example.com']);
    } finally {
      await api.close();
    }
  });

  test('answers note count questions directly from active and archived counts', async () => {
    const db = createDatabase([{ active_count: '3', archived_count: '2' }]);
    const api = await startApi(db.database);
    try {
      const response = await fetch(`${api.url}/api/assistant/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-user': 'alice@example.com',
        },
        body: JSON.stringify({ message: 'How many notes do I have?' }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        answer: 'You have 3 active notes and 2 archived notes, for 5 total notes.',
        sources: [],
        mode: 'retrieval',
      });

      expect(db.calls.find(({ text }) => text.includes('COUNT(*) FILTER'))?.values).toEqual(['alice@example.com']);
      expect(db.calls.some(({ text }) => text.includes('FROM app.notes n') && text.includes('ts_rank'))).toBe(false);
    } finally {
      await api.close();
    }
  });

  test('lists all active notes with clickable source rows', async () => {
    const db = createDatabaseWithHandler((text) => {
      if (text.includes('WHERE n.user_id = $1 AND n.status <>')) {
        return [{
          id: '42',
          title: 'Active note',
          priority: 'medium',
          status: 'published',
          snippet: 'Active content',
          tags: [],
          links: [],
        }];
      }
      return [];
    });
    const api = await startApi(db.database);
    try {
      const response = await fetch(`${api.url}/api/assistant/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-user': 'alice@example.com',
        },
        body: JSON.stringify({ message: 'List all notes' }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        answer: 'Based on 1 active note:',
        sources: [{
          id: '42',
          title: 'Active note',
          priority: 'medium',
          status: 'published',
          snippet: 'Active content',
          tags: [],
          links: [],
        }],
        mode: 'retrieval',
      });
      expect(db.calls.some(({ text }) => text.includes('WHERE n.user_id = $1 AND n.status <>'))).toBe(true);
    } finally {
      await api.close();
    }
  });

  test('mentions archived title matches when active retrieval finds nothing', async () => {
    const db = createDatabaseWithHandler((text) => {
      if (text.includes("AND n.status = 'archived'") && text.includes('n.title ILIKE')) {
        return [{
          id: '7',
          title: 'one one',
          priority: 'low',
          status: 'archived',
          snippet: 'Archived content',
          tags: [],
          links: [],
        }];
      }
      return [];
    });
    const api = await startApi(db.database);
    try {
      const response = await fetch(`${api.url}/api/assistant/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-user': 'alice@example.com',
        },
        body: JSON.stringify({ message: 'one one' }),
      });
      expect(response.status).toBe(200);
      const payload = await response.json() as { answer: string; sources: Array<{ id: string; status: string }> };
      expect(payload.answer).toBe('No active notes matched. I found 1 archived note by title:');
      expect(payload.sources).toEqual([{
        id: '7',
        title: 'one one',
        priority: 'low',
        status: 'archived',
        snippet: 'Archived content',
        tags: [],
        links: [],
      }]);
    } finally {
      await api.close();
    }
  });

  test('returns generic JSON on database failures without leaking details', async () => {
    const logError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const database: KnowledgeBaseDatabase = {
      query: async () => ({ rows: [] }),
      pool: {
        connect: async () => ({
          async query() {
            throw new Error('private PostgreSQL detail');
          },
          release() {},
        }),
      },
    };
    const api = await startApi(database);
    try {
      const response = await fetch(`${api.url}/api/assistant/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-user': 'alice@example.com',
        },
        body: JSON.stringify({ message: 'hello' }),
      });

      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ error: 'Failed to retrieve assistant context' });
    } finally {
      logError.mockRestore();
      await api.close();
    }
  });

  test('loads persisted history for the authenticated user', async () => {
    const db = createDatabase();
    const api = await startApi(db.database);
    try {
      const response = await fetch(`${api.url}/api/assistant/history`, {
        headers: { 'x-forwarded-user': 'alice@example.com' },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([]);
      expect(db.calls.find(({ text }) => text.includes('FROM app.chat_messages'))?.values)
        .toEqual(['alice@example.com']);
    } finally {
      await api.close();
    }
  });
});
