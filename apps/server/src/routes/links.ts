import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  idParamSchema,
  linkCreateSchema,
  linkGroupCreateSchema,
  linkGroupListQuerySchema,
  linkGroupReorderSchema,
  linkGroupUpdateSchema,
  linkListQuerySchema,
  linkReorderSchema,
  linkUpdateSchema,
  type LinkGroupWithLinks,
} from '@dashboard/shared';
import type { AppContext } from '../context';
import { AppError } from '../errors';
import { nowIso } from '../dates';
import { withTransaction, type Db } from '../db';
import { mapLink, mapLinkGroup, type LinkGroupRow, type LinkRow } from '../db/mappers';
import { parseOrThrow } from '../validate';

export function registerLinkRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  const groupExists = async (executor: Db, id: string): Promise<boolean> =>
    (await executor.prepare('SELECT 1 FROM link_groups WHERE id = ?').get(id)) !== undefined;
  const listGroups = async (executor: Db = db): Promise<LinkGroupRow[]> =>
    executor.prepare<LinkGroupRow>('SELECT * FROM link_groups ORDER BY sort_order ASC, created_at ASC').all();
  const listLinks = async (executor: Db = db): Promise<LinkRow[]> =>
    executor.prepare<LinkRow>('SELECT * FROM links ORDER BY sort_order ASC, created_at ASC').all();

  app.get('/api/link-groups', async (request) => {
    const query = parseOrThrow(linkGroupListQuerySchema, request.query);
    const groups = await listGroups();
    if (!query.with_links) {
      return { data: groups.map(mapLinkGroup) };
    }
    const links = await listLinks();
    const linksByGroup = new Map<string, ReturnType<typeof mapLink>[]>();
    for (const row of links) {
      if (!row.group_id) continue;
      const list = linksByGroup.get(row.group_id) ?? [];
      list.push(mapLink(row));
      linksByGroup.set(row.group_id, list);
    }
    const data: LinkGroupWithLinks[] = groups.map((group) => ({
      ...mapLinkGroup(group),
      links: linksByGroup.get(group.id) ?? [],
    }));
    return { data };
  });

  app.post('/api/link-groups', async (request, reply) => {
    const body = parseOrThrow(linkGroupCreateSchema, request.body ?? {});
    const id = randomUUID();
    const now = nowIso();
    await db
      .prepare(
        `INSERT INTO link_groups (id, name, sort_order, created_at, updated_at) VALUES (@id, @name, @sort_order, @created_at, @updated_at)`,
      )
      .run({ id, name: body.name, sort_order: body.sort_order ?? 0, created_at: now, updated_at: now });
    const row = await db.prepare<LinkGroupRow>('SELECT * FROM link_groups WHERE id = ?').get(id);
    return reply.code(201).send({ data: mapLinkGroup(row!) });
  });

  app.put('/api/link-groups/reorder', async (request) => {
    const body = parseOrThrow(linkGroupReorderSchema, request.body ?? {});
    await withTransaction(db, async (tx) => {
      const existsStmt = tx.prepare('SELECT 1 FROM link_groups WHERE id = ?');
      for (const id of body.ids) {
        if ((await existsStmt.get(id)) === undefined) throw AppError.badRequest(`分组不存在: ${id}`);
      }
      const update = tx.prepare('UPDATE link_groups SET sort_order = ?, updated_at = ? WHERE id = ?');
      const now = nowIso();
      for (let index = 0; index < body.ids.length; index += 1) {
        await update.run(index, now, body.ids[index]!);
      }
    });
    return { data: (await listGroups()).map(mapLinkGroup) };
  });

  app.patch('/api/link-groups/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(linkGroupUpdateSchema, request.body ?? {});
    const existing = await db.prepare<LinkGroupRow>('SELECT * FROM link_groups WHERE id = ?').get(id);
    if (!existing) throw AppError.notFound('分组');
    if (body.name === undefined && body.sort_order === undefined) return { data: mapLinkGroup(existing) };
    await db
      .prepare('UPDATE link_groups SET name = @name, sort_order = @sort_order, updated_at = @updated_at WHERE id = @id')
      .run({
        id,
        name: body.name ?? existing.name,
        sort_order: body.sort_order ?? existing.sort_order,
        updated_at: nowIso(),
      });
    const row = await db.prepare<LinkGroupRow>('SELECT * FROM link_groups WHERE id = ?').get(id);
    return { data: mapLinkGroup(row!) };
  });

  app.delete('/api/link-groups/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = await db.prepare('DELETE FROM link_groups WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('分组');
    return reply.code(204).send();
  });

  app.get('/api/links', async (request) => {
    const query = parseOrThrow(linkListQuerySchema, request.query);
    const where: string[] = [];
    const params: Record<string, string | number | null> = {};
    if (query.group_id !== undefined) {
      if (query.group_id === '') {
        where.push('group_id IS NULL');
      } else {
        where.push('group_id = @group_id');
        params.group_id = query.group_id;
      }
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const countStmt = db.prepare<{ total: number }>(`SELECT COUNT(*) AS total FROM links${whereSql}`);
    const total = Object.keys(params).length ? await countStmt.get(params) : await countStmt.get();
    const rows = await db
      .prepare<LinkRow>(
        `SELECT * FROM links${whereSql} ORDER BY sort_order ASC, created_at ASC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: query.limit, offset: query.offset });
    return { data: rows.map(mapLink), meta: { total: total?.total ?? 0 } };
  });

  app.post('/api/links', async (request, reply) => {
    const body = parseOrThrow(linkCreateSchema, request.body ?? {});
    if (body.group_id && !(await groupExists(db, body.group_id))) throw AppError.badRequest('分组不存在');
    const id = randomUUID();
    const now = nowIso();
    await db
      .prepare(
        `INSERT INTO links (id, group_id, title, url, icon, description, sort_order, created_at, updated_at)
         VALUES (@id, @group_id, @title, @url, @icon, @description, @sort_order, @created_at, @updated_at)`,
      )
      .run({
        id,
        group_id: body.group_id ?? null,
        title: body.title,
        url: body.url,
        icon: body.icon ?? '',
        description: body.description ?? '',
        sort_order: body.sort_order ?? 0,
        created_at: now,
        updated_at: now,
      });
    const row = await db.prepare<LinkRow>('SELECT * FROM links WHERE id = ?').get(id);
    return reply.code(201).send({ data: mapLink(row!) });
  });

  app.put('/api/links/reorder', async (request) => {
    const body = parseOrThrow(linkReorderSchema, request.body ?? {});
    await withTransaction(db, async (tx) => {
      const linkExists = tx.prepare('SELECT 1 FROM links WHERE id = ?');
      const now = nowIso();
      for (const item of body.items) {
        if ((await linkExists.get(item.id)) === undefined) throw AppError.badRequest(`链接不存在: ${item.id}`);
        if (item.group_id !== undefined && item.group_id !== null && !(await groupExists(tx, item.group_id))) {
          throw AppError.badRequest(`分组不存在: ${item.group_id}`);
        }
        if (item.group_id === undefined) {
          await tx
            .prepare('UPDATE links SET sort_order = ?, updated_at = ? WHERE id = ?')
            .run(item.sort_order, now, item.id);
        } else {
          await tx
            .prepare('UPDATE links SET group_id = ?, sort_order = ?, updated_at = ? WHERE id = ?')
            .run(item.group_id, item.sort_order, now, item.id);
        }
      }
    });
    const ids = [...new Set(body.items.map((item) => item.id))];
    const placeholders = ids.map(() => '?').join(',');
    const rows = await db
      .prepare<LinkRow>(`SELECT * FROM links WHERE id IN (${placeholders}) ORDER BY sort_order ASC`)
      .all(...ids);
    return { data: rows.map(mapLink) };
  });

  app.patch('/api/links/:id', async (request) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const body = parseOrThrow(linkUpdateSchema, request.body ?? {});
    const existing = await db.prepare<LinkRow>('SELECT * FROM links WHERE id = ?').get(id);
    if (!existing) throw AppError.notFound('链接');
    if (body.group_id !== undefined && body.group_id !== null && !(await groupExists(db, body.group_id))) {
      throw AppError.badRequest('分组不存在');
    }
    const sets: string[] = [];
    const params: Record<string, string | number | null> = { id };
    if (body.group_id !== undefined) {
      sets.push('group_id = @group_id');
      params.group_id = body.group_id;
    }
    if (body.title !== undefined) {
      sets.push('title = @title');
      params.title = body.title;
    }
    if (body.url !== undefined) {
      sets.push('url = @url');
      params.url = body.url;
    }
    if (body.icon !== undefined) {
      sets.push('icon = @icon');
      params.icon = body.icon;
    }
    if (body.description !== undefined) {
      sets.push('description = @description');
      params.description = body.description;
    }
    if (body.sort_order !== undefined) {
      sets.push('sort_order = @sort_order');
      params.sort_order = body.sort_order;
    }
    if (sets.length === 0) return { data: mapLink(existing) };
    sets.push('updated_at = @updated_at');
    params.updated_at = nowIso();
    await db.prepare(`UPDATE links SET ${sets.join(', ')} WHERE id = @id`).run(params);
    const row = await db.prepare<LinkRow>('SELECT * FROM links WHERE id = ?').get(id);
    return { data: mapLink(row!) };
  });

  app.delete('/api/links/:id', async (request, reply) => {
    const { id } = parseOrThrow(idParamSchema, request.params);
    const result = await db.prepare('DELETE FROM links WHERE id = ?').run(id);
    if (result.changes === 0) throw AppError.notFound('链接');
    return reply.code(204).send();
  });
}
