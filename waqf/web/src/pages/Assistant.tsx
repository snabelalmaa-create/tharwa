// مساعد وقف الراجحي: أسئلة بالعربية تُجاب من بيانات النظام الفعلية فقط، مع عرض الجداول المصدر لكل إجابة.
import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useFetch } from '../hooks';
import { fmtDateTime } from '../format';
import type { ColType, ReportColumn } from '../../../shared/reports';
import { Button, Card, ErrorBox, Loading, PageHeader } from '../components/ui';
import { Icon } from '../components/Icon';
import { Cell, fmtCell, isNum } from './Reports';

interface Source {
  tool: string; title: string; link?: string;
  summary: { label: string; value: number | string | null; type: ColType }[];
  columns: ReportColumn[]; rows: Record<string, unknown>[]; total_rows: number;
  totals?: Record<string, unknown> | null; params: Record<string, string>;
}
interface Answer { answer: string; mode: 'ai' | 'rules' | 'none'; fallback: string | null; model_text_rejected: boolean; sources: Source[]; generated_at: string }
interface Status { ai_available: boolean; model: string | null; daily_limit: number; used_today: number; tools: { key: string; label: string }[]; suggestions: string[] }
type Msg = { role: 'user'; text: string } | { role: 'assistant'; data: Answer } | { role: 'error'; error: unknown };

const MODE_LABEL: Record<Answer['mode'], string> = { ai: 'صياغة بالذكاء الاصطناعي – أرقام متحقق منها', rules: 'إجابة آلية مباشرة من البيانات', none: 'لم يُحدد المطلوب' };
const FALLBACK: Record<string, string> = {
  unverified_numbers: 'رُفضت صياغة النموذج لاحتوائها أرقاماً غير موجودة في البيانات، وعُرضت الأرقام من التقارير مباشرة.',
  daily_limit: 'بلغت الحد اليومي لاستخدام النموذج؛ الإجابة آلية من البيانات.',
  ai_error: 'تعذر الوصول للنموذج حالياً؛ الإجابة آلية من البيانات.',
  empty_model_answer: 'لم يُرجع النموذج إجابة؛ الإجابة آلية من البيانات.',
};

/** عرض نص الإجابة: **غامق** وأسطر فقط – دون HTML خام. */
function AnswerText({ text }: { text: string }) {
  return (
    <div className="assistant-text">
      {text.split('\n').map((line, i) => (
        <p key={i} className={line.trim() === '' ? 'gap' : line.trim().startsWith('•') ? 'bullet' : ''}>
          {line.split(/(\*\*[^*]+\*\*)/g).map((part, j) => (part.startsWith('**') && part.endsWith('**') ? <b key={j}>{part.slice(2, -2)}</b> : <Fragment key={j}>{part}</Fragment>))}
        </p>
      ))}
    </div>
  );
}

function SourceTable({ s }: { s: Source }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="assistant-source">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button type="button" className="link-btn" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Icon name="table" size={14} /> {s.title} <span className="muted small">({s.total_rows} سجل)</span>
        </button>
        {s.link && <Link className="small" to={s.link}>فتح التقرير الكامل</Link>}
      </div>
      {open && (
        <div className="table-wrap" style={{ marginTop: '.5rem' }}>
          {!s.rows.length ? <p className="muted small">لا توجد سجلات.</p> : (
            <table className="table compact">
              <thead><tr>{s.columns.map((c) => <th key={c.key} className={isNum(c.type) ? 'num' : ''}>{c.label}</th>)}</tr></thead>
              <tbody>{s.rows.map((r, i) => <tr key={i}>{s.columns.map((c) => <td key={c.key} className={isNum(c.type) ? 'num' : ''}><Cell row={r} c={c} /></td>)}</tr>)}</tbody>
              {s.totals && <tfoot><tr>{s.columns.map((c) => <td key={c.key} className={isNum(c.type) ? 'num' : ''}><b>{s.totals![c.key] == null ? '' : fmtCell(s.totals![c.key], c.type)}</b></td>)}</tr></tfoot>}
            </table>
          )}
          {s.total_rows > s.rows.length && <p className="muted small">تظهر أول {s.rows.length} سجلاً من {s.total_rows} – افتح التقرير الكامل للباقي.</p>}
        </div>
      )}
    </div>
  );
}

