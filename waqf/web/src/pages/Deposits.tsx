// تأمينات العقود: تحصيل ورد وخصم، وسند التأمين للطباعة.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../app-context';
import { useFetch } from '../hooks';
import { fmtDateTime, formatSAR, halalasToInput, parseSAR } from '../format';
import { PAYMENT_METHODS, type PaymentMethod } from '../../../shared/domain';
import { todayRiyadh } from '../../../shared/dates';
import { Button, Card, Empty, ErrorBox, Field, Loading, Modal, MoneyInput, PageHeader, Stat, useToast } from '../components/ui';
import { BrandLogo } from '../components/Layout';
import { Icon } from '../components/Icon';
import { ReasonModal, useSubmit } from './Contracts';
import { PaymentFields } from './Finance';

const KIND: Record<string, { label: string; title: string; cls: string }> = {
  collect: { label: 'تحصيل', title: 'سند قبض تأمين', cls: 'c-green' },
  refund: { label: 'رد', title: 'سند رد تأمين', cls: 'c-blue' },
  forfeit: { label: 'خصم', title: 'إشعار خصم من التأمين', cls: 'c-yellow' },
};

function DepositModal({ contractId, kind, max, onClose, onDone }: { contractId: string; kind: string; max: number; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast();
  const cash = useFetch<{ accounts: any[] }>('/cash-accounts');
  const today = todayRiyadh();
  const [f, setF] = useState({ txn_date: today, amount: halalasToInput(max), method: 'cash', cash_account_id: 'cash_main', reference: '', notes: '' });
  const s = useSubmit(() => {});
  return (
    <Modal title={KIND[kind].title} onClose={onClose} footer={<><Button onClick={onClose}>إلغاء</Button><Button variant="primary" type="submit" form="dep-form" loading={s.busy}>حفظ</Button></>}>
      <form id="dep-form" onSubmit={(e) => {
        e.preventDefault();
        s.run(async () => {
          const amt = parseSAR(f.amount);
          if (!amt) throw new Error('أدخل مبلغاً صحيحاً');
          const r = await api.post('/deposits', { contract_id: contractId, kind, txn_date: f.txn_date, amount_halalas: amt, ...(kind === 'forfeit' ? {} : { method: f.method, cash_account_id: f.cash_account_id }), reference: f.reference, notes: f.notes });
          toast('تم الحفظ وترحيله محاسبياً'); onDone(r.id);
        });
      }}>
        <ErrorBox error={s.err} />
        <p className="small muted" style={{ marginBottom: '.6rem' }}>الحد الأقصى: <b className="num">{formatSAR(max)}</b>. التأمين التزام مستحق للمستأجر ولا يُسجل إيراداً{kind === 'forfeit' ? '، والخصم وحده يُسجل «إيرادات أخرى»' : ''}.</p>
        <div className="form-grid">
          <Field label="المبلغ" error={s.fe.amount_halalas}><MoneyInput value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required /></Field>
          <Field label="التاريخ"><input type="date" className="ltr" value={f.txn_date} max={today} onChange={(e) => setF({ ...f, txn_date: e.target.value })} required /></Field>
          {kind !== 'forfeit' && <PaymentFields f={f} setF={setF} fe={s.fe} accounts={cash.data?.accounts ?? []} />}
          <Field label={kind === 'forfeit' ? 'سبب الخصم (إلزامي)' : 'ملاحظات'} span={kind === 'forfeit' ? 2 : 3}><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} required={kind === 'forfeit'} placeholder={kind === 'forfeit' ? 'أضرار، فواتير غير مسددة…' : ''} /></Field>
        </div>
      </form>
    </Modal>
  );
}

