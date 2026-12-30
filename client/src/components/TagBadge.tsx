export function TagBadge({ name, color }: { name: string; color?: string | null }) {
  return (
    <span
      className="inline-flex rounded-full border px-2 py-0.5 text-xs font-medium"
      style={color ? { borderColor: color, color } : undefined}
    >
      {name}
    </span>
  );
}
