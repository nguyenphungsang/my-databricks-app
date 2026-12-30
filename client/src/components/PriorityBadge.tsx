const classes = {
  low: 'bg-sky-100 text-sky-800',
  medium: 'bg-slate-100 text-slate-800',
  high: 'bg-amber-100 text-amber-800',
  urgent: 'bg-red-100 text-red-800',
};

export function PriorityBadge({ priority }: { priority: keyof typeof classes }) {
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${classes[priority]}`}>
      {priority}
    </span>
  );
}
