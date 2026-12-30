import { createApp, lakebase, server, serving } from '@databricks/appkit';
import { setupKnowledgeBaseDatabase } from './routes/knowledge-base/database';
import { setupKnowledgeBaseRoutes } from './routes/knowledge-base/note-routes';
import { setupTagRoutes } from './routes/knowledge-base/tag-routes';
import { setupTimeRoutes } from './routes/knowledge-base/time-routes';
import { setupSearchRoutes } from './routes/knowledge-base/search-routes';
import { setupAssistantRoutes } from './routes/knowledge-base/assistant-routes';
import { setupRagRoutes, reindexNoteForRequest } from './rag/rag-routes';
import { loadRagConfig } from './rag/config';

const ragConfig = loadRagConfig();
process.env.DATABRICKS_ENDPOINT = ragConfig.chatEndpoint;
process.env.DATABRICKS_EMBEDDING_ENDPOINT = ragConfig.embeddingEndpoint;
process.env.DATABRICKS_SERVING_ENDPOINT_NAME =
  process.env.DATABRICKS_SERVING_ENDPOINT_NAME?.trim() || ragConfig.chatEndpoint;

createApp({
  plugins: [
    lakebase(),
    server(),
    serving({
      endpoints: {
        default: { env: 'DATABRICKS_SERVING_ENDPOINT_NAME' },
        chat: { env: 'DATABRICKS_ENDPOINT' },
        embeddings: { env: 'DATABRICKS_EMBEDDING_ENDPOINT' },
      },
    }),
  ],
  async onPluginsReady(appkit) {
    await setupKnowledgeBaseDatabase(appkit.lakebase);
    setupKnowledgeBaseRoutes({
      ...appkit,
      onNoteChanged: async (req, userId, noteId) => {
        await reindexNoteForRequest(appkit, req, userId, noteId);
      },
    });
    setupTagRoutes(appkit);
    setupTimeRoutes(appkit);
    setupSearchRoutes(appkit);
    setupAssistantRoutes(appkit);
    setupRagRoutes(appkit);
    appkit.server.extend((app) => {
      app.get('/health', (_req, res) => {
        res.json({ status: 'ok' });
      });
    });
  },
}).catch((error: unknown) => {
  console.error('[app] Startup failed:', error);
  process.exitCode = 1;
});
