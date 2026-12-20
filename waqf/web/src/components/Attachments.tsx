import { useRef, useState } from 'react';
import { api } from '../api';
import { compressImage } from '../compress';
import { useApp } from '../app-context';
import { fmtDateTime, fmtNum } from '../format';
import { Button, Card, Confirm, Empty, useToast } from './ui';
import { Icon } from './Icon';

/** مرفقات عامة لأي كيان (صور + PDF) مع حذف منطقي. */
export function Attachments({ entity, entityId, files, canUpload, onChange, title = 'المرفقات' }: { entity: string; entityId: string; files: any[]; canUpload: boolean; onChange: () => void; title?: string }) {
  const { can } = useApp();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState<any>(null);
  const [lightbox, setLightbox] = useState<string | null>(null);
  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    try {
      for (const original of Array.from(list)) {
        const file = await compressImage(original);
        if (file.size > 5 * 1024 * 1024) throw new Error(`الملف ${original.name} أكبر من 5 ميجابايت`);
        const fd = new FormData();
        fd.append('file', file); fd.append('entity', entity); fd.append('entity_id', entityId);
        fd.append('category', file.type.startsWith('image/') ? 'photo' : 'document');
        await api.upload('/files', fd);
      }
      toast('تم رفع الملفات'); onChange();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); if (input.current) input.current.value = ''; }
  }
  return (
    <Card title={title} actions={canUpload && <>
      <input ref={input} type="file" hidden multiple accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => upload(e.target.files)} />
      <Button variant="primary" icon="upload" loading={busy} onClick={() => input.current?.click()}>رفع ملفات</Button>
    </>}>
      {!files.length ? <Empty icon="file" title="لا توجد مرفقات" /> : (
        <div className="gallery">
          {files.map((f) => (
            <div key={f.id} className="thumb">
              {f.mime_type.startsWith('image/')
                ? <img src={`/api/files/${f.id}`} alt={f.filename} loading="lazy" onClick={() => setLightbox(`/api/files/${f.id}`)} />
                : <a href={`/api/files/${f.id}`} target="_blank" rel="noreferrer" style={{ display: 'grid', placeItems: 'center', aspectRatio: '4/3', color: 'var(--muted)' }}><Icon name="file" size={40} /></a>}
              <div className="meta"><span title={`${f.filename} · ${fmtNum(f.size_bytes / 1024)} KB · ${fmtDateTime(f.uploaded_at)}`}>{f.filename}</span>
                {can('files.delete') && <button className="icon-btn" title="حذف" onClick={() => setDel(f)}><Icon name="trash" size={15} /></button>}
              </div>
            </div>
          ))}
        </div>
      )}
      {del && <Confirm danger title="حذف الملف" confirmLabel="حذف" message={`إخفاء «${del.filename}» مع الاحتفاظ به في السجل.`} onClose={() => setDel(null)} onConfirm={async () => { await api.del(`/files/${del.id}`); toast('تم الحذف'); onChange(); }} />}
      {lightbox && <div className="lightbox" onClick={() => setLightbox(null)}><img src={lightbox} alt="" /></div>}
    </Card>
  );
}
