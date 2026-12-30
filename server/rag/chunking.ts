import { createHash } from 'node:crypto';

export interface NoteChunk {
  chunkIndex: number;
  chunkText: string;
  contentHash: string;
}

export function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function chunkText(
  text: string,
  maxCharacters: number,
  overlapCharacters: number
): NoteChunk[] {
  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  const append = (part: string): void => {
    const candidate = current ? `${current}\n\n${part}` : part;
    if (candidate.length <= maxCharacters) {
      current = candidate;
      return;
    }
    if (current) {
      chunks.push(current);
      current = '';
    }
    if (part.length <= maxCharacters) {
      current = part;
      return;
    }
    for (let offset = 0; offset < part.length; offset += maxCharacters - overlapCharacters) {
      const slice = part.slice(offset, offset + maxCharacters);
      if (slice.trim()) chunks.push(slice.trim());
      if (offset + maxCharacters >= part.length) break;
    }
  };

  for (const paragraph of paragraphs) append(paragraph.trim());
  if (current) chunks.push(current);

  return chunks
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunkText, chunkIndex) => ({
      chunkIndex,
      chunkText,
      contentHash: hashText(chunkText),
    }));
}

