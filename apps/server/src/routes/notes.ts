import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  convertNoteBodySchema,
  idParamSchema,
  noteCreateSchema,
  noteListQuerySchema,
  noteUpdateSchema,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { nowIso } from '../dates';
import { withTransaction } from '../db';
import { mapTask, type NoteRow, type TaskRow } from '../db/mappers';
import { attachTags, replaceNoteTags } from '../services/notes';
import { likeContains, parseOrThrow } from '../validate';

function deriveTaskTitle(noteTitle: string, content: string): string {
  const trimmedTitle = noteTitle.trim();
  if (trimmedTitle) return trimmedTitle.slice(0, 200);
  const firstLine = content
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^#+\s*/, ''))
    .find((line) => line.length > 0);
  if (firstLine) return firstLine.slice(0, 60);
  return '未命名任务';
}

export function registerNoteRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/notes', async (request) => {
    const query = parseOrThrow(noteListQuerySchema, request.query);
    const where: string[] = ['notes.archived = @archived'];
    const params: Record<string, string | number | null> = {
      archived: query.archived ? 1 : 0,
    };

    if (query.tag) {
      where.push('EXISTS (SELECT 1 FROM note_tags nt WHERE nt.note_id = notes.id AND nt.tag = @tag)');
      params.tag = query.tag;
    }
    if (query.pinned !== undefined) {
      where.push('notes.pinned = @pinned');
      params.pinned = query.pinned ? 1 : 0;
    }
    if (query.q) {
      where.push("(notes.title LIKE @q ESCAPE '\\' OR notes.content LIKE @q ESCAPE '\\')");
      params.q = likeContains(query.q);
    }

    const whereSql = ` WHERE ${where.join(' AND ')}`;
    const countStmt = db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM notes${whereSql}`);
    const total = await countStmt.get(params);
    const rows = await db
      .prepare<NoteRow>(
        `SELECT * FROM notes${whereSql} ORDER BY pinned DESC, updated_at DESC, id ASC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: query.limit, offset: query.offset });

    return { data: await attachTags(db, rows), meta: { total: total?.total ?? 0 } };
  });

  app.post('/api/notes', async (request, reply) => {
    const body = parseOrThrow(noteCreateSchema, request.body ?? {});
    const id = randomUUID();
    const now = nowIso();
    await withTransaction(db, async (tx) => {
      await tx
        .prepare(
          `INSERT INTO notes (id, title, content, pinned, archived, created_at, updated_at)
           VALUES (@id, @title, @content, @pinned, @archived, @created_at, @updated_at)`,
        )
        .run({
          id,
          title: body.title ?? '',
          content: body.content ?? '',
          pinned: body.pinned ? 1 : 0,
          archived: body.archived ? 1 : 0,
          created_at: now,
          updated_at: now,
        });
      await replaceNoteTags(tx, id, body.tags ?? []);
    });
    const row = await db.prepare<NoteRow>('SELECT * FROM notes WHERE id = ?').get(id);
    return reply.code(201).send({ data: (await attachTags(db, [row!]))[0]! });
  });

  app.patch('/api/notes/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(noteUpdateSchema, request.body ?? {});
    const existing = await db.prepare<NoteRow>('SELECT * FROM notes WHERE id = ?').get(id);
    if (!existing) throw AppError.notFound('便签');

    const sets: string[] = [];
    const params: Record<string, string | number | null> = { id };
    if (body.title !== undefined) {
      sets.push('title = @title');
      params.title = body.title;
    }
    if (body.content !== undefined) {
      sets.push('content = @content');
      params.content = body.content;
    }
    if (body.pinned !== undefined) {
      sets.push('pinned = @pinned');
      params.pinned = body.pinned ? 1 : 0;
    }
    if (body.archived !== undefined) {
      sets.push('archived = @archived');
      params.archived = body.archived ? 1 : 0;
    }
    const hasScalarChanges = sets.length > 0;
    const hasTagChanges = body.tags !== undefined;
    if (!hasScalarChanges && !hasTagChanges) {
      return { data: (await attachTags(db, [existing]))[0]! };
    }

    await withTransaction(db, async (tx) => {
      if (hasScalarChanges) {
        sets.push('updated_at = @updated_at');
        params.updated_at = nowIso();
        await tx.prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = @id`).run(params);
      } else {
        await tx.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(nowIso(), id);
      }
      if (hasTagChanges) await replaceNoteTags(tx, id, body.tags ?? []);
    });

    const row = await db.prepare<NoteRow>('SELECT * FROM notes WHERE id = ?').get(id);
    return { data: (await attachTags(db, [row!]))[0]! };
  });

  app.delete('/api/notes/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = await db.prepare('DELETE FROM notes WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('便签');
    return reply.code(204).send();
  });

  app.post('/api/notes/:id/convert-to-task', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(convertNoteBodySchema, request.body ?? {});
    const noteRow = await db.prepare<NoteRow>('SELECT * FROM notes WHERE id = ?').get(id);
    if (!noteRow) throw AppError.notFound('便签');

    const taskId = randomUUID();
    const now = nowIso();
    await withTransaction(db, async (tx) => {
      await tx
        .prepare(
          `INSERT INTO tasks (id, title, description, status, priority, is_today_focus, due_date, sort_order, completed_at, source_note_id, source_event_id, created_at, updated_at)
           VALUES (@id, @title, @description, 'todo', @priority, 0, @due_date, 0, NULL, @source_note_id, NULL, @created_at, @updated_at)`,
        )
        .run({
          id: taskId,
          title: body.title ?? deriveTaskTitle(noteRow.title, noteRow.content),
          description: noteRow.content,
          priority: body.priority ?? 'medium',
          due_date: body.due_date ?? null,
          source_note_id: noteRow.id,
          created_at: now,
          updated_at: now,
        });
      if (body.archive_note) {
        await tx.prepare('UPDATE notes SET archived = 1, updated_at = ? WHERE id = ?').run(now, noteRow.id);
      }
    });

    const taskRow = await db.prepare<TaskRow>('SELECT * FROM tasks WHERE id = ?').get(taskId);
    const freshNote = await db.prepare<NoteRow>('SELECT * FROM notes WHERE id = ?').get(noteRow.id);
    return reply.code(201).send({
      data: {
        task: mapTask(taskRow!),
        note: (await attachTags(db, [freshNote!]))[0]!,
      },
    });
  });
}
