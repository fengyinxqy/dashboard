import type { FastifyInstance } from 'fastify';
import {
  searchQuerySchema,
  type Event,
  type Habit,
  type Link,
  type Note,
  type SearchResult,
  type Task,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import {
  mapEvent,
  mapHabit,
  mapLink,
  mapTask,
  type EventRow,
  type HabitRow,
  type LinkRow,
  type NoteRow,
  type TaskRow,
} from '../db/mappers';
import { attachTags } from '../services/notes';
import { likeContains, likePrefix, parseOrThrow } from '../validate';

export function registerSearchRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get('/api/search', async (request) => {
    const query = parseOrThrow(searchQuerySchema, request.query);
    const empty: SearchResult = { tasks: [], notes: [], events: [], links: [], habits: [] };
    if (!query.q) return { data: empty };

    const like = likeContains(query.q);
    const prefix = likePrefix(query.q);
    const limit = query.limit;

    const tasks = await db
      .prepare<TaskRow>(
        `SELECT * FROM tasks WHERE cancelled_at IS NULL AND (title LIKE @like ESCAPE '\\' OR description LIKE @like ESCAPE '\\')
         ORDER BY CASE WHEN title LIKE @prefix ESCAPE '\\' THEN 0 ELSE 1 END, updated_at DESC, id ASC LIMIT @limit`,
      )
      .all({ like, prefix, limit });

    const noteRows = await db
      .prepare<NoteRow>(
        `SELECT * FROM notes WHERE archived = 0 AND (title LIKE @like ESCAPE '\\' OR content LIKE @like ESCAPE '\\')
         ORDER BY CASE WHEN title LIKE @prefix ESCAPE '\\' THEN 0 ELSE 1 END, updated_at DESC, id ASC LIMIT @limit`,
      )
      .all({ like, prefix, limit });

    const events = await db
      .prepare<EventRow>(
        `SELECT * FROM events WHERE title LIKE @like ESCAPE '\\' OR note LIKE @like ESCAPE '\\'
         ORDER BY CASE WHEN title LIKE @prefix ESCAPE '\\' THEN 0 ELSE 1 END, date DESC, id ASC LIMIT @limit`,
      )
      .all({ like, prefix, limit });

    const links = await db
      .prepare<LinkRow>(
        `SELECT * FROM links WHERE title LIKE @like ESCAPE '\\' OR url LIKE @like ESCAPE '\\' OR description LIKE @like ESCAPE '\\'
         ORDER BY CASE WHEN title LIKE @prefix ESCAPE '\\' THEN 0 ELSE 1 END, updated_at DESC, id ASC LIMIT @limit`,
      )
      .all({ like, prefix, limit });

    const habits = await db
      .prepare<HabitRow>(
        `SELECT * FROM habits WHERE archived = 0 AND name LIKE @like ESCAPE '\\'
         ORDER BY CASE WHEN name LIKE @prefix ESCAPE '\\' THEN 0 ELSE 1 END, updated_at DESC, id ASC LIMIT @limit`,
      )
      .all({ like, prefix, limit });

    const data: SearchResult = {
      tasks: tasks.map(mapTask) as Task[],
      notes: (await attachTags(db, noteRows)) as Note[],
      events: events.map(mapEvent) as Event[],
      links: links.map(mapLink) as Link[],
      habits: habits.map(mapHabit) as Habit[],
    };
    return { data };
  });
}
