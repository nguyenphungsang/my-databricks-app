import { Link } from 'react-router';
import { TagBadge } from './TagBadge';
import { PriorityBadge } from './PriorityBadge';

export interface NoteCardNote {
  id: string | number;
  title: string;
  content?: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  status?: 'draft' | 'published' | 'archived';
  tags?: Array<{ id: string | number; name: string; color?: string | null }>;
  updated_at?: string;
}

export function NoteCard({ note }: { note: NoteCardNote }) {
  return (
    <article className="rounded-lg border border-border bg-card p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <Link to={`/notes/${note.id}`} className="text-base font-semibold text-foreground hover:underline">
          {note.title}
        </Link>
        {note.priority && <PriorityBadge priority={note.priority} />}
      </div>
      {note.content && (
        <p className="mt-2 line-clamp-3 text-sm text-muted-foreground">{note.content}</p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {note.tags?.map((tag) => <TagBadge key={tag.id} name={tag.name} color={tag.color} />)}
        {note.status === 'archived' && <span className="text-xs text-muted-foreground">Archived</span>}
      </div>
    </article>
  );
}
