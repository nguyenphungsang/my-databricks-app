import express from 'express';
import { describe, expect, test } from 'vitest';
import type { KnowledgeBaseDatabase } from './routes/knowledge-base/database';
import { setupKnowledgeBaseRoutes } from './routes/knowledge-base/note-routes';
import { setupTagRoutes } from './routes/knowledge-base/tag-routes';
import { setupTimeRoutes } from './routes/knowledge-base/time-routes';
import { setupSearchRoutes } from './routes/knowledge-base/search-routes';
import { setupAssistantRoutes } from './routes/knowledge-base/assistant-routes';

const exactApiRoutes = [
  'DELETE /api/notes/:id',
  'DELETE /api/notes/:id/links/:linkId',
  'DELETE /api/notes/:id/tags/:tagId',
  'DELETE /api/tags/:id',
  'GET /api/assistant/status',
  'GET /api/assistant/history',
  'GET /api/notes',
  'GET /api/notes/:id',
  'GET /api/notes/:id/links',
  'GET /api/notes/:id/tags',
  'GET /api/notes/:id/time',
  'GET /api/notes/:id/versions',
  'GET /api/search',
  'GET /api/tags',
  'GET /api/time/summary',
  'GET /health',
  'PATCH /api/notes/:id',
  'PATCH /api/notes/:id/time/stop',
  'PATCH /api/tags/:id',
  'POST /api/assistant/chat',
  'POST /api/notes',
  'POST /api/notes/:id/archive',
  'POST /api/notes/:id/links',
  'POST /api/notes/:id/tags',
  'POST /api/notes/:id/time/start',
  'POST /api/notes/:id/unarchive',
  'POST /api/notes/:id/versions/:versionId/restore',
  'POST /api/tags',
] as const;

describe('knowledge base route contract smoke test', () => {
  test('registers the exact finalized route contract', () => {
    const app = express();
    app.use(express.json());
    const database: KnowledgeBaseDatabase = {
      query: async () => ({ rows: [] }),
      pool: {
        connect: async () => ({
          query: async () => ({ rows: [], rowCount: 0 }),
          release: () => undefined,
        }),
      },
    };
    const appkit = {
      lakebase: database,
      server: {
        extend(register: (registeredApp: express.Application) => void) {
          register(app);
        },
      },
    };

    const registered: string[] = [];
    app.get = ((path: string) => {
      registered.push(`GET ${path}`);
      return app;
    }) as typeof app.get;
    app.post = ((path: string) => {
      registered.push(`POST ${path}`);
      return app;
    }) as typeof app.post;
    app.patch = ((path: string) => {
      registered.push(`PATCH ${path}`);
      return app;
    }) as typeof app.patch;
    app.delete = ((path: string) => {
      registered.push(`DELETE ${path}`);
      return app;
    }) as typeof app.delete;

    setupKnowledgeBaseRoutes(appkit);
    setupTagRoutes(appkit);
    setupTimeRoutes(appkit);
    setupSearchRoutes(appkit);
    setupAssistantRoutes(appkit);
    registered.push('GET /health');

    expect([...registered].sort()).toEqual([...exactApiRoutes].sort());
  });
});
