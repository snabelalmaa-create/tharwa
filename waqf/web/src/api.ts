// عميل الواجهة البرمجية: كل البيانات تُقرأ وتُحفظ على الخادم.

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: Record<string, string>) {
    super(message);
  }
}

type Listener = () => void;
const unauthListeners = new Set<Listener>();
export const onUnauthorized = (fn: Listener) => {
  unauthListeners.add(fn);
  return () => { unauthListeners.delete(fn); };
};

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Requested-With': 'waqf' };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch('/api' + path, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'تعذر الاتصال بالخادم، تحقق من الاتصال بالإنترنت');
  }
  const ct = res.headers.get('Content-Type') ?? '';
  const data: any = ct.includes('application/json') ? await res.json() : null;
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/login')) unauthListeners.forEach((f) => f());
    throw new ApiError(res.status, data?.error ?? 'حدث خطأ غير متوقع', data?.code, data?.details);
  }
  return data as T;
}

export const api = {
  get: <T = any>(p: string) => request<T>('GET', p),
  post: <T = any>(p: string, b?: unknown) => request<T>('POST', p, b ?? {}),
  put: <T = any>(p: string, b: unknown) => request<T>('PUT', p, b),
  del: <T = any>(p: string) => request<T>('DELETE', p),
  upload: <T = any>(p: string, fd: FormData) => request<T>('POST', p, fd),
};

export function qs(params: Record<string, string | number | undefined | null>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? '?' + str : '';
}

/** تنزيل ملف من الخادم (مثل تصدير CSV) مع ترويسات الحماية، دون كشف أي سر في الواجهة. */
export async function downloadFile(path: string, fallbackName: string) {
  let res: Response;
  try {
    res = await fetch('/api' + path, { headers: { 'X-Requested-With': 'waqf' }, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'تعذر الاتصال بالخادم، تحقق من الاتصال بالإنترنت');
  }
  if (!res.ok) {
    const data: any = (res.headers.get('Content-Type') ?? '').includes('application/json') ? await res.json() : null;
    throw new ApiError(res.status, data?.error ?? 'تعذر التصدير', data?.code);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
