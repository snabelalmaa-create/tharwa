import { Hono } from 'hono';
import type { AppEnv, AppContext } from '../types';
import { can, requirePerm } from '../lib/auth';
import { sha256Hex, uuid } from '../lib/crypto';
import { badRequest, forbidden, notFound } from '../lib/http';
import { auditStmt, nowIso } from '../lib/db';
import { loadObject, maxFileBytes, prepareStore } from '../lib/storage';

const SIGNATURES: { mime: string; test: (b: Uint8Array) => boolean; image: boolean }[] = [
  { mime: 'image/jpeg', image: true, test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', image: true, test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: 'image/webp', image: true, test: (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP' },
  { mime: 'application/pdf', image: false, test: (b) => String.fromCharCode(...b.slice(0, 5)) === '%PDF-' },
];

/** يتحقق من نوع الملف من محتواه الفعلي (وليس من الاسم أو ترويسة المتصفح). */
export function sniff(bytes: Uint8Array): { mime: string; image: boolean } | null {
  const s = SIGNATURES.find((x) => x.test(bytes));
  return s ? { mime: s.mime, image: s.image } : null;
}

const ENTITY_TABLES: Record<string, { table: string; view: string; edit: string }> = {
  unit: { table: 'units', view: 'units.view', edit: 'units.update' },
  property: { table: 'properties', view: 'building.view', edit: 'building.update' },
  tenant: { table: 'tenants', view: 'tenants.view', edit: 'tenants.update' },
  contract: { table: 'contracts', view: 'contracts.view', edit: 'contracts.update' },
  receipt: { table: 'receipts', view: 'collections.view', edit: 'collections.create' },
  expense: { table: 'expenses', view: 'expenses.view', edit: 'expenses.create' },
  maintenance: { table: 'maintenance_requests', view: 'maintenance.view', edit: 'maintenance.update' },
  vendor: { table: 'vendors', view: 'vendors.view', edit: 'vendors.update' },
  governance: { table: 'governance_records', view: 'governance.view', edit: 'governance.update' },
};

export async function readUpload(c: AppContext, opts: { imagesOnly?: boolean } = {}) {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  if (!form || !file || typeof file === 'string') throw badRequest('لم يتم إرفاق ملف');
  if (file.size === 0) throw badRequest('الملف فارغ');
  const max = maxFileBytes(c.env);
  if (file.size > max) throw badRequest(`حجم الملف يتجاوز ${max / 1024 / 1024} ميجابايت`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  if (!kind) throw badRequest('نوع الملف غير مدعوم (المسموح: JPG, PNG, WEBP, PDF)');
  if (opts.imagesOnly && !kind.image) throw badRequest('يجب أن يكون الملف صورة');
  const filename = (file.name || 'file').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 150);
  return { form, bytes, mime: kind.mime, image: kind.image, filename, sha: await sha256Hex(bytes) };
}

export const files = new Hono<AppEnv>();

files.post('/', requirePerm('files.create'), async (c) => {
  const up = await readUpload(c);
  const entity = String(up.form.get('entity') ?? '');
  const entityId = String(up.form.get('entity_id') ?? '');
  const category = up.form.get('category') === 'photo' ? 'photo' : 'document';
  const def = ENTITY_TABLES[entity];
  if (!def) throw badRequest('نوع الكيان غير صحيح');
  if (!can(c, def.edit)) throw forbidden();
  if (category === 'photo' && !up.image) throw badRequest('الصور يجب أن تكون JPG أو PNG أو WEBP');
  if (!(await c.env.DB.prepare(`SELECT 1 FROM ${def.table} WHERE id = ?`).bind(entityId).first())) throw notFound();
  const id = uuid();
  const key = `${entity}/${entityId}/${id}`;
  const store = await prepareStore(c.env, key, up.bytes, up.mime);
  try {
    await c.env.DB.batch([
      ...store.stmts,
      c.env.DB.prepare(
        `INSERT INTO files (id, r2_key, storage, entity, entity_id, category, filename, mime_type, size_bytes, sha256, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, key, store.kind, entity, entityId, category, up.filename, up.mime, up.bytes.byteLength, up.sha, c.get('user').id),
      auditStmt(c, { action: 'upload', entity, entityId, summary: `رفع ملف: ${up.filename}`, after: { file_id: id, category, size: up.bytes.byteLength } }),
    ]);
  } catch (e) {
    await store.rollback(); // لا نترك ملفاً يتيماً
    throw e;
  }
  return c.json({ id }, 201);
});

export function serveObject(body: BodyInit, mime: string, filename: string, image: boolean) {
  return new Response(body, {
    headers: {
      'Content-Type': mime,
      'Content-Disposition': `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

files.get('/:id', requirePerm('files.view'), async (c) => {
  const f = await c.env.DB.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('id')).first<any>();
  if (!f) throw notFound('الملف');
  const def = ENTITY_TABLES[f.entity];
  if (def && !can(c, def.view)) throw forbidden();
  const body = await loadObject(c.env, f.storage, f.r2_key);
  if (!body) throw notFound('الملف');
  return serveObject(body, f.mime_type, f.filename, f.mime_type.startsWith('image/'));
});

/** حذف منطقي: يُخفى الملف ويبقى محفوظاً للاسترجاع والتدقيق. */
files.delete('/:id', requirePerm('files.delete'), async (c) => {
  const id = c.req.param('id');
  const f = await c.env.DB.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL').bind(id).first<any>();
  if (!f) throw notFound('الملف');
  const def = ENTITY_TABLES[f.entity];
  if (!def || !can(c, def.edit)) throw forbidden();
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE files SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL').bind(nowIso(), c.get('user').id, id),
    auditStmt(c, { action: 'delete_file', entity: f.entity, entityId: f.entity_id, summary: `حذف ملف: ${f.filename}`, before: { file_id: id } }),
  ]);
  return c.json({ ok: true });
});
