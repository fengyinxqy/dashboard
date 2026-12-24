import type { Note } from '@dashboard/shared';
import type { Db } from '../db';
import { mapNote, type NoteRow } from '../db/mappers';

export async function attachTags(db: Db, rows: NoteRow[]): Promise<Note[]> {
  if (rows.length === 0) return [];
  const placeholders = rows.map(() => '?').join(',');
  const tagRows = await db
    .prepare<{ note_id: string; tag: string }>(
      `SELECT note_id, tag FROM note_tags WHERE note_id IN (${placeholders}) ORDER BY tag ASC`,
    )
    .all(...rows.map((r) => r.id));
  const tagsByNote = new Map<string, string[]>();
  for (const row of tagRows) {
    const list = tagsByNote.get(row.note_id) ?? [];
    list.push(row.tag);
    tagsByNote.set(row.note_id, list);
  }
  return rows.map((row) => mapNote(row, tagsByNote.get(row.id) ?? []));
}

export async function replaceNoteTags(db: Db, noteId: string, tags: string[]): Promise<void> {
  await db.prepare('DELETE FROM note_tags WHERE note_id = ?').run(noteId);
  const insert = db.prepare('INSERT OR IGNORE INTO note_tags (note_id, tag) VALUES (?, ?)');
  for (const tag of new Set(tags)) {
    await insert.run(noteId, tag);
  }
}