export function AssistantPage() {
  const st = useFetch<Status>('/assistant/status');
  const hist = useFetch<{ history: { id: number; question: string; mode: string; created_at: string }[] }>('/assistant/history');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs, busy]);

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || busy) return;
    setMsgs((m) => [...m, { role: 'user', text }]);
    setQ('');
    setBusy(true);
    try {
      const data = await api.post<Answer>('/assistant/ask', { question: text });
      setMsgs((m) => [...m, { role: 'assistant', data }]);
    } catch (error) {
      setMsgs((m) => [...m, { role: 'error', error }]);
    } finally {
      setBusy(false);
      st.reload(); hist.reload();
    }
  };

  if (st.loading && !st.data) return <Loading />;
  if (st.error) return <ErrorBox error={st.error} />;
  const s = st.data!;
  return (
    <>
      <PageHeader title={<span className="row"><Icon name="sparkle" />مساعد وقف الراجحي</span>}
        subtitle="اسأل عن الإشغال والتحصيل والمتأخرات والعقود والصيانة والأرصدة. الإجابات من بيانات النظام الفعلية فقط وضمن صلاحياتك، والمساعد للقراءة فقط." />
      <div className="assistant-layout">
        <Card className="assistant-chat" pad={false}>
          <div className="assistant-msgs" aria-live="polite">
            {!msgs.length && (
              <div className="assistant-welcome">
                <p className="muted">جرّب أحد الأسئلة:</p>
                <div className="chips">{s.suggestions.map((x) => <button type="button" key={x} className="chip" onClick={() => ask(x)}>{x}</button>)}</div>
              </div>
            )}
            {msgs.map((m, i) => m.role === 'user' ? (
              <div key={i} className="msg msg-user">{m.text}</div>
            ) : m.role === 'error' ? (
              <div key={i} className="msg msg-bot"><ErrorBox error={m.error} /></div>
            ) : (
              <div key={i} className="msg msg-bot">
                <AnswerText text={m.data.answer} />
                {m.data.fallback && FALLBACK[m.data.fallback] && <div className="alert alert-info small" style={{ marginTop: '.5rem' }}>{FALLBACK[m.data.fallback]}</div>}
                {m.data.sources.map((src, j) => <SourceTable key={j} s={src} />)}
                <div className="msg-meta muted small">{MODE_LABEL[m.data.mode]} · <span className="num">{fmtDateTime(m.data.generated_at)}</span></div>
              </div>
            ))}
            {busy && <div className="msg msg-bot muted">جارٍ البحث في البيانات…</div>}
            <div ref={endRef} />
          </div>
          <form className="assistant-input" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
            <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="اكتب سؤالك… مثل: كم المتأخرات على المحلات؟" maxLength={500} aria-label="سؤالك" disabled={busy} />
            <Button type="submit" variant="primary" icon="send" loading={busy} disabled={!q.trim()}>إرسال</Button>
          </form>
        </Card>
        <div className="assistant-side">
          <Card title="حالة المساعد">
            <dl className="details one">
              <div><dt>النموذج اللغوي</dt><dd>{s.ai_available ? <span className="badge c-green">متصل</span> : <span className="badge c-slate">غير متصل – مطابقة آلية</span>}</dd></div>
              {s.ai_available && <div><dt>الاستخدام اليوم</dt><dd className="num">{s.used_today} / {s.daily_limit}</dd></div>}
            </dl>
            <p className="small muted" style={{ marginTop: '.5rem' }}>كل رقم في الإجابة يُطابق آلياً مع نتائج التقارير؛ وأي رقم غير موجود في البيانات يُرفض.</p>
            <p className="small muted">البيانات المتاحة لك: {s.tools.map((t) => t.label).join('، ')}.</p>
          </Card>
          {!!hist.data?.history.length && (
            <Card title="أسئلتك الأخيرة">
              <ul className="plain-list">
                {hist.data.history.slice(0, 8).map((h) => (
                  <li key={h.id}><button type="button" className="link-btn" onClick={() => ask(h.question)}>{h.question}</button></li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
