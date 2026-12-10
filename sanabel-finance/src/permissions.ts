import type { Action, AuthUser } from "./context";
import { AppError } from "./errors";

export function can(user: AuthUser, section: string, action: Action): boolean {
  return user.perms.has(`${section}:${action}`);
}

export function requirePerm(user: AuthUser | null, section: string, action: Action): AuthUser {
  if (!user) throw new AppError(401, "unauthenticated", "يلزم تسجيل الدخول");
  if (user.stage !== "full") throw new AppError(403, "stage_incomplete", "أكمل تغيير الرقم السري أو تفعيل التحقق الثنائي أولاً");
  if (!can(user, section, action)) throw new AppError(403, "forbidden", "لا تملك صلاحية لهذه العملية");
  return user;
}

/** المستخدم المقيّد يرى حساباته المحددة فقط. */
export function canSeeAccount(user: AuthUser, accountId: number): boolean {
  return !user.scopeRestricted || user.scopes.has(accountId);
}
