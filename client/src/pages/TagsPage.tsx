import { useEffect, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { TagBadge } from '../components/TagBadge';

type Tag = { id: string | number; name: string; color?: string | null; note_count?: number };

async function apiError(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await response.json() as { error?: unknown };
    if (typeof payload.error === 'string' && payload.error.trim()) return payload.error;
  } catch {
    // Keep fallback.
  }
  return fallback;
}

export function TagsPage() {
  const [tags, setTags] = useState<Tag[]>([]);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | number | null>(null);
  const [editName, setEditName] = useState('');
  const [savingId, setSavingId] = useState<string | number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | number | null>(null);
  const [deletingId, setDeletingId] = useState<string | number | null>(null);
  const [error, setError] = useState('');

  async function load() {
    const response = await fetch('/api/tags');
    if (!response.ok) throw new Error(await apiError(response, 'Could not load tags.'));
    setTags(await response.json() as Tag[]);
  }

  useEffect(() => {
    void load().catch((caught) => setError(caught instanceof Error ? caught.message : 'Could not load tags.'));
  }, []);

  async function create(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) {
      setError('Enter a tag name.');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const response = await fetch('/api/tags', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: clean }),
      });
      if (!response.ok) throw new Error(await apiError(response, 'Could not create tag.'));
      setName('');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not create tag.');
    } finally {
      setCreating(false);
    }
  }

  function startEdit(tag: Tag) {
    setEditingId(tag.id);
    setEditName(tag.name);
    setError('');
  }

  function cancelEdit() {
    setEditingId(null);
    setEditName('');
  }

  async function saveEdit(id: string | number) {
    const clean = editName.trim();
    if (!clean) {
      setError('Tag name cannot be empty.');
      return;
    }
    setSavingId(id);
    setError('');
    try {
      const response = await fetch(`/api/tags/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: clean }),
      });
      if (!response.ok) throw new Error(await apiError(response, 'Could not rename tag.'));
      setEditingId(null);
      setEditName('');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not rename tag.');
    } finally {
      setSavingId(null);
    }
  }

  function editKey(event: KeyboardEvent<HTMLInputElement>, id: string | number) {
    if (event.key === 'Enter') {
      event.preventDefault();
      void saveEdit(id);
    }
    if (event.key === 'Escape') cancelEdit();
  }

  async function remove(id: string | number) {
    setDeletingId(id);
    setError('');
    try {
      const response = await fetch(`/api/tags/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(await apiError(response, 'Could not delete tag.'));
      setConfirmDeleteId(null);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete tag.');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <h2 className="text-2xl font-bold">Tags</h2>
      <form onSubmit={(event) => void create(event)} className="flex gap-2">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="New tag name"
          disabled={creating}
          className="flex-1 rounded-md border bg-background px-3 py-2 text-sm disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={creating || !name.trim()}
          className="cursor-pointer rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground transition-all duration-150 ease-out hover:bg-primary/90 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
        >
          {creating ? 'Creating...' : <span className="flex items-center gap-1.5"><Plus className="h-4 w-4" />Create</span>}
        </button>
      </form>
      {error && <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}
      <div className="space-y-2">
        {tags.map((tag) => (
          <div key={tag.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
            {editingId === tag.id ? (
              <div className="flex min-w-0 flex-1 gap-2">
                <input
                  autoFocus
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                  onKeyDown={(event) => editKey(event, tag.id)}
                  disabled={savingId === tag.id}
                  className="min-w-0 flex-1 rounded-md border bg-background px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  aria-label="Save tag"
                  disabled={savingId === tag.id}
                  onClick={() => void saveEdit(tag.id)}
                  className="cursor-pointer rounded-md border px-2.5 py-2 text-green-700 transition-all duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Check className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  aria-label="Cancel rename"
                  onClick={cancelEdit}
                  className="cursor-pointer rounded-md border px-2.5 py-2 transition-all duration-150 active:scale-[0.97]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-3">
                  <TagBadge name={tag.name} color={tag.color} />
                  <span className="text-xs text-muted-foreground">{tag.note_count ?? 0} notes</span>
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    aria-label={`Edit ${tag.name}`}
                    onClick={() => startEdit(tag)}
                    className="cursor-pointer rounded-md p-2 text-muted-foreground transition-all duration-150 hover:bg-muted active:scale-[0.97]"
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${tag.name}`}
                    onClick={() => setConfirmDeleteId(tag.id)}
                    className="cursor-pointer rounded-md p-2 text-muted-foreground transition-all duration-150 hover:bg-destructive/10 hover:text-destructive active:scale-[0.97]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </>
            )}
            {confirmDeleteId === tag.id && (
              <div className="flex items-center gap-2 text-sm">
                <span>Delete tag?</span>
                <button
                  type="button"
                  disabled={deletingId === tag.id}
                  onClick={() => void remove(tag.id)}
                  className="cursor-pointer rounded-md border border-destructive/40 px-2 py-1 text-destructive transition-all duration-150 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Delete
                </button>
                <button type="button" onClick={() => setConfirmDeleteId(null)} className="cursor-pointer rounded-md border px-2 py-1 transition-all duration-150 active:scale-[0.97]">
                  Cancel
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
