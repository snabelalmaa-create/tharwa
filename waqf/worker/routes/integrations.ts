// حالة التكاملات: تُعرض كما هي فعلياً – لا يُعلن أي تكامل غير منفذ.
import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { storageKind } from '../lib/storage';
import { AI_MODEL } from './assistant';

export const integrations = new Hono<AppEnv>();

export type IntegrationStatus = 'connected' | 'manual' | 'not_connected';

integrations.get('/', async (c) => {
  const ai = !!c.env.AI;
  const r2 = storageKind(c.env) === 'r2';
  const portal = await c.env.DB.prepare('SELECT COUNT(*) AS n, SUM(is_active) AS active FROM tenant_accounts').first<{ n: number; active: number | null }>();
  const list: { key: string; name: string; status: IntegrationStatus; description: string; detail?: string }[] = [
    { key: 'workers_ai', name: 'Workers AI (المساعد الذكي)', status: ai ? 'connected' : 'not_connected',
      description: ai ? `مربوط بنموذج ${AI_MODEL} ضمن الخطة المجانية، مع تحقق آلي من كل رقم في الإجابة.` : 'غير مربوط في هذه البيئة؛ المساعد يعمل بالمطابقة الآلية على نفس بيانات النظام.' },
    { key: 'tenant_portal', name: 'بوابة المستأجر', status: 'connected',
      description: 'مدمجة في النظام نفسه على المسار /portal.', detail: `حسابات مفعلة: ${portal?.active ?? 0} من ${portal?.n ?? 0}` },
    { key: 'storage', name: 'تخزين المرفقات', status: 'connected',
      description: r2 ? 'Cloudflare R2.' : 'داخل قاعدة البيانات D1 (حتى 5 ميجابايت للملف) – دون تكلفة إضافية.' },
    { key: 'ejar', name: 'منصة إيجار', status: 'manual',
      description: 'لا يوجد ربط رسمي بمنصة إيجار. يُسجّل رقم عقد إيجار وحالة توثيقه يدوياً في العقد.' },
    { key: 'bank', name: 'البنوك', status: 'manual',
      description: 'لا يوجد ربط مباشر مع أي بنك. التحويلات تُسجل يدوياً في سندات القبض والصرف.' },
    { key: 'email', name: 'البريد الإلكتروني', status: 'not_connected',
      description: 'غير مفعل. التنبيهات تظهر داخل النظام فقط.' },
    { key: 'whatsapp', name: 'واتساب / الرسائل النصية', status: 'not_connected',
      description: 'غير مفعل. يتطلب حساب مزود رسمي (WhatsApp Business API أو مزود SMS معتمد) وغالباً بتكلفة.' },
    { key: 'zatca', name: 'الفوترة الإلكترونية (هيئة الزكاة والضريبة والجمارك)', status: 'not_connected',
      description: 'غير منفذ. السندات الحالية سندات قبض داخلية وليست فواتير ضريبية إلكترونية.' },
  ];
  return c.json({ integrations: list });
});
