import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { TagBadge } from '../components/TagBadge';
import { PriorityBadge } from '../components/PriorityBadge';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

type Tag = {
  id: string;
  name: string;
  color?: string | null;
};

type ConnectedNote = {
  id: string;
  title: string;
  status: 'draft' | 'published' | 'archived';
};

type Note = {
  id: string;
  title: string;
  content: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: 'draft' | 'published' | 'archived';
  tags: Tag[];
  outgoing_links: ConnectedNote[];
  backlinks: ConnectedNote[];
  total_time_seconds?: string | number;
};

type TimeEntry = {
  id: string;
  started_at: string;
  ended_at: string | null;
  duration_seconds: string | number | null;
};

type NoteVersion = {
  id: string;
  version_number: string | number;
  title: string;
  content: string;
  priority: Note['priority'];
  status: Note['status'];
  change_summary: string;
  created_by: string;
  created_at: string;
};

export function NoteDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [note, setNote] = useState<Note | null>(null);
  const [allTags, setAllTags] = useState<Tag[]>([]);
  const [assignedTags, setAssignedTags] = useState<Tag[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [allNotes, setAllNotes] = useState<ConnectedNote[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState('');
  const [timeEntries, setTimeEntries] = useState<TimeEntry[]>([]);
  const [totalSeconds, setTotalSeconds] = useState(0);
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [versions, setVersions] = useState<NoteVersion[]>([]);
  const [restoringVersionId, setRestoringVersionId] = useState('');

  async function reloadNote(noteId: string) {
    const response = await fetch(`/api/notes/${noteId}`);
    if (!response.ok) {
      setNote(null);
      return;
    }
    const loadedNote = await response.json() as Note;
    setNote(loadedNote);
    setAssignedTags(loadedNote.tags ?? []);
  }

  async function reloadVersions(noteId: string) {
    const response = await fetch(`/api/notes/${noteId}/versions`);
    if (response.ok) setVersions(await response.json() as NoteVersion[]);
  }

  useEffect(() => {
    if (!id) return;
    void reloadNote(id);

    fetch('/api/tags')
      .then((response) => response.ok ? response.json() as Promise<Tag[]> : [])
      .then(setAllTags)
      .catch(() => setAllTags([]));

    fetch('/api/notes?limit=100&sort=title&order=asc')
      .then((response) => response.ok ? response.json() as Promise<ConnectedNote[]> : [])
      .then(setAllNotes)
      .catch(() => setAllNotes([]));

    reloadTags(id);
    reloadLinks(id);
    reloadTime(id);
    void reloadVersions(id);
  }, [id]);

  useEffect(() => {
    if (!id) return;
    const interval = window.setInterval(() => reloadTime(id), 1000);
    return () => window.clearInterval(interval);
  }, [id]);

  async function reloadTags(noteId: string) {
    const response = await fetch(`/api/notes/${noteId}/tags`);
    if (response.ok) setAssignedTags(await response.json() as Tag[]);
  }

  async function reloadLinks(noteId: string) {
    if (!noteId) return;
    const response = await fetch(`/api/notes/${noteId}`);
    if (response.ok) {
      const refreshed = await response.json() as Note;
      setNote((current) => current ? { ...current, outgoing_links: refreshed.outgoing_links, backlinks: refreshed.backlinks } : refreshed);
    }
  }

  async function reloadTime(noteId: string) {
    const response = await fetch(`/api/notes/${noteId}/time`);
    if (!response.ok) return;
    const payload = await response.json() as {
      entries?: TimeEntry[];
      total?: { total_seconds?: string | number };
    };
    setTimeEntries(payload.entries ?? []);
    setTotalSeconds(Number(payload.total?.total_seconds ?? 0));
  }

  async function save() {
    if (!note) return;
    setSaving(true);
    setMessage('');
    const response = await fetch(`/api/notes/${note.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: note.title, content: note.content, priority: note.priority, status: note.status }),
    });
    if (response.ok) {
      setNote(await response.json() as Note);
      setMessage('Saved');
      await reloadVersions(note.id);
    } else {
      setMessage('Could not save the note');
    }

    setSaving(false);
  }

  async function restoreVersion(version: NoteVersion) {
    if (!note || !window.confirm(`Restore version ${version.version_number}? Your current note state will be saved as a new version.`)) {
      return;
    }
    setRestoringVersionId(version.id);
    setMessage('');
    const response = await fetch(`/api/notes/${note.id}/versions/${version.id}/restore`, { method: 'POST' });
    if (response.ok) {
      await reloadNote(note.id);
      await reloadVersions(note.id);
      setMessage(`Restored version ${version.version_number}`);
    } else {
      setMessage('Could not restore the version');
    }
    setRestoringVersionId('');
  }

  async function archive() {
    if (!note) return;
    const response = await fetch(`/api/notes/${note.id}/${note.status === 'archived' ? 'unarchive' : 'archive'}`, { method: 'POST' });
    if (response.ok) {
      setNote(await response.json() as Note);
      setMessage(note.status === 'archived' ? 'Unarchived' : 'Archived');
    }
  }

  async function remove() {
    if (!note) return;
    const response = await fetch(`/api/notes/${note.id}`, { method: 'DELETE' });
    if (response.ok) navigate('/notes');
  }

  async function addTag() {
    if (!note) return;
    const name = tagInput.trim();
    if (!name) return;

    let tag = allTags.find((item) => item.name.toLowerCase() === name.toLowerCase());
    if (!tag) {
      const createResponse = await fetch('/api/tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!createResponse.ok) return;
      tag = await createResponse.json() as Tag;
      setAllTags((current) => [...current, tag as Tag]);
    }

    const response = await fetch(`/api/notes/${note.id}/tags`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tagId: tag.id }),
    });
    if (response.ok) {
      setTagInput('');
      await reloadTags(note.id);
    }
  }

  async function removeTag(tagId: string) {
    if (!note) return;
    const response = await fetch(`/api/notes/${note.id}/tags/${tagId}`, { method: 'DELETE' });
    if (response.ok) await reloadTags(note.id);
  }

  async function addLink() {
    if (!note || !selectedNoteId) return;
    const response = await fetch(`/api/notes/${note.id}/links`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetNoteId: selectedNoteId }),
    });
    if (response.ok) {
      setSelectedNoteId('');
      await reloadLinks(note.id);
    }
  }

  async function removeLink(sourceId: string, targetId: string) {
    const response = await fetch(`/api/notes/${sourceId}/links/${targetId}`, { method: 'DELETE' });
    if (response.ok && id) await reloadLinks(id);
  }

  async function startTimer() {
    if (!note) return;
    const response = await fetch(`/api/notes/${note.id}/time/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: null }),
    });
    if (response.ok) await reloadTime(note.id);
  }

  async function stopTimer() {
    if (!note) return;
    const response = await fetch(`/api/notes/${note.id}/time/stop`, { method: 'PATCH' });
    if (response.ok) await reloadTime(note.id);
  }

  function formatTime(seconds: number) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = seconds % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`;
  }

  if (!note) return <div className="mx-auto max-w-4xl text-sm text-muted-foreground">Loading note...</div>;

  const activeTimer = timeEntries.find((entry) => entry.ended_at === null);
  const activeNoteChoices = allNotes.filter((item) => item.id !== note.id);

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="rounded-lg border bg-card p-5">
        <div className="flex flex-wrap items-center gap-3">
          <input
            value={note.title}
            onChange={(event) => setNote({ ...note, title: event.target.value })}
            className="min-w-64 flex-1 rounded-md border bg-background px-3 py-2 text-xl font-semibold"
          />
          <PriorityBadge priority={note.priority} />
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <select
            value={note.priority}
            onChange={(event) => setNote({ ...note, priority: event.target.value as Note['priority'] })}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          >
            <option value="low">Low priority</option>
            <option value="medium">Medium priority</option>
            <option value="high">High priority</option>
            <option value="urgent">Urgent priority</option>
          </select>
          <select
            value={note.status}
            onChange={(event) => setNote({ ...note, status: event.target.value as Note['status'] })}
            className="rounded-md border bg-background px-3 py-2 text-sm"
          >
            <option value="draft">Draft</option>
            <option value="published">Published</option>
            <option value="archived">Archived</option>
          </select>
          <button onClick={save} disabled={saving} className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-60">
            {saving ? 'Saving...' : 'Save'}
          </button>
          <button onClick={archive} className="rounded-md border px-4 py-2 text-sm">
            {note.status === 'archived' ? 'Unarchive' : 'Archive'}
          </button>
          <button onClick={remove} className="rounded-md border border-red-500/50 px-4 py-2 text-sm text-red-500">
            Delete
          </button>
          {message && <span className="text-sm text-muted-foreground">{message}</span>}
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="rounded-lg border bg-card">
          <div className="flex items-center justify-between border-b px-4 py-3">
            <h3 className="font-semibold">Markdown</h3>
            <div className="flex rounded-md border p-1">
              <button
                onClick={() => setEditorMode('edit')}
                className={`rounded px-3 py-1 text-xs ${editorMode === 'edit' ? 'bg-muted' : 'text-muted-foreground'}`}
              >
                Edit
              </button>
              <button
                onClick={() => setEditorMode('preview')}
                className={`rounded px-3 py-1 text-xs ${editorMode === 'preview' ? 'bg-muted' : 'text-muted-foreground'}`}
              >
                Preview
              </button>
            </div>
          </div>
          {editorMode === 'edit' ? (
            <textarea
              value={note.content}
              onChange={(event) => setNote({ ...note, content: event.target.value })}
              placeholder="Write Markdown..."
              className="min-h-96 w-full resize-y bg-background p-4 font-mono text-sm outline-none"
            />
          ) : (
            <div className="prose prose-sm dark:prose-invert min-h-96 max-w-none p-5 text-sm leading-7">
              {note.content ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{note.content}</ReactMarkdown>
              ) : (
                <span className="text-muted-foreground">Nothing to preview.</span>
              )}
            </div>
          )}
        </div>

        <div className="space-y-5">
          <section className="rounded-lg border bg-card p-4">
            <h3 className="mb-3 font-semibold">Tags</h3>
            <div className="mb-3 flex flex-wrap gap-2">
              {assignedTags.map((tag) => (
                <span key={tag.id} className="flex items-center gap-1">
                  <TagBadge name={tag.name} color={tag.color} />
                  <button
                    onClick={() => removeTag(tag.id)}
                    className="text-xs text-red-500 hover:text-red-400"
                    aria-label={`Remove ${tag.name}`}
                  >
                    ×
                  </button>
                </span>
              ))}
              {assignedTags.length === 0 && <span className="text-sm text-muted-foreground">No tags</span>}
            </div>
            <div className="flex gap-2">
              <input
                value={tagInput}
                onChange={(event) => setTagInput(event.target.value)}
                list="note-tag-options"
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void addTag();
                  }
                }}
                placeholder="Existing or new tag"
                className="min-w-0 flex-1 rounded-md border bg-background px-3 py-2 text-sm"
              />
              <datalist id="note-tag-options">
                {allTags.map((tag) => <option key={tag.id} value={tag.name} />)}
              </datalist>
              <button onClick={addTag} className="rounded-md border px-3 py-2 text-sm">Add</button>
            </div>
          </section>

          <section className="rounded-lg border bg-card p-4">
            <h3 className="mb-3 font-semibold">Version History</h3>
            {versions.length ? (
              <div className="space-y-3">
                {versions.map((version) => (
                  <article key={version.id} className="rounded-md border p-3 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-medium">Version {version.version_number}</p>
                        <p className="text-xs text-muted-foreground">
                          {new Date(version.created_at).toLocaleString()}
                        </p>
                      </div>
                      <div className="flex flex-wrap justify-end gap-1">
                        <PriorityBadge priority={version.priority} />
                        <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-xs font-medium capitalize">
                          {version.status}
                        </span>
                      </div>
                    </div>
                    {version.change_summary && (
                      <p className="mt-2 text-xs text-muted-foreground">{version.change_summary}</p>
                    )}
                    <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-muted-foreground">
                      {version.content || <span>No content</span>}
                    </p>
                    <button
                      onClick={() => void restoreVersion(version)}
                      disabled={restoringVersionId !== ''}
                      className="mt-3 rounded-md border px-3 py-1.5 text-xs disabled:opacity-50"
                    >
                      {restoringVersionId === version.id ? 'Restoring...' : 'Restore this version'}
                    </button>
                  </article>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No saved versions yet.</p>
            )}
          </section>

          <section className="rounded-lg border bg-card p-4">
            <h3 className="mb-3 font-semibold">Interconnected Notes</h3>
            <div className="space-y-4 text-sm">
              <div>
                <p className="mb-2 text-xs font-medium uppercase text-muted-foreground">Outgoing links</p>
                {note.outgoing_links?.length ? (
                  <div className="space-y-2">
                    {note.outgoing_links.map((linkedNote) => (
                      <div key={linkedNote.id} className="flex items-center justify-between gap-2">
                        <Link to={`/notes/${linkedNote.id}`} className="truncate text-primary underline-offset-4 hover:underline">
                          {linkedNote.title}
                        </Link>
                        <button
                          onClick={() => removeLink(note.id, linkedNote.id)}
                          className="text-xs text-red-500"
                          aria-label={`Remove link to ${linkedNote.title}`}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">No outgoing links</p>
                )}
              </div>

              <div>
                <p className="mb-2 text-xs font-medium uppercase text-muted-foreground">Backlinks</p>
                {note.backlinks?.length ? (
                  <div className="space-y-2">
                    {note.backlinks.map((linkedNote) => (
                      <div key={linkedNote.id} className="flex items-center justify-between gap-2">
                        <Link to={`/notes/${linkedNote.id}`} className="truncate text-primary underline-offset-4 hover:underline">
                          {linkedNote.title}
                        </Link>
                        <button
                          onClick={() => removeLink(linkedNote.id, note.id)}
                          className="text-xs text-red-500"
                          aria-label={`Remove backlink from ${linkedNote.title}`}
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">No backlinks</p>
                )}
              </div>

              <div className="flex gap-2">
                <select
                  value={selectedNoteId}
                  onChange={(event) => setSelectedNoteId(event.target.value)}
                  className="min-w-0 flex-1 rounded-md border bg-background px-3 py-2 text-sm"
                >
                  <option value="">Choose a note</option>
                  {activeNoteChoices.map((item) => (
                    <option key={item.id} value={item.id}>{item.title}</option>
                  ))}
                </select>
                <button onClick={addLink} disabled={!selectedNoteId} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">
                  Link
                </button>
              </div>
            </div>
          </section>

          <section className="rounded-lg border bg-card p-4">
            <h3 className="mb-3 font-semibold">Time Tracking</h3>
            <div className="mb-3">
              <p className="text-xs text-muted-foreground">Total time spent</p>
              <p className="mt-1 font-mono text-2xl font-semibold">{formatTime(totalSeconds)}</p>
            </div>
            {activeTimer ? (
              <button onClick={stopTimer} className="w-full rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white">
                Stop timer
              </button>
            ) : (
              <button onClick={startTimer} className="w-full rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
                Start timer
              </button>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
