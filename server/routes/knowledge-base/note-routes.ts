import type { Application, Request, Response } from 'express';
import { z } from 'zod';
import { withUserTransaction, type KnowledgeBaseDatabase, type UserScopedClient } from './database';

const priorities = ['low', 'medium', 'high', 'urgent'] as const;
const statuses = ['draft', 'published', 'archived'] as const;

const tagsSchema = z
  .array(z.string().trim().min(1).max(100))
  .max(50)
  .superRefine((tags, context) => {
    const normalized = tags.map((tag) => tag.toLowerCase());
    if (new Set(normalized).size !== normalized.length) {
      context.addIssue({ code: 'custom', message: 'Tags must be unique.' });
    }
  });

const NoteFieldsSchema = z
  .object({
    title: z.string().trim().min(1).max(500).optional(),
    content: z.string().max(1_000_000).optional(),
    priority: z.enum(priorities).optional(),
    status: z.enum(statuses).optional(),
    tags: tagsSchema.optional(),
  })
  .strict();

const CreateNoteSchema = NoteFieldsSchema.extend({
  title: z.string().trim().min(1).max(500),
});

const ListNotesQuerySchema = z
  .object({
    q: z.string().trim().max(500).optional(),
    priority: z.enum(priorities).optional(),
    status: z.enum(statuses).optional(),
    tags: z.union([z.string(), z.array(z.string())]).optional(),
    tagIds: z.union([z.string(), z.array(z.string())]).optional(),
    sort: z.enum(['updatedAt', 'createdAt', 'title', 'priority']).default('updatedAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

type NoteInput = z.infer<typeof NoteFieldsSchema>;
type NoteRow = Record<string, unknown> & { id: string };
type NoteState = {
  title: string;
  content: string;
  priority: (typeof priorities)[number];
  status: (typeof statuses)[number];
};
type VersionRow = {
  id: string;
  version_number: string | number;
  title: string;
  content: string;
  priority: NoteState['priority'];
  status: NoteState['status'];
};

interface KnowledgeBaseAppKit {
  lakebase: KnowledgeBaseDatabase;
  server: {
    extend(register: (app: Application) => void): void;
  };
  onNoteChanged?: (req: Request, userId: string, noteId: string) => Promise<void>;
}

function requestUserId(req: Request): string | null {
  const forwardedUser = req.get('x-forwarded-user')?.trim();
  if (forwardedUser) {
    return forwardedUser;
  }
  if (process.env.NODE_ENV === 'development') {
    return process.env.LOCAL_DEV_USER_ID?.trim() || 'local-dev';
  }
  return null;
}

function parseNoteId(value: string): string | null {
  if (!/^[1-9]\d{0,18}$/.test(value)) {
    return null;
  }
  try {
    const id = BigInt(value);
    return id <= 9_223_372_036_854_775_807n ? id.toString() : null;
  } catch {
    return null;
  }
}

function parseList(value: string | string[] | undefined): string[] {
  if (value === undefined) {
    return [];
  }
  const items = Array.isArray(value) ? value : [value];
  return items
    .flatMap((item) => item.split(','))
    .map((item) => item.trim())
    .filter(Boolean);
}

function logRouteFailure(route: string, error: unknown): void {
  console.error(`[knowledge-base] ${route} failed:`, error);
}

function requireUser(req: Request, res: Response): string | null {
  const userId = requestUserId(req);
  if (!userId) {
    res.status(401).json({ error: 'Authenticated user identity is required' });
    return null;
  }
  if (userId.length > 512) {
    res.status(401).json({ error: 'Invalid authenticated user identity' });
    return null;
  }
  return userId;
}

function addParam(values: unknown[], value: unknown): string {
  values.push(value);
  return `$${values.length}`;
}

async function readNote(client: UserScopedClient, userId: string, noteId: string): Promise<NoteRow | undefined> {
  const result = await client.query<NoteRow>(
    `
      SELECT
        n.id, n.title, n.content, n.priority, n.status, n.created_at, n.updated_at,
        COALESCE((
          SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)
            ORDER BY t.normalized_name)
          FROM app.note_tags nt
          JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
          WHERE nt.user_id = n.user_id AND nt.note_id = n.id
        ), '[]'::json) AS tags,
        COALESCE((
          SELECT json_agg(json_build_object('id', linked.id, 'title', linked.title, 'status', linked.status)
            ORDER BY linked.title)
          FROM app.note_links nl
          JOIN app.notes linked ON linked.user_id = nl.user_id AND linked.id = nl.target_note_id
          WHERE nl.user_id = n.user_id AND nl.source_note_id = n.id
        ), '[]'::json) AS outgoing_links,
        COALESCE((
          SELECT json_agg(json_build_object('id', source.id, 'title', source.title, 'status', source.status)
            ORDER BY source.title)
          FROM app.note_links nl
          JOIN app.notes source ON source.user_id = nl.user_id AND source.id = nl.source_note_id
          WHERE nl.user_id = n.user_id AND nl.target_note_id = n.id
        ), '[]'::json) AS backlinks,
        COALESCE((
          SELECT SUM(
            CASE
              WHEN te.ended_at IS NULL
                THEN GREATEST(0, floor(extract(epoch FROM (NOW() - te.started_at)))::bigint)
              ELSE te.duration_seconds
            END
          )
          FROM app.time_entries te
          WHERE te.user_id = n.user_id AND te.note_id = n.id
        ), 0)::bigint AS total_time_seconds
      FROM app.notes n
      WHERE n.user_id = $1 AND n.id = $2
    `,
    [userId, noteId]
  );
  return result.rows[0];
}

async function createTagsAndAssociate(
  client: UserScopedClient,
  userId: string,
  noteId: string,
  tags: string[]
): Promise<void> {
  for (const name of tags) {
    const normalizedName = name.toLowerCase();
    const tag = await client.query<{ id: string }>(
      `
        INSERT INTO app.tags (user_id, name, normalized_name)
        VALUES ($1, $2, $3)
        ON CONFLICT (user_id, normalized_name)
        DO UPDATE SET normalized_name = EXCLUDED.normalized_name
        RETURNING id
      `,
      [userId, name, normalizedName]
    );
    await client.query(`INSERT INTO app.note_tags (user_id, note_id, tag_id) VALUES ($1, $2, $3)`, [
      userId,
      noteId,
      tag.rows[0].id,
    ]);
  }
}

async function replaceNoteTags(
  client: UserScopedClient,
  userId: string,
  noteId: string,
  tags: string[]
): Promise<void> {
  await client.query(`DELETE FROM app.note_tags WHERE user_id = $1 AND note_id = $2`, [userId, noteId]);
  await createTagsAndAssociate(client, userId, noteId, tags);
}

async function saveNoteVersion(
  client: UserScopedClient,
  userId: string,
  noteId: string,
  state: NoteState,
  changeSummary: string
): Promise<void> {
  const next = await client.query<{ next_version: string | number }>(
    `SELECT COALESCE(MAX(version_number), 0) + 1 AS next_version
     FROM app.note_versions WHERE user_id = $1 AND note_id = $2`,
    [userId, noteId]
  );
  await client.query(
    `INSERT INTO app.note_versions
      (user_id, note_id, version_number, title, content, priority, status, change_summary, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      userId,
      noteId,
      next.rows[0].next_version,
      state.title,
      state.content,
      state.priority,
      state.status,
      changeSummary,
      userId,
    ]
  );
}

function validationError(res: Response, error: z.ZodError): void {
  res.status(400).json({ error: 'Invalid request', details: error.flatten() });
}

export function setupKnowledgeBaseRoutes(appkit: KnowledgeBaseAppKit): void {
  appkit.server.extend((app) => {
    app.get('/api/notes', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;

      const parsed = ListNotesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        validationError(res, parsed.error);
        return;
      }

      const tagNames = parseList(parsed.data.tags).map((tag) => tag.toLowerCase());
      const tagIds = parseList(parsed.data.tagIds);
      if (tagIds.some((id) => parseNoteId(id) === null)) {
        res.status(400).json({ error: 'Invalid tagIds filter' });
        return;
      }

      try {
        const notes = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const values: unknown[] = [userId];
          const filters = ['n.user_id = $1'];
          if (parsed.data.q) {
            const searchParam = addParam(values, parsed.data.q);
            filters.push(`n.search_vector @@ websearch_to_tsquery('english', ${searchParam})`);
          }
          if (parsed.data.priority) {
            filters.push(`n.priority = ${addParam(values, parsed.data.priority)}`);
          }
          if (parsed.data.status) {
            filters.push(`n.status = ${addParam(values, parsed.data.status)}`);
          }
          if (tagNames.length > 0) {
            filters.push(`
              EXISTS (
                SELECT 1 FROM app.note_tags nt
                JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
                WHERE nt.user_id = n.user_id AND nt.note_id = n.id
                  AND t.normalized_name = ANY(${addParam(values, tagNames)}::text[])
              )
            `);
          }
          if (tagIds.length > 0) {
            filters.push(`
              EXISTS (
                SELECT 1 FROM app.note_tags nt
                WHERE nt.user_id = n.user_id AND nt.note_id = n.id
                  AND nt.tag_id = ANY(${addParam(values, tagIds)}::bigint[])
              )
            `);
          }

          const sortColumns = {
            updatedAt: 'n.updated_at',
            createdAt: 'n.created_at',
            title: 'n.title',
            priority: `CASE n.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END`,
          } as const;
          const order = parsed.data.order === 'asc' ? 'ASC' : 'DESC';
          const limit = addParam(values, parsed.data.limit);
          const offset = addParam(values, parsed.data.offset);
          const result = await client.query<Record<string, unknown>>(
            `
              SELECT
                n.id, n.title, n.content, n.priority, n.status, n.created_at, n.updated_at,
                COALESCE((
                  SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)
                    ORDER BY t.normalized_name)
                  FROM app.note_tags nt
                  JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
                  WHERE nt.user_id = n.user_id AND nt.note_id = n.id
                ), '[]'::json) AS tags,
                (SELECT count(*)::integer FROM app.note_links nl
                  WHERE nl.user_id = n.user_id AND nl.target_note_id = n.id) AS backlink_count
              FROM app.notes n
              WHERE ${filters.join(' AND ')}
              ORDER BY ${sortColumns[parsed.data.sort]} ${order}, n.id ${order}
              LIMIT ${limit} OFFSET ${offset}
            `,
            values
          );
          return result.rows;
        });
        res.json(notes);
      } catch (error) {
        logRouteFailure('GET /api/notes', error);
        res.status(500).json({ error: 'Failed to list notes' });
      }
    });

    app.get('/api/notes/:id', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) {
        res.status(400).json({ error: 'Invalid note id' });
        return;
      }

      try {
        const note = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          return readNote(client, userId, noteId);
        });
        if (!note) {
          res.status(404).json({ error: 'Note not found' });
          return;
        }
        res.json(note);
      } catch (error) {
        logRouteFailure('GET /api/notes/:id', error);
        res.status(500).json({ error: 'Failed to retrieve note' });
      }
    });

    app.post('/api/notes', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const parsed = CreateNoteSchema.safeParse(req.body);
      if (!parsed.success) {
        validationError(res, parsed.error);
        return;
      }

      try {
        const note = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const created = await client.query<{ id: string }>(
            `
              INSERT INTO app.notes (user_id, title, content, priority, status)
              VALUES ($1, $2, $3, $4, $5)
              RETURNING id
            `,
            [
              userId,
              parsed.data.title,
              parsed.data.content ?? '',
              parsed.data.priority ?? 'medium',
              parsed.data.status ?? 'draft',
            ]
          );
          const id = created.rows[0].id;
          await createTagsAndAssociate(client, userId, id, parsed.data.tags ?? []);
          await saveNoteVersion(
            client,
            userId,
            id,
            {
              title: parsed.data.title,
              content: parsed.data.content ?? '',
              priority: parsed.data.priority ?? 'medium',
              status: parsed.data.status ?? 'draft',
            },
            'Initial version'
          );
          return readNote(client, userId, id);
        });
        if (note) await appkit.onNoteChanged?.(req, userId, String(note.id));
        res.status(201).json(note);
      } catch (error) {
        logRouteFailure('POST /api/notes', error);
        res.status(500).json({ error: 'Failed to create note' });
      }
    });

    app.patch('/api/notes/:id', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) {
        res.status(400).json({ error: 'Invalid note id' });
        return;
      }
      const parsed = NoteFieldsSchema.safeParse(req.body);
      if (!parsed.success) {
        validationError(res, parsed.error);
        return;
      }
      if (Object.keys(parsed.data).length === 0) {
        res.status(400).json({ error: 'At least one field is required' });
        return;
      }

      try {
        const note = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const current = await client.query<NoteState>(
            `SELECT title, content, priority, status
             FROM app.notes WHERE user_id = $1 AND id = $2 FOR UPDATE`,
            [userId, noteId]
          );
          if (current.rows.length === 0) return undefined;
          const currentState = current.rows[0];
          const changedFields: string[] = [];
          const fields: Array<keyof Omit<NoteInput, 'tags'>> = ['title', 'content', 'priority', 'status'];
          for (const field of fields) {
            const value = parsed.data[field];
            if (value !== undefined && value !== currentState[field]) {
              changedFields.push(field);
            }
          }
          const nextState: NoteState = {
            title: parsed.data.title ?? currentState.title,
            content: parsed.data.content ?? currentState.content,
            priority: parsed.data.priority ?? currentState.priority,
            status: parsed.data.status ?? currentState.status,
          };
          const values: unknown[] = [userId, noteId];
          const assignments: string[] = [];
          for (const field of fields) {
            const value = parsed.data[field];
            if (value !== undefined) {
              assignments.push(`${field} = ${addParam(values, value)}`);
            }
          }
          assignments.push('updated_at = NOW()');
          const updated = await client.query(
            `UPDATE app.notes SET ${assignments.join(', ')} WHERE user_id = $1 AND id = $2 RETURNING id`,
            values
          );
          if (updated.rows.length === 0) {
            return undefined;
          }
          if (parsed.data.tags !== undefined) {
            await replaceNoteTags(client, userId, noteId, parsed.data.tags);
          }
          if (changedFields.length > 0) {
            await saveNoteVersion(client, userId, noteId, nextState, `Updated ${changedFields.join(', ')}`);
          }
          return readNote(client, userId, noteId);
        });
        if (!note) {
          res.status(404).json({ error: 'Note not found' });
          return;
        }
        await appkit.onNoteChanged?.(req, userId, String(noteId));
        res.json(note);
      } catch (error) {
        logRouteFailure('PATCH /api/notes/:id', error);
        res.status(500).json({ error: 'Failed to update note' });
      }
    });

    app.delete('/api/notes/:id', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) {
        res.status(400).json({ error: 'Invalid note id' });
        return;
      }

      try {
        const deleted = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(`DELETE FROM app.notes WHERE user_id = $1 AND id = $2 RETURNING id`, [
            userId,
            noteId,
          ]);
          return result.rows.length > 0;
        });
        if (!deleted) {
          res.status(404).json({ error: 'Note not found' });
          return;
        }
        await appkit.onNoteChanged?.(req, userId, String(noteId));
        res.status(204).send();
      } catch (error) {
        logRouteFailure('DELETE /api/notes/:id', error);
        res.status(500).json({ error: 'Failed to delete note' });
      }
    });

    app.post('/api/notes/:id/archive', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      try {
        const note = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          await client.query(`UPDATE app.notes SET status = 'archived', updated_at = NOW() WHERE user_id = $1 AND id = $2`, [userId, noteId]);
          return readNote(client, userId, noteId);
        });
        if (!note) return res.status(404).json({ error: 'Note not found' });
        await appkit.onNoteChanged?.(req, userId, String(noteId));
        res.json(note);
      } catch (error) {
        logRouteFailure('POST /api/notes/:id/archive', error);
        res.status(500).json({ error: 'Failed to archive note' });
      }
    });

    app.post('/api/notes/:id/unarchive', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      try {
        const note = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          await client.query(`UPDATE app.notes SET status = 'draft', updated_at = NOW() WHERE user_id = $1 AND id = $2`, [userId, noteId]);
          return readNote(client, userId, noteId);
        });
        if (!note) return res.status(404).json({ error: 'Note not found' });
        await appkit.onNoteChanged?.(req, userId, String(noteId));
        res.json(note);
      } catch (error) {
        logRouteFailure('POST /api/notes/:id/unarchive', error);
        res.status(500).json({ error: 'Failed to unarchive note' });
      }
    });

    app.get('/api/notes/:id/links', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      try {
        const rows = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query<Record<string, unknown>>(
            `SELECT nl.source_note_id, nl.target_note_id, nl.relationship_type,
                    s.title AS source_title, t.title AS target_title
             FROM app.note_links nl
             JOIN app.notes s ON s.user_id = nl.user_id AND s.id = nl.source_note_id
             JOIN app.notes t ON t.user_id = nl.user_id AND t.id = nl.target_note_id
             WHERE nl.user_id = $1 AND (nl.source_note_id = $2 OR nl.target_note_id = $2)
             ORDER BY nl.created_at DESC`,
            [userId, noteId]
          );
          return result.rows;
        });
        res.json(rows);
      } catch (error) {
        logRouteFailure('GET /api/notes/:id/links', error);
        res.status(500).json({ error: 'Failed to list note links' });
      }
    });

    app.post('/api/notes/:id/links', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const sourceId = parseNoteId(req.params.id);
      const targetId = parseNoteId(String(req.body?.targetNoteId ?? req.body?.targetId ?? ''));
      if (!sourceId || !targetId) return res.status(400).json({ error: 'Invalid note id' });
      if (sourceId === targetId) return res.status(400).json({ error: 'A note cannot link to itself' });
      try {
        const link = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query<Record<string, unknown>>(
            `INSERT INTO app.note_links (user_id, source_note_id, target_note_id, relationship_type)
             SELECT $1, $2, $3, 'link'
             WHERE EXISTS (SELECT 1 FROM app.notes WHERE user_id = $1 AND id = $2)
               AND EXISTS (SELECT 1 FROM app.notes WHERE user_id = $1 AND id = $3)
             ON CONFLICT (user_id, source_note_id, target_note_id) DO NOTHING
             RETURNING source_note_id, target_note_id, relationship_type, created_at`,
            [userId, sourceId, targetId]
          );
          return result.rows[0];
        });
        if (!link) return res.status(404).json({ error: 'Source or target note not found' });
        res.status(201).json(link);
      } catch (error) {
        logRouteFailure('POST /api/notes/:id/links', error);
        res.status(500).json({ error: 'Failed to create note link' });
      }
    });

    app.delete('/api/notes/:id/links/:linkId', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const sourceId = parseNoteId(req.params.id);
      const targetId = parseNoteId(req.params.linkId);
      if (!sourceId || !targetId) return res.status(400).json({ error: 'Invalid note or link id' });
      try {
        const deleted = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(
            `DELETE FROM app.note_links WHERE user_id = $1 AND source_note_id = $2 AND target_note_id = $3 RETURNING target_note_id`,
            [userId, sourceId, targetId]
          );
          return result.rows.length > 0;
        });
        if (!deleted) return res.status(404).json({ error: 'Note link not found' });
        res.status(204).send();
      } catch (error) {
        logRouteFailure('DELETE /api/notes/:id/links/:linkId', error);
        res.status(500).json({ error: 'Failed to delete note link' });
      }
    });

    app.get('/api/notes/:id/tags', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      try {
        const tags = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query<Record<string, unknown>>(
            `SELECT t.id, t.name, t.normalized_name, t.color
             FROM app.note_tags nt JOIN app.tags t
               ON t.user_id = nt.user_id AND t.id = nt.tag_id
             WHERE nt.user_id = $1 AND nt.note_id = $2
             ORDER BY t.normalized_name`,
            [userId, noteId]
          );
          return result.rows;
        });
        res.json(tags);
      } catch (error) {
        logRouteFailure('GET /api/notes/:id/tags', error);
        res.status(500).json({ error: 'Failed to list note tags' });
      }
    });

    app.post('/api/notes/:id/tags', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      const tagId = parseNoteId(String(req.body?.tagId ?? ''));
      if (!noteId || !tagId) return res.status(400).json({ error: 'Invalid note or tag id' });
      try {
        await withUserTransaction(appkit.lakebase, userId, async (client) => {
          await client.query(
            `INSERT INTO app.note_tags (user_id, note_id, tag_id)
             SELECT $1, $2, $3
             WHERE EXISTS (SELECT 1 FROM app.notes WHERE user_id = $1 AND id = $2)
               AND EXISTS (SELECT 1 FROM app.tags WHERE user_id = $1 AND id = $3)
             ON CONFLICT (user_id, note_id, tag_id) DO NOTHING`,
            [userId, noteId, tagId]
          );
        });
        res.status(201).json({ noteId, tagId });
      } catch (error) {
        logRouteFailure('POST /api/notes/:id/tags', error);
        res.status(500).json({ error: 'Failed to add note tag' });
      }
    });

    app.delete('/api/notes/:id/tags/:tagId', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      const tagId = parseNoteId(req.params.tagId);
      if (!noteId || !tagId) return res.status(400).json({ error: 'Invalid note or tag id' });
      try {
        const deleted = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query(
            `DELETE FROM app.note_tags WHERE user_id = $1 AND note_id = $2 AND tag_id = $3 RETURNING tag_id`,
            [userId, noteId, tagId]
          );
          return result.rows.length > 0;
        });
        if (!deleted) return res.status(404).json({ error: 'Note tag not found' });
        res.status(204).send();
      } catch (error) {
        logRouteFailure('DELETE /api/notes/:id/tags/:tagId', error);
        res.status(500).json({ error: 'Failed to remove note tag' });
      }
    });

    app.get('/api/notes/:id/versions', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      if (!noteId) return res.status(400).json({ error: 'Invalid note id' });
      try {
        const versions = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const note = await client.query(
            `SELECT id FROM app.notes WHERE user_id = $1 AND id = $2`,
            [userId, noteId]
          );
          if (note.rows.length === 0) return undefined;
          const result = await client.query<Record<string, unknown>>(
            `SELECT id, note_id, version_number, title, content, priority, status,
                    change_summary, created_by, created_at
             FROM app.note_versions WHERE user_id = $1 AND note_id = $2
             ORDER BY version_number DESC, created_at DESC LIMIT 100`,
            [userId, noteId]
          );
          return result.rows;
        });
        if (versions === undefined) {
          res.status(404).json({ error: 'Note not found' });
          return;
        }
        res.json(versions);
      } catch (error) {
        logRouteFailure('GET /api/notes/:id/versions', error);
        res.status(500).json({ error: 'Failed to list note versions' });
      }
    });

    app.post('/api/notes/:id/versions/:versionId/restore', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const noteId = parseNoteId(req.params.id);
      const versionId = parseNoteId(req.params.versionId);
      if (!noteId || !versionId) {
        res.status(400).json({ error: 'Invalid note or version id' });
        return;
      }
      try {
        const restored = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const current = await client.query<NoteState>(
            `SELECT title, content, priority, status
             FROM app.notes WHERE user_id = $1 AND id = $2 FOR UPDATE`,
            [userId, noteId]
          );
          if (current.rows.length === 0) return { status: 'note-not-found' as const };
          const selected = await client.query<VersionRow>(
            `SELECT id, version_number, title, content, priority, status
             FROM app.note_versions
             WHERE user_id = $1 AND note_id = $2 AND id = $3`,
            [userId, noteId, versionId]
          );
          if (selected.rows.length === 0) return { status: 'version-not-found' as const };
          const selectedVersion = selected.rows[0];
          await saveNoteVersion(
            client,
            userId,
            noteId,
            current.rows[0],
            `Before restore to version ${selectedVersion.version_number}`
          );
          await client.query(
            `UPDATE app.notes
             SET title = $3, content = $4, priority = $5, status = $6, updated_at = NOW()
             WHERE user_id = $1 AND id = $2`,
            [
              userId,
              noteId,
              selectedVersion.title,
              selectedVersion.content,
              selectedVersion.priority,
              selectedVersion.status,
            ]
          );
          return { status: 'restored' as const, note: await readNote(client, userId, noteId) };
        });
        if (restored.status === 'note-not-found') {
          res.status(404).json({ error: 'Note not found' });
          return;
        }
        if (restored.status === 'version-not-found') {
          res.status(404).json({ error: 'Note version not found' });
          return;
        }
        await appkit.onNoteChanged?.(req, userId, String(noteId));
        res.json(restored.note);
      } catch (error) {
        logRouteFailure('POST /api/notes/:id/versions/:versionId/restore', error);
        res.status(500).json({ error: 'Failed to restore note version' });
      }
    });
  });
}
