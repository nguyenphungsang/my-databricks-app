import type { Application, Request, Response } from 'express';
import {
  withUserTransaction,
  type KnowledgeBaseDatabase,
  type UserScopedClient,
} from './database';

export interface AssistantAppKit {
  lakebase: KnowledgeBaseDatabase;
  asUser?(req: Request): {
    serving(alias?: string): {
      invoke(body: Record<string, unknown>): Promise<unknown>;
    };
  };
  server: { extend(register: (app: Application) => void): void };
}

type AssistantSource = {
  id: string | number;
  title: string;
  priority?: string;
  status?: string;
  snippet?: string;
  tags?: Array<{ id: string | number; name: string; color?: string | null }>;
  links?: Array<{ id: string | number; title: string; relationship_type?: string }>;
  created_at?: string;
  updated_at?: string;
  content?: string;
};

type ChatHistoryRow = {
  role: 'user' | 'assistant';
  content: string;
  sources: AssistantSource[];
  created_at: string;
};

function requireUser(req: Request, res: Response): string | null {
  const userId = req.get('x-forwarded-user')?.trim();
  if (userId) return userId;
  if (process.env.NODE_ENV === 'development') return process.env.LOCAL_DEV_USER_ID?.trim() || 'local-dev';
  res.status(401).json({ error: 'Authenticated user identity is required' });
  return null;
}

function fallbackAnswer(sources: AssistantSource[]): string {
  if (sources.length === 0) {
    return 'No matching notes were found in your knowledge base.';
  }
  const noun = sources.length === 1 ? 'note' : 'notes';
  return `Based on ${sources.length} relevant ${noun}:`;
}

function isNoteCountRequest(message: string): boolean {
  return /how many|count|total|number of/i.test(message) && /note/i.test(message);
}

function isListAllNotesRequest(message: string): boolean {
  return /list all|list all of them|list all them|show all notes|what notes do i have|all of them|all them/i.test(message);
}

function archivedListMode(message: string): 'active' | 'archived' | 'include' {
  if (/list all|show all|all of them|all them|what notes do i have/i.test(message)) return 'include';
  if (!/archived/i.test(message)) return 'active';
  if (/show all archived|list all archived|all archived/i.test(message)) return 'archived';
  return 'include';
}

function countAnswer(activeCount: number, archivedCount: number): string {
  const totalCount = activeCount + archivedCount;
  const activeNoun = activeCount === 1 ? 'note' : 'notes';
  const archivedNoun = archivedCount === 1 ? 'note' : 'notes';
  const totalNoun = totalCount === 1 ? 'note' : 'notes';
  return `You have ${activeCount} active ${activeNoun} and ${archivedCount} archived ${archivedNoun} (${totalCount} total ${totalNoun}).`;
}

function groundedFallbackAnswer(sources: AssistantSource[]): string {
  if (sources.length === 0) {
    return 'No matching notes were found in your knowledge base.';
  }
  return sources.map((source) => (
    `${source.title} (Note ${source.id})\n` +
    `Status: ${source.status === 'archived' ? 'archived' : 'active'}\n` +
    `Tags: ${(source.tags ?? []).map((tag) => tag.name).join(', ') || 'none'}\n` +
    `Created timestamp: ${source.created_at ?? 'unavailable'}\n` +
    `Updated timestamp: ${source.updated_at ?? 'unavailable'}\n` +
    `Full note content:\n${source.content ?? source.snippet ?? ''}`
  )).join('\n\n');
}

function smartIntent(message: string): 'latest' | 'updated' | 'content' | null {
  if (/most recently updated|latest update|last updated|recently updated/i.test(message)) return 'updated';
  if (/latest|newest|most recent|last created|recently created/i.test(message)) return 'latest';
  if (/content of|what is in|what's in|what is the content|what(?:'s| is) the content now|content now|show (?:me )?(?:the )?(?:content|details)|tell me about|are you sure|show it again|what about its tags/i.test(message)) return 'content';
  return null;
}

