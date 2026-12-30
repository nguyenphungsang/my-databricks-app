import type { Application, Request, Response } from 'express';
import { z } from 'zod';
import { withUserTransaction, type KnowledgeBaseDatabase } from './database';

interface TagAppKit {
  lakebase: KnowledgeBaseDatabase;
  server: { extend(register: (app: Application) => void): void };
}

const TagSchema = z.object({
  name: z.string().trim().min(1).max(100),
  color: z.string().trim().max(32).nullable().optional(),
}).strict();

function requireUser(req: Request, res: Response): string | null {
  const userId = req.get('x-forwarded-user')?.trim();
  if (userId) return userId;
  if (process.env.NODE_ENV === 'development') return process.env.LOCAL_DEV_USER_ID?.trim() || 'local-dev';
  res.status(401).json({ error: 'Authenticated user identity is required' });
  return null;
}

function parseId(value: string): string | null {
  return /^[1-9]\d{0,18}$/.test(value) ? value : null;
}

export function setupTagRoutes(appkit: TagAppKit): void {
  appkit.server.extend((app) => {
    app.get('/api/tags', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      try {
        const rows = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(
            `SELECT t.id, t.name, t.normalized_name, t.color, t.created_at,
                    COUNT(nt.note_id)::integer AS note_count
             FROM app.tags t
             LEFT JOIN app.note_tags nt ON nt.user_id = t.user_id AND nt.tag_id = t.id
             WHERE t.user_id = $1
             GROUP BY t.id
             ORDER BY t.normalized_name`,
            [userId]
          );
          return result.rows;
        });
        res.json(rows);
      } catch (error) {
        console.error('[knowledge-base] GET /api/tags failed:', error);
        res.status(500).json({ error: 'Failed to list tags' });
      }
    });

    app.post('/api/tags', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const parsed = TagSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
      const normalized = parsed.data.name.toLowerCase();
      try {
        const tag = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(
            `INSERT INTO app.tags (user_id, name, normalized_name, color)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (user_id, normalized_name) DO NOTHING
             RETURNING id, name, normalized_name, color, created_at`,
            [userId, parsed.data.name, normalized, parsed.data.color ?? null]
          );
          return result.rows[0];
        });
        if (!tag) return res.status(409).json({ error: 'A tag with that name already exists' });
        res.status(201).json(tag);
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code === '23505') return res.status(409).json({ error: 'A tag with that name already exists' });
        console.error('[knowledge-base] POST /api/tags failed:', error);
        res.status(500).json({ error: 'Failed to create tag' });
      }
    });

    app.patch('/api/tags/:id', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const id = parseId(req.params.id);
      if (!id) return res.status(400).json({ error: 'Invalid tag id' });
      const parsed = TagSchema.partial().safeParse(req.body);
      if (!parsed.success || Object.keys(parsed.data).length === 0) {
        return res.status(400).json({ error: 'Invalid request', details: parsed.success ? undefined : parsed.error.flatten() });
      }
      try {
        const tag = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const values: unknown[] = [userId, id];
          const assignments: string[] = [];
          if (parsed.data.name !== undefined) {
            assignments.push(`name = $${values.push(parsed.data.name)}`);
            assignments.push(`normalized_name = $${values.push(parsed.data.name.toLowerCase())}`);
          }
          if (parsed.data.color !== undefined) assignments.push(`color = $${values.push(parsed.data.color)}`);
          const result = await client.query(
            `UPDATE app.tags SET ${assignments.join(', ')} WHERE user_id = $1 AND id = $2
             RETURNING id, name, normalized_name, color, created_at`,
            values
          );
          return result.rows[0];
        });
        if (!tag) return res.status(404).json({ error: 'Tag not found' });
        res.json(tag);
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? (error as { code?: unknown }).code
            : undefined;
        if (code === '23505') return res.status(409).json({ error: 'A tag with that name already exists' });
        console.error('[knowledge-base] PATCH /api/tags/:id failed:', error);
        res.status(500).json({ error: 'Failed to update tag' });
      }
    });

    app.delete('/api/tags/:id', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const id = parseId(req.params.id);
      if (!id) return res.status(400).json({ error: 'Invalid tag id' });
      try {
        const deleted = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(
            `DELETE FROM app.tags WHERE user_id = $1 AND id = $2 RETURNING id`,
            [userId, id]
          );
          return result.rows.length > 0;
        });
        if (!deleted) return res.status(404).json({ error: 'Tag not found' });
        res.status(204).send();
      } catch (error) {
        console.error('[knowledge-base] DELETE /api/tags/:id failed:', error);
        res.status(500).json({ error: 'Failed to delete tag' });
      }
    });
  });
}
