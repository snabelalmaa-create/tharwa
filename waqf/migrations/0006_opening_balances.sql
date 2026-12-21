-- الأرصدة السابقة للمستأجرين (الرصيد الافتتاحي عند بدء استخدام النظام)
-- ترحيل إضافي آمن: عمود جديد وفهرس فقط، دون تعديل أو حذف أي بيانات قائمة.
--
-- الرصيد السابق دفعة من نوع 'other' على العقد بعلامة is_opening = 1.
-- محاسبياً: مدين ذمم المستأجرين / دائن 3101 الأرصدة الافتتاحية – وليس إيراداً جديداً،
-- حتى لا يتكرر إيراد سُجّل في الدفاتر السابقة.
ALTER TABLE charges ADD COLUMN is_opening INTEGER NOT NULL DEFAULT 0 CHECK (is_opening IN (0,1));

-- رصيد سابق واحد قائم لكل عقد (يمنع التكرار)؛ التعديل يُلغي القديم وينشئ البديل في معاملة واحدة
CREATE UNIQUE INDEX uq_charges_opening ON charges(contract_id) WHERE is_opening = 1 AND status = 'open';