function contentTarget(message: string): string {
  const id = message.match(/\b(?:note\s*)?#?(\d{1,19})\b/i)?.[1];
  if (id) return id;
  return message
    .replace(/^(?:what(?:'s| is)\s+)?(?:the\s+)?(?:content(?:\s+of)?|what is in|what's in|in|show me|tell me|give me|show it again|what about its tags)\s*/i, '')
    .replace(/^(?:of\s+)/i, '')
    .replace(/^(?:the\s+)?(?:note\s+)?/i, '')
    .replace(/\s+(?:note|content|details?)$/i, '')
    .replace(/[?"'.]+$/g, '')
    .trim();
}

type HistoryReferenceRow = {
  role?: string;
  content?: string;
  sources?: unknown;
};

export function resolveReferenceFromHistory(history: HistoryReferenceRow[]): string | undefined {
  for (const row of [...history].reverse()) {
    const sources = Array.isArray(row.sources) ? row.sources : [];
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      const record = source as Record<string, unknown>;
      const noteId = record.noteId ?? record.note_id ?? record.id;
      if (typeof noteId === 'string' || typeof noteId === 'number') return String(noteId);
      const title = record.title;
      if (typeof title === 'string' && title.trim()) return title.trim();
    }
    const text = typeof row.content === 'string' ? row.content : '';
    const noteId = text.match(/\(Note\s+(\d{1,19})\)|\bNote\s+#?(\d{1,19})\b/i);
    if (noteId) return noteId[1] ?? noteId[2];
    const titleWithId = text.match(/(?:^|of\s+)(.+?)\s+\(Note\s+\d{1,19}\)/i);
    if (titleWithId?.[1]?.trim()) return titleWithId[1].trim().replace(/^["']|["']$/g, '');
  }
  return undefined;
}

export async function runKeywordFallback(
  appkit: AssistantAppKit,
  userId: string,
  message: string,
  resolvedTarget?: string
): Promise<{ answer: string; sources: AssistantSource[]; mode: 'retrieval' }> {
  const intent = smartIntent(message);
  if (intent) {
    const includeArchived = /archived/i.test(message);
    const target = intent === 'content'
      ? (resolvedTarget ?? contentTarget(message))
      : '';
    const row = await withUserTransaction(appkit.lakebase, userId, async (client) => {
      const result = await client.query<AssistantSource & Record<string, unknown>>(
        intent === 'content'
          ? `SELECT n.id,n.title,n.priority,n.status,n.created_at::text,n.updated_at::text,
                    n.content,substr(n.content,1,1500) AS snippet,
                    COALESCE((SELECT json_agg(json_build_object('id',t.id,'name',t.name,'color',t.color)
                      ORDER BY t.normalized_name)
                      FROM app.note_tags nt JOIN app.tags t
                        ON t.user_id=nt.user_id AND t.id=nt.tag_id
                      WHERE nt.user_id=n.user_id AND nt.note_id=n.id),'[]'::json) AS tags
             FROM app.notes n WHERE n.user_id=$1
               AND ($2 OR n.status <> 'archived')
               AND (n.id::text=$3 OR lower(n.title) LIKE '%' || lower($3) || '%')
             ORDER BY CASE WHEN n.id::text=$3 THEN 0 ELSE 1 END,
                      CASE WHEN lower(n.title)=lower($3) THEN 0 ELSE 1 END,
                      n.updated_at DESC LIMIT 1`
          : `SELECT n.id,n.title,n.priority,n.status,n.created_at::text,n.updated_at::text,
                    n.content,substr(n.content,1,1500) AS snippet,
                    COALESCE((SELECT json_agg(json_build_object('id',t.id,'name',t.name,'color',t.color)
                      ORDER BY t.normalized_name)
                      FROM app.note_tags nt JOIN app.tags t
                        ON t.user_id=nt.user_id AND t.id=nt.tag_id
                      WHERE nt.user_id=n.user_id AND nt.note_id=n.id),'[]'::json) AS tags
             FROM app.notes n WHERE n.user_id=$1
               AND ($2 OR n.status <> 'archived')
             ORDER BY ${intent === 'updated' ? 'n.updated_at' : 'n.created_at'} DESC,n.id DESC LIMIT 1`,
        intent === 'content' ? [userId, includeArchived, target] : [userId, includeArchived]
      );
      return result.rows[0];
    });
    if (!row) {
      const answer = intent === 'content'
        ? (resolvedTarget
            ? `No note matched "${resolvedTarget}" in your Lakebase notes.`
            : 'I could not determine which note you meant from the recent conversation.')
        : 'You have no notes, so there is no latest or most recently updated note.';
      return { answer, sources: [], mode: 'retrieval' };
    }
    const tags = row.tags?.map((tag) => tag.name).join(', ') || 'none';
    const answer = intent === 'content'
      ? (row.content?.trim()
          ? `The content of "${row.title}" (Note ${row.id}) is:\n${row.content}`
          : `The note "${row.title}" (Note ${row.id}) currently has no content (it is empty).`)
      : `${row.title} (Note ${row.id})\nStatus: ${row.status === 'archived' ? 'archived' : 'active'}\nTags: ${tags}\nCreated: ${row.created_at}\nUpdated: ${row.updated_at}\n\nFull content:\n${row.content ?? ''}`;
    return { answer, sources: [row], mode: 'retrieval' };
  }

  if (isNoteCountRequest(message)) {
    const count = await withUserTransaction(appkit.lakebase, userId, async (client) => {
      const result = await client.query<{ active_count: string | number; archived_count: string | number }>(
        `SELECT
           COUNT(*) FILTER (WHERE status <> 'archived')::integer AS active_count,
           COUNT(*) FILTER (WHERE status = 'archived')::integer AS archived_count
         FROM app.notes n WHERE n.user_id = $1`,
        [userId]
      );
      return result.rows[0];
    });
    if (!count) throw new Error('Note count query returned no row');
    return {
      answer: countAnswer(Number(count.active_count), Number(count.archived_count)),
      sources: [],
      mode: 'retrieval',
    };
  }

  if (isListAllNotesRequest(message)) {
    const sources = await withUserTransaction(appkit.lakebase, userId, (client) =>
      listNoteSources(client, userId, 'include')
    );
    const answer = sources.length === 0
      ? 'You have no notes.'
      : `I found ${sources.length} notes:\n${sources.map((source, index) =>
          `${index + 1}. ${source.title} (Note ${source.id}) — ${source.status === 'archived' ? 'archived' : 'active'} — Created: ${source.created_at ?? 'unavailable'} — Updated: ${source.updated_at ?? 'unavailable'}`
        ).join('\n')}`;
    return { answer, sources, mode: 'retrieval' };
  }

  let sources = await withUserTransaction(appkit.lakebase, userId, async (client) => {
    const result = await client.query<AssistantSource & Record<string, unknown>>(
      `      SELECT n.id,n.title,n.priority,n.status,n.created_at::text,n.updated_at::text,
             n.content,substr(n.content,1,1500) AS snippet,
              COALESCE((
                SELECT json_agg(json_build_object('id',t.id,'name',t.name,'color',t.color)
                  ORDER BY t.normalized_name)
                FROM app.note_tags nt JOIN app.tags t
                  ON t.user_id=nt.user_id AND t.id=nt.tag_id
                WHERE nt.user_id=n.user_id AND nt.note_id=n.id
              ),'[]'::json) AS tags,
              COALESCE((
                SELECT json_agg(json_build_object('id',target.id,'title',target.title,
                  'relationship_type',nl.relationship_type) ORDER BY target.title)
                FROM app.note_links nl JOIN app.notes target
                  ON target.user_id=nl.user_id AND target.id=nl.target_note_id
                WHERE nl.user_id=n.user_id AND nl.source_note_id=n.id
              ),'[]'::json) AS links,
              ts_rank(n.search_vector,websearch_to_tsquery('english',$2)) AS rank
       FROM app.notes n
       WHERE n.user_id=$1 AND n.status<> 'archived'
         AND (n.search_vector @@ websearch_to_tsquery('english',$2)
           OR n.title ILIKE '%' || $2 || '%'
           OR EXISTS (
             SELECT 1 FROM app.note_tags nt JOIN app.tags t
               ON t.user_id=nt.user_id AND t.id=nt.tag_id
             WHERE nt.user_id=n.user_id AND nt.note_id=n.id
               AND t.normalized_name LIKE '%' || lower($2) || '%'
           ))
       ORDER BY rank DESC,n.updated_at DESC LIMIT 8`,
      [userId, message]
    );
    return result.rows;
  });

  if (sources.length === 0) {
    sources = await withUserTransaction(appkit.lakebase, userId, (client) =>
      archivedTitleSources(client, userId, message)
    );
    if (sources.length > 0) {
      const noun = sources.length === 1 ? 'note' : 'notes';
      return {
        answer: `No active notes matched. I found ${sources.length} archived ${noun} by title:`,
        sources,
        mode: 'retrieval',
      };
    }
    return {
      answer: 'No active notes matched. I also checked archived notes by title; none matched.',
      sources: [],
      mode: 'retrieval',
    };
  }
  return { answer: groundedFallbackAnswer(sources), sources, mode: 'retrieval' };
}

function extractModelAnswer(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  const choices = record.choices;
  if (Array.isArray(choices)) {
    const message = (choices[0] as Record<string, unknown> | undefined)?.message;
    if (message && typeof message === 'object') {
      const content = (message as Record<string, unknown>).content;
      if (typeof content === 'string') return content.trim();
    }

  }
  const predictions = record.predictions;
  if (Array.isArray(predictions) && typeof predictions[0] === 'string') {
    return predictions[0].trim();
  }
  return '';
}

function extractFinishReason(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const record = payload as Record<string, unknown>;
  const choices = record.choices;
  if (Array.isArray(choices)) {
    const choice = choices[0];
    if (choice && typeof choice === 'object') {
      const reason = (choice as Record<string, unknown>).finish_reason;
      if (typeof reason === 'string') return reason;
    }
  }
  const finishReason = record.finish_reason;
  return typeof finishReason === 'string' ? finishReason : undefined;
}

function errorHttpStatus(error: unknown): number | string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as Record<string, unknown>;
  const status = record.status ?? record.statusCode;
  if (typeof status === 'number' || typeof status === 'string') return status;
  const response = record.response;
  if (response && typeof response === 'object') {
    const responseStatus = (response as Record<string, unknown>).status;
    if (typeof responseStatus === 'number' || typeof responseStatus === 'string') return responseStatus;
  }
  return undefined;
}

function groundedAnswer(sources: AssistantSource[]): string {
  if (sources.length === 0) {
    return 'No matching notes were found in your knowledge base.';
  }
  return sources.map((source) => (
    `${source.title} (Note ${source.id})\n` +
    `Status: ${source.status === 'archived' ? 'archived' : 'active'}\n` +
    `Tags: ${(source.tags ?? []).map((tag) => tag.name).join(', ') || 'none'}\n` +
    `Created timestamp: ${source.created_at ?? 'unavailable'}\n` +
    `Updated timestamp: ${source.updated_at ?? 'unavailable'}\n` +
    `Full note content:\n${source.content ?? source.snippet ?? ''}`
  )).join('\n\n');
}

async function persistChatHistory(
  lakebase: KnowledgeBaseDatabase,
  userId: string,
  userMessage: string,
  assistantAnswer: string,
  sources: AssistantSource[]
): Promise<void> {
  await withUserTransaction(lakebase, userId, async (client) => {
    await client.query(
      `
        INSERT INTO app.chat_messages (user_id, role, content, sources)
        VALUES
          ($1, 'user', $2, '[]'::jsonb),
          ($1, 'assistant', $3, $4::jsonb)
      `,
      [userId, userMessage, assistantAnswer, JSON.stringify(sources)]
    );
  });
}

async function listNoteSources(
  client: UserScopedClient,
  userId: string,
  mode: 'active' | 'archived' | 'include'
): Promise<AssistantSource[]> {
  const statusFilter = mode === 'archived'
    ? `n.status = 'archived'`
    : mode === 'include'
      ? `TRUE`
      : `n.status <> 'archived'`;
  const result = await client.query<AssistantSource & Record<string, unknown>>(
    `
      SELECT n.id,n.title,n.priority,n.status,n.created_at::text,n.updated_at::text,
             n.content,substr(n.content,1,1500) AS snippet,
             COALESCE((
               SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)
                 ORDER BY t.normalized_name)
               FROM app.note_tags nt
               JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
               WHERE nt.user_id = n.user_id AND nt.note_id = n.id
             ), '[]'::json) AS tags,
             COALESCE((
               SELECT json_agg(json_build_object(
                 'id', target.id,
                 'title', target.title,
                 'relationship_type', nl.relationship_type
               ) ORDER BY target.title)
               FROM app.note_links nl
               JOIN app.notes target
                 ON target.user_id = nl.user_id
                AND target.id = nl.target_note_id
               WHERE nl.user_id = n.user_id AND nl.source_note_id = n.id
             ), '[]'::json) AS links
      FROM app.notes n
      WHERE n.user_id = $1 AND ${statusFilter}
      ORDER BY n.updated_at DESC, n.id DESC
    `,
    [userId]
  );
  return result.rows;
}

async function archivedTitleSources(
  client: UserScopedClient,
  userId: string,
  message: string
): Promise<AssistantSource[]> {
  const result = await client.query<AssistantSource & Record<string, unknown>>(
    `
      SELECT n.id,n.title,n.priority,n.status,n.created_at::text,n.updated_at::text,
             n.content,substr(n.content,1,1500) AS snippet,
             COALESCE((
               SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)
                 ORDER BY t.normalized_name)
               FROM app.note_tags nt
               JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
               WHERE nt.user_id = n.user_id AND nt.note_id = n.id
             ), '[]'::json) AS tags,
             COALESCE((
               SELECT json_agg(json_build_object(
                 'id', target.id,
                 'title', target.title,
                 'relationship_type', nl.relationship_type
               ) ORDER BY target.title)
               FROM app.note_links nl
               JOIN app.notes target
                 ON target.user_id = nl.user_id
                AND target.id = nl.target_note_id
               WHERE nl.user_id = n.user_id AND nl.source_note_id = n.id
             ), '[]'::json) AS links
      FROM app.notes n
      WHERE n.user_id = $1
        AND n.status = 'archived'
        AND n.title ILIKE '%' || $2 || '%'
      ORDER BY n.updated_at DESC
      LIMIT 8
    `,
    [userId, message]
  );
  return result.rows;
}

export function setupAssistantRoutes(appkit: AssistantAppKit): void {
  appkit.server.extend((app) => {
    app.get('/api/assistant/status', (req, res) => {
      const endpointName =
        process.env.DATABRICKS_ENDPOINT?.trim()
        || process.env.DATABRICKS_SERVING_ENDPOINT_NAME?.trim()
        || null;
      res.json({
        configured: Boolean(endpointName),
        endpointName,
        retrieval: 'lakebase',
        authenticated: Boolean(req.get('x-forwarded-user')?.trim())
          || process.env.NODE_ENV === 'development',
      });
    });

    app.get('/api/assistant/history', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      try {
        const history = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query<ChatHistoryRow>(
            `
              SELECT role, content, sources, created_at
              FROM app.chat_messages
              WHERE user_id = $1
              ORDER BY created_at ASC, id ASC
              LIMIT 500
            `,
            [userId]
          );
          return result.rows;
        });
        res.json(history);
      } catch (error) {
        console.error('[knowledge-base] GET /api/assistant/history failed:', error);
        res.status(502).json({ error: 'Failed to load assistant history' });
      }
    });

    app.post('/api/assistant/chat', async (req, res) => {
      const userId = requireUser(req, res);
      if (!userId) return;
      const body = req.body as { message?: unknown } | undefined;
      const message = typeof body?.message === 'string'
        ? body.message.trim().slice(0, 20_000)
        : '';
      if (!message) return res.status(400).json({ error: 'Message is required' });

      try {
        if (isNoteCountRequest(message)) {
          const count = await withUserTransaction(appkit.lakebase, userId, async (client) => {
            const result = await client.query<{ active_count: string | number; archived_count: string | number }>(
              `
                SELECT
                  COUNT(*) FILTER (WHERE status <> 'archived')::integer AS active_count,
                  COUNT(*) FILTER (WHERE status = 'archived')::integer AS archived_count
                FROM app.notes n
                WHERE n.user_id = $1
              `,
              [userId]
            );
            return result.rows[0];
          });
          if (!count) throw new Error('Note count query returned no row');
          const answer = countAnswer(Number(count.active_count), Number(count.archived_count));
          try {
            await persistChatHistory(appkit.lakebase, userId, message, answer, []);
          } catch (error) {
            console.error('[knowledge-base] Failed to save assistant history:', error);
            return res.status(502).json({ error: 'Failed to save assistant history' });
          }
          return res.json({ answer, sources: [], mode: 'retrieval' });
        }

        if (isListAllNotesRequest(message)) {
          const mode = archivedListMode(message);
          const sources = await withUserTransaction(appkit.lakebase, userId, async (client) => (
            listNoteSources(client, userId, mode)
          ));
          const noun = sources.length === 1 ? 'note' : 'notes';
          const scope = mode === 'archived'
            ? 'archived'
            : mode === 'include'
              ? 'active and archived'
              : 'active';
          const answer = sources.length > 0
            ? `I found ${sources.length} ${scope} ${noun}:\n${sources.map((source, index) =>
                `${index + 1}. ${source.title} (Note ${source.id}) — ${source.status === 'archived' ? 'archived' : 'active'} — Created: ${source.created_at ?? 'unavailable'} — Updated: ${source.updated_at ?? 'unavailable'}`
              ).join('\n')}`
            : mode === 'archived'
              ? 'No archived notes were found.'
              : mode === 'include'
                ? 'No notes were found.'
                : 'No active notes were found.';
          try {
            await persistChatHistory(appkit.lakebase, userId, message, answer, sources);
          } catch (error) {
            console.error('[knowledge-base] Failed to save assistant history:', error);
            return res.status(502).json({ error: 'Failed to save assistant history' });
          }
          return res.json({ answer, sources, mode: 'retrieval' });
        }

        const history = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query<ChatHistoryRow>(
            `SELECT role,content,sources,created_at FROM app.chat_messages
             WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 10`,
            [userId]
          );
          return result.rows.reverse();
        });
        const resolvedTarget = resolveReferenceFromHistory(history);
        const intent = smartIntent(message);
        if (intent) {
          const fallback = await runKeywordFallback(appkit, userId, message, resolvedTarget);
          try {
            await persistChatHistory(appkit.lakebase, userId, message, fallback.answer, fallback.sources);
          } catch (error) {
            console.error('[knowledge-base] Failed to save smart Assistant history:', error);
          }
          return res.json({ answer: fallback.answer, sources: fallback.sources, mode: 'retrieval' });
        }

        let sources = await withUserTransaction(appkit.lakebase, userId, async (client) => {
          const result = await client.query<AssistantSource & Record<string, unknown>>(
            `
              SELECT n.id, n.title, n.priority, n.status,
                     n.created_at::text, n.updated_at::text, n.content,
                     substr(n.content, 1, 1500) AS snippet,
                     COALESCE((
                       SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)
                         ORDER BY t.normalized_name)
                       FROM app.note_tags nt
                       JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
                       WHERE nt.user_id = n.user_id AND nt.note_id = n.id
                     ), '[]'::json) AS tags,
                     COALESCE((
                       SELECT json_agg(json_build_object(
                         'id', target.id,
                         'title', target.title,
                         'relationship_type', nl.relationship_type
                       ) ORDER BY target.title)
                       FROM app.note_links nl
                       JOIN app.notes target
                         ON target.user_id = nl.user_id
                        AND target.id = nl.target_note_id
                       WHERE nl.user_id = n.user_id AND nl.source_note_id = n.id
                     ), '[]'::json) AS links,
                     ts_rank(n.search_vector, websearch_to_tsquery('english', $2)) AS rank
              FROM app.notes n
              WHERE n.user_id = $1
                AND n.status <> 'archived'
                AND (
                  n.search_vector @@ websearch_to_tsquery('english', $2)
                  OR n.title ILIKE '%' || $2 || '%'
                  OR EXISTS (
                    SELECT 1
                    FROM app.note_tags nt
                    JOIN app.tags t ON t.user_id = nt.user_id AND t.id = nt.tag_id
                    WHERE nt.user_id = n.user_id
                      AND nt.note_id = n.id
                      AND t.normalized_name LIKE '%' || lower($2) || '%'
                  )
                )
              ORDER BY rank DESC, n.updated_at DESC
              LIMIT 8
            `,
            [userId, message]
          );
          return result.rows;
        });

        if (sources.length === 0) {
          const archivedSources = await withUserTransaction(appkit.lakebase, userId, async (client) => (
            archivedTitleSources(client, userId, message)
          ));
          if (archivedSources.length > 0) {
            const noun = archivedSources.length === 1 ? 'note' : 'notes';
            const answer = `No active notes matched. I found ${archivedSources.length} archived ${noun} by title:`;
            try {
              await persistChatHistory(appkit.lakebase, userId, message, answer, archivedSources);
            } catch (error) {
              console.error('[knowledge-base] Failed to save assistant history:', error);
              return res.status(502).json({ error: 'Failed to save assistant history' });
            }
            return res.json({ answer, sources: archivedSources, mode: 'retrieval' });
          }
          const answer = 'No active notes matched. I also checked archived notes by title; none matched.';
          try {
            await persistChatHistory(appkit.lakebase, userId, message, answer, []);
          } catch (error) {
            console.error('[knowledge-base] Failed to save assistant history:', error);
            return res.status(502).json({ error: 'Failed to save assistant history' });
          }
          return res.json({ answer, sources: [], mode: 'retrieval' });
        }

        const configuredEndpoint =
          process.env.DATABRICKS_ENDPOINT?.trim()
          || process.env.DATABRICKS_SERVING_ENDPOINT_NAME?.trim();
        if (!configuredEndpoint) {
          const answer = fallbackAnswer(sources);
          try {
            await persistChatHistory(appkit.lakebase, userId, message, answer, sources);
          } catch (error) {
            console.error('[knowledge-base] Failed to save assistant history:', error);
            return res.status(502).json({ error: 'Failed to save assistant history' });
          }
          return res.json({ answer, sources, mode: 'retrieval' });
        }
        if (!appkit.asUser) {
          return res.status(503).json({ error: 'Assistant model integration is unavailable' });
        }

        const context = sources.map((source) => (
          `[Note ${String(source.id)}: ${String(source.title)}]\n` +
          `Status: ${source.status === 'archived' ? 'archived' : 'active'}\n` +
          `Tags: ${(source.tags ?? []).map((tag) => tag.name).join(', ') || 'none'}\n` +
          `Links: ${(source.links ?? []).map((link) => `${link.title} (note ${link.id})`).join(', ') || 'none'}\n` +
          `Created timestamp: ${source.created_at ?? 'unavailable'}\n` +
          `Updated timestamp: ${source.updated_at ?? 'unavailable'}\n` +
          `Full note content:\n${source.content ?? source.snippet ?? ''}`
        )).join('\n\n');

        const endpointName =
          process.env.DATABRICKS_ENDPOINT?.trim()
          || process.env.DATABRICKS_SERVING_ENDPOINT_NAME?.trim()
          || 'default';
        try {
          const payload = await appkit.asUser(req).serving('default').invoke({
            messages: [
              {
                role: 'system',
                content: `Answer using only this knowledge-base context. Cite notes by ID and title.\n\n${context || 'No matching notes.'}`,
              },
              { role: 'user', content: message },
            ],
          });
          const answer = extractModelAnswer(payload);
          const finishReason = extractFinishReason(payload);
          console.info('[knowledge-base] POST /api/assistant/chat serving response:', {
            endpointName,
            httpStatus: 200,
            finishReason,
            rawPayload: payload,
          });
          const finalAnswer = answer.trim() || groundedAnswer(sources);
          try {
            await persistChatHistory(appkit.lakebase, userId, message, finalAnswer, sources);
          } catch (error) {
            console.error('[knowledge-base] Failed to save assistant history:', error);
            return res.status(502).json({ error: 'Failed to save assistant history' });
          }
          return res.json({ answer: finalAnswer, sources, mode: 'model' });
        } catch (error) {
          const details =
            error && typeof error === 'object'
              ? error as Record<string, unknown>
              : {};
          console.error('[knowledge-base] POST /api/assistant/chat serving error:', {
            endpointName,
            httpStatus: errorHttpStatus(error),
            finishReason: extractFinishReason(error),
            rawError: error,
            message: typeof details.message === 'string' ? details.message : String(error),
            code: typeof details.code === 'string' ? details.code : undefined,
          });
          const finalAnswer = groundedAnswer(sources);
          try {
            await persistChatHistory(appkit.lakebase, userId, message, finalAnswer, sources);
          } catch (persistError) {
            console.error('[knowledge-base] Failed to save grounded fallback history:', persistError);
          }
          return res.json({ answer: finalAnswer, sources, mode: 'retrieval-fallback' });
        }
      } catch (error) {
        console.error('[knowledge-base] POST /api/assistant/chat failed:', error);
        return res.status(502).json({ error: 'Failed to retrieve assistant context' });
      }
    });
  });
}
