import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { NoteCard, type NoteCardNote } from '../components/NoteCard';

export function NotesPage() {
  const navigate = useNavigate();
  const [notes, setNotes] = useState<NoteCardNote[]>([]);
  const [tags, setTags] = useState<Array<{ id: string | number; name: string }>>([]);
  const [title, setTitle] = useState('');
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [priority, setPriority] = useState('');
  const [archived, setArchived] = useState(false);

  useEffect(() => {
    fetch('/api/tags').then((r) => r.ok ? r.json() : []).then(setTags).catch(() => setTags([]));
  }, []);

  useEffect(() => {
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (tag) params.set('tags', tag);
    if (priority) params.set('priority', priority);
    if (archived) params.set('status', 'archived');
    fetch(`/api/notes?${params}`).then((r) => r.ok ? r.json() : []).then(setNotes).catch(() => setNotes([]));
  }, [search, tag, priority, archived]);

  async function createNote(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    const response = await fetch('/api/notes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: title.trim(), content: '', priority: 'medium', status: 'draft' }),
    });
    if (response.ok) {
      const note = await response.json();
      navigate(`/notes/${note.id}`);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <h2 className="text-2xl font-bold">Notes</h2>
      <form onSubmit={createNote} className="flex gap-2">
        <input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="New note title..."
          className="flex-1 rounded-md border bg-background px-3 py-2 text-sm"
        />
        <button type="submit" className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground">Create</button>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search notes"
          className="min-w-48 flex-1 rounded-md border bg-background px-3 py-2 text-sm"
        />
        <select value={tag} onChange={(event) => setTag(event.target.value)} className="rounded-md border bg-background px-3 py-2 text-sm">
          <option value="">All tags</option>
          {tags.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
        </select>
        <select value={priority} onChange={(event) => setPriority(event.target.value)} className="rounded-md border bg-background px-3 py-2 text-sm">
          <option value="">All priorities</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="urgent">Urgent</option>
        </select>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={archived} onChange={(event) => setArchived(event.target.checked)} />
          Archived
        </label>
      </div>
      <section className="grid gap-4 md:grid-cols-2">
        {notes.map((note) => <NoteCard key={note.id} note={note} />)}
      </section>
    </div>
  );
}