export function DepositsPanel({ contractId }: { contractId: string }) {
  const { can } = useApp();
  const nav = useNavigate();
  const toast = useToast();
  const { data, error, loading, reload } = useFetch<any>(`/deposits/contract/${contractId}`);
  const [modal, setModal] = useState<null | string | { void: any }>(null);
  if (error) return <ErrorBox error={error} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;
  const toCollect = data.contract_deposit_halalas - data.collected_halalas;
  return (
    <>
      <div className="stats stats-4">
        <Stat label="التأمين المتفق عليه" value={<span className="num">{formatSAR(data.contract_deposit_halalas, false)}</span>} hint="ر.س" icon="file" />
        <Stat label="المحصّل" value={<span className="num">{formatSAR(data.collected_halalas, false)}</span>} hint="ر.س" icon="check" tone="green" />
        <Stat label="الرصيد المحتفظ به" value={<span className="num">{formatSAR(data.balance_halalas, false)}</span>} hint="ر.س · مستحق للمستأجر" icon="wallet" tone="blue" />
        <Stat label="لم يُحصّل بعد" value={<span className="num">{formatSAR(toCollect, false)}</span>} hint="ر.س" icon="alert" tone="gray" />
      </div>
      <Card pad={false} actions={can('expenses.create') && <div className="row">
        {toCollect > 0 && <Button variant="primary" icon="plus" onClick={() => setModal('collect')}>تحصيل</Button>}
        {data.balance_halalas > 0 && <Button onClick={() => setModal('refund')}>رد للمستأجر</Button>}
        {data.balance_halalas > 0 && <Button variant="ghost" onClick={() => setModal('forfeit')}>خصم</Button>}
      </div>} title="حركات التأمين">
        {!data.transactions.length ? <Empty icon="wallet" title="لا توجد حركات" /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>السند</th><th>النوع</th><th>التاريخ</th><th>الطريقة</th><th>المبلغ</th><th>ملاحظات</th><th /></tr></thead>
            <tbody>{data.transactions.map((d: any) => (
              <tr key={d.id} style={{ opacity: d.voided_at ? 0.55 : 1 }}>
                <td className="num"><Link to={'/deposits/' + d.id}><b>{d.voucher_number}</b></Link>{d.voided_at && <span className="badge c-slate" style={{ marginInlineStart: 6 }}>ملغي</span>}</td>
                <td><span className={`badge ${KIND[d.kind].cls}`}>{KIND[d.kind].label}</span></td><td className="num">{d.txn_date}</td>
                <td>{d.method ? `${PAYMENT_METHODS[d.method as PaymentMethod]} · ${d.cash_account_name}` : '—'}</td>
                <td className="num">{d.voided_at ? <s>{formatSAR(d.amount_halalas)}</s> : formatSAR(d.amount_halalas)}</td><td className="small">{d.notes ?? ''}</td>
                <td className="row" style={{ justifyContent: 'flex-end' }}>
                  <Button variant="ghost" icon="print" onClick={() => nav('/deposits/' + d.id)}>عرض</Button>
                  {can('expenses.approve') && !d.voided_at && <Button variant="ghost" icon="x" onClick={() => setModal({ void: d })}>إلغاء</Button>}
                </td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {typeof modal === 'string' && <DepositModal contractId={contractId} kind={modal} max={modal === 'collect' ? toCollect : data.balance_halalas} onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal && typeof modal === 'object' && <ReasonModal danger title={`إلغاء السند ${modal.void.voucher_number}`} confirmLabel="إلغاء السند" note="يُعكس القيد ويبقى الرقم محجوزاً."
        onClose={() => setModal(null)} onSubmit={async (reason) => { await api.post(`/deposits/${modal.void.id}/void`, { reason }); toast('تم الإلغاء'); setModal(null); reload(); }} />}
    </>
  );
}

export function DepositVoucherPage() {
  const { id } = useParams();
  const { can, branding, me } = useApp();
  const { data, error, loading } = useFetch<any>(`/deposits/${id}`);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!data) return null;
  const d = data.deposit;
  const k = KIND[d.kind];
  return (
    <div className="receipt-page">
      <PageHeader back={<Link to={'/contracts/' + d.contract_id} className="back-link"><Icon name="back" size={14} />العقد {d.contract_number}</Link>}
        title={<span className="row">{k.title} <span className="num">{d.voucher_number}</span>{d.voided_at && <span className="badge c-red">ملغي</span>}</span>}
        actions={(can('contracts.print') || can('expenses.print')) && <Button variant="primary" icon="print" onClick={() => window.print()}>طباعة / حفظ PDF</Button>} />
      {d.voided_at && <div className="alert alert-error no-print"><div>أُلغي بتاريخ <span className="num">{fmtDateTime(d.voided_at)}</span> بواسطة {d.voided_by_name}. السبب: {d.void_reason}.</div></div>}
      <div className={`receipt-doc ${d.voided_at ? 'voided' : ''}`}>
        <header className="receipt-head">
          <div className="row" style={{ gap: '.8rem' }}><BrandLogo size={56} /><div><h2>{branding?.waqf_name}</h2></div></div>
          <div className="receipt-title"><h1>{k.title}</h1><div>رقم السند: <b className="num">{d.voucher_number}</b></div><div>التاريخ: <b className="num">{d.txn_date}</b></div></div>
        </header>
        <div className="receipt-amount"><span>المبلغ</span><b className="num">{formatSAR(d.amount_halalas)}</b></div>
        <dl className="receipt-body">
          <div><dt>{d.kind === 'collect' ? 'استلمنا من' : d.kind === 'refund' ? 'صُرف إلى' : 'المستأجر'}</dt><dd>{d.tenant_name}{d.tenant_id_number && <span className="muted"> · <span className="num">{d.tenant_id_number}</span></span>}</dd></div>
          <div><dt>مبلغاً وقدره</dt><dd><b>{d.amount_words}</b></dd></div>
          <div><dt>وذلك عن</dt><dd>{d.kind === 'collect' ? 'تأمين مسترد' : d.kind === 'refund' ? 'رد التأمين' : 'خصم من التأمين'} للوحدة رقم <span className="num">{d.unit_number}</span> بموجب العقد رقم <span className="num">{d.contract_number}</span></dd></div>
          {d.method && <div><dt>طريقة الدفع</dt><dd>{PAYMENT_METHODS[d.method as PaymentMethod]}{d.reference && <> · مرجع <span className="num">{d.reference}</span></>} · {d.cash_account_name}</dd></div>}
          {d.notes && <div><dt>{d.kind === 'forfeit' ? 'سبب الخصم' : 'ملاحظات'}</dt><dd>{d.notes}</dd></div>}
        </dl>
        <div className="row small" style={{ justifyContent: 'flex-end' }}><span className="muted">أُصدر بواسطة {d.created_by_name} · <span className="num">{fmtDateTime(d.created_at)}</span></span></div>
        <footer className="receipt-sign"><div><span>المستلم</span><i /></div><div><span>الختم</span><i /></div></footer>
        <div className="receipt-print-meta">طُبع بواسطة {me?.user.full_name} · <span className="num">{fmtDateTime(new Date().toISOString())}</span> · {branding?.system_name}</div>
      </div>
    </div>
  );
}
