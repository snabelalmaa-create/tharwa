# وقف الراجحي – إدارة العقارات والأصول الوقفية

نظام سحابي لإدارة أملاك الوقف: المبنى والأدوار والوحدات، المستخدمون والصلاحيات، سجل التدقيق، ثم العقود والتحصيل والمحاسبة (مراحل لاحقة).
التصور الهندسي الكامل: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## التقنيات
Cloudflare Workers (Hono) · Cloudflare D1 · Cloudflare R2 · React + Vite · TypeScript

## التشغيل المحلي
```bash
npm install
echo 'SETUP_TOKEN=any-local-secret' > .dev.vars
npm run db:migrate:local
npm run build
npm run dev:api          # http://localhost:8787
# (اختياري للتطوير بالتحديث الفوري) npm run dev:web  → http://localhost:5173
```
افتح الرابط ثم «ابدأ التهيئة الأولى» وأدخل رمز التهيئة لإنشاء مدير النظام.

## الاختبارات
```bash
npm test          # اختبارات تكامل على D1 و R2 حقيقيين محلياً (Miniflare)
npm run typecheck
```

## النشر على Cloudflare (مرة واحدة)
```bash
npx wrangler login
npx wrangler d1 create waqf_db            # انسخ database_id الناتج إلى wrangler.jsonc
npx wrangler r2 bucket create waqf-files
npx wrangler secret put SETUP_TOKEN       # رمز سري طويل للتهيئة الأولى
npm run deploy                            # بناء + ترحيل قاعدة البيانات + نشر
```
بعد إنشاء مدير النظام يمكن حذف الرمز: `npx wrangler secret delete SETUP_TOKEN`.

## النسخ الاحتياطي والاستعادة
- D1 Time Travel: استعادة لأي لحظة خلال آخر 30 يوماً
  `npx wrangler d1 time-travel restore waqf_db --timestamp=<ISO>`
- نسخة كاملة بصيغة SQL: `npx wrangler d1 export waqf_db --remote --output=backup.sql`
- من داخل النظام: الإعدادات ← تنزيل نسخة احتياطية (JSON لبيانات الأعمال).

## ترحيلات قاعدة البيانات
كل تغيير في البنية يكون ملفاً جديداً في `migrations/` (لا تُعدَّل الملفات المطبقة). خذ نسخة `d1 export` قبل أي ترحيل كبير.
