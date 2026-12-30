import type { Application, Request, Response } from 'express';
import { withUserTransaction, type KnowledgeBaseDatabase } from './database';

interface SearchAppKit {
  lakebase: KnowledgeBaseDatabase;
  server: { extend(register: (app: Application) => void): void };
}

function requireUser(req: Request, res: Response): string | null {
  const userId = req.get('x-forwarded-user')?.trim();
  if (userId) return userId;
  if (process.env.NODE_ENV === 'development') return process.env.LOCAL_DEV_USER_ID?.trim() || 'local-dev';
  res.status(401).json({ error: 'Authenticated user identity is required' });
  return null;
}

export function setupSearchRoutes(appkit: SearchAppKit): void {
  appkit.server.extend((app) => {
    app.get('/api/search', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 500) : '';
      const limitValue = Number(req.query.limit ?? 20);
      const limit = Number.isInteger(limitValue) ? Math.min(100, Math.max(1, limitValue)) : 20;
      const includeArchived = req.query.archived === 'true';
      try {
        const rows = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          if (!q) return [];
          const result = await client.query(
            `SELECT n.id, n.title, n.content, n.priority, n.status, n.updated_at,
                    ts_rank(n.search_vector, websearch_to_tsquery('english', $2)) AS rank,
                    COALESCE(
                      json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color))
                        FILTER (WHERE t.id IS NOT NULL),
                      '[]'::json
                    ) AS tags
             FROM app.notes n
             LEFT JOIN app.note_tags nt ON nt.user_id = n.user_id AND nt.note_id = n.id
             LEFT JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
             WHERE n.user_id = $1
               AND n.search_vector @@ websearch_to_tsquery('english', $2)
               AND ($3::boolean = true OR n.status <> 'archived')
             GROUP BY n.id
             ORDER BY rank DESC, n.updated_at DESC
             LIMIT $4`,
            [userId, q, includeArchived, limit]
          );
          return result.rows;
        });
        res.json(rows);
      } catch (error) {
        console.error('[knowledge-base] GET /api/search failed:', error);
        res.status(500).json({ error: 'Failed to search notes' });
      }
    });
  });
}
