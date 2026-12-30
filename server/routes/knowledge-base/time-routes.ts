import type { Application, Request, Response } from 'express';
import { withUserTransaction, type KnowledgeBaseDatabase } from './database';

interface TimeAppKit {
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

function parseId(value: string): string | null {
  return /^[1-9]\d{0,18}$/.test(value) ? value : null;
}

export function setupTimeRoutes(appkit: TimeAppKit): void {
  appkit.server.extend((app) => {
    app.get('/api/notes/:id/time', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      try {
        const result = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const entries = await client.query(
            `SELECT id, note_id, started_at, ended_at, duration_seconds, description, created_at
             FROM app.time_entries
             WHERE user_id = $1 AND note_id = $2
             ORDER BY started_at DESC`,
            [userId, noteId]
          );
          const total = await client.query(
            `SELECT COALESCE(SUM(CASE
                      WHEN ended_at IS NULL THEN GREATEST(0, floor(extract(epoch FROM (NOW() - started_at)))::bigint)
                      ELSE duration_seconds
                    END), 0)::bigint AS total_seconds,
                    COUNT(*) FILTER (WHERE ended_at IS NULL)::integer AS active_count
             FROM app.time_entries WHERE user_id = $1 AND note_id = $2`,
            [userId, noteId]
          );
          return { entries: entries.rows, total: total.rows[0] };
        });
        res.json(result);
      } catch (error) {
        console.error('[knowledge-base] GET /api/notes/:id/time failed:', error);
        res.status(500).json({ error: 'Failed to list note time entries' });
      }
    });

    app.post('/api/notes/:id/time/start', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      const description = typeof req.body?.description === 'string' ? req.body.description.slice(0, 500) : null;
      try {
        const entry = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(
            `INSERT INTO app.time_entries (user_id, note_id, started_at, description)
             SELECT $1, $2, NOW(), $3
             WHERE EXISTS (SELECT 1 FROM app.notes WHERE user_id = $1 AND id = $2)
             RETURNING id, note_id, started_at, ended_at, duration_seconds, description, created_at`,
            [userId, noteId, description]
          );
          return result.rows[0];
        });
        if (!entry) return res.status(404).json({ error: 'Note not found' });
        res.status(201).json(entry);
      } catch (error) {
        console.error('[knowledge-base] POST /api/notes/:id/time/start failed:', error);
        res.status(409).json({ error: 'A timer is already running' });
      }
    });

    app.patch('/api/notes/:id/time/stop', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      try {
        const entry = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(
            `UPDATE app.time_entries
             SET ended_at = NOW(),
                 duration_seconds = GREATEST(1, floor(extract(epoch FROM (NOW() - started_at)))::bigint)
             WHERE user_id = $1 AND note_id = $2 AND ended_at IS NULL
             RETURNING id, note_id, started_at, ended_at, duration_seconds, description, created_at`,
            [userId, noteId]
          );
          return result.rows[0];
        });
        if (!entry) return res.status(404).json({ error: 'Active timer not found' });
        res.json(entry);
      } catch (error) {
        console.error('[knowledge-base] PATCH /api/notes/:id/time/stop failed:', error);
        res.status(500).json({ error: 'Failed to stop timer' });
      }
    });

    app.get('/api/time/summary', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      try {
        const summary = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const byNote = await client.query(
            `SELECT n.id, n.title,
                    COALESCE(SUM(CASE
                      WHEN te.ended_at IS NULL THEN GREATEST(0, floor(extract(epoch FROM (NOW() - te.started_at)))::bigint)
                      ELSE te.duration_seconds
                    END), 0)::bigint AS total_seconds
             FROM app.notes n
             LEFT JOIN app.time_entries te ON te.user_id = n.user_id AND te.note_id = n.id
             WHERE n.user_id = $1
             GROUP BY n.id, n.title
             HAVING COUNT(te.id) > 0
             ORDER BY total_seconds DESC`,
            [userId]
          );
          const total = await client.query(
            `SELECT COALESCE(SUM(CASE
                      WHEN ended_at IS NULL THEN GREATEST(0, floor(extract(epoch FROM (NOW() - started_at)))::bigint)
                      ELSE duration_seconds
                    END), 0)::bigint AS total_seconds,
                    COUNT(*) FILTER (WHERE ended_at IS NULL)::integer AS active_count
             FROM app.time_entries WHERE user_id = $1`,
            [userId]
          );
          return { total: total.rows[0], byNote: byNote.rows };
        });
        res.json(summary);
      } catch (error) {
        console.error('[knowledge-base] GET /api/time/summary failed:', error);
        res.status(500).json({ error: 'Failed to retrieve time summary' });
      }
    });
  });
}
