const enc = new TextEncoder();

export function bytesToB64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64ToBytes(b64: string): Uint8Array {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(norm + "===".slice((norm.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function randomToken(n = 32): string {
  return bytesToB64url(randomBytes(n));
}

export async function sha256Hex(s: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s))));
}

/** مقارنة بزمن ثابت. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

async function hmac(hash: "SHA-1" | "SHA-256", key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/**
 * اشتقاق الرقم السري: HMAC-SHA256(pepper, pin) ثم PBKDF2-SHA256.
 * الخطة المجانية تسمح بـ 10ms معالجة لكل طلب، لذا الدورات 10,000 (~2ms).
 * الحماية الأساسية هي الفلفل السري (Workers Secrets، خارج قاعدة البيانات):
 * من يحصل على القاعدة وحدها لا يستطيع تخمين أي رقم سري. والتخمين عبر الإنترنت
 * يوقفه قفل الحساب بعد 5 محاولات. عدد الدورات محفوظ لكل مستخدم ويمكن رفعه لاحقاً.
 */
export const PIN_ITERATIONS = 10_000;

export async function hashPin(pin: string, pepper: string, saltB64: string, iterations: number): Promise<string> {
  const peppered = await hmac("SHA-256", enc.encode(pepper), enc.encode(pin));
  const base = await crypto.subtle.importKey("raw", peppered, "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: b64ToBytes(saltB64), iterations },
    base,
    256,
  );
  return bytesToB64url(new Uint8Array(bits));
}

// ===================== AES-GCM لأسرار TOTP =====================
async function aesKey(keyB64: string): Promise<CryptoKey> {
  const raw = b64ToBytes(keyB64);
  if (raw.length !== 32) throw new Error("TOTP_KEY must be 32 bytes (base64)");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(plain: Uint8Array, keyB64: string, aad: string): Promise<string> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, await aesKey(keyB64), plain);
  return `v1.${bytesToB64url(iv)}.${bytesToB64url(new Uint8Array(ct))}`;
}

export async function decryptSecret(blob: string, keyB64: string, aad: string): Promise<Uint8Array> {
  const [v, ivB, ctB] = blob.split(".");
  if (v !== "v1" || !ivB || !ctB) throw new Error("bad secret blob");
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(ivB), additionalData: enc.encode(aad) },
    await aesKey(keyB64),
    b64ToBytes(ctB),
  );
  return new Uint8Array(pt);
}

// ===================== TOTP (RFC 6238) =====================
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Uint8Array {
  const clean = s.toUpperCase().replace(/=+$/, "").replace(/\s/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error("bad base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export async function totpAt(secret: Uint8Array, step: number): Promise<string> {
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(step));
  const h = await hmac("SHA-1", secret, msg);
  const off = h[h.length - 1]! & 0x0f;
  const code = (((h[off]! & 0x7f) << 24) | (h[off + 1]! << 16) | (h[off + 2]! << 8) | h[off + 3]!) % 1_000_000;
  return code.toString().padStart(6, "0");
}

/** يعيد الخطوة الزمنية المطابقة (±1) أو null. */
export async function verifyTotp(secret: Uint8Array, code: string, nowMs = Date.now()): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(nowMs / 30_000);
  for (const s of [step, step - 1, step + 1]) {
    if (timingSafeEqualStr(await totpAt(secret, s), code)) return s;
  }
  return null;
}
