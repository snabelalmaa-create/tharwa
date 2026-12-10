import type { Env } from "./env";

export type Action = "view" | "add" | "edit" | "approve" | "print";

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
  perms: Set<string>; // "section:action"
  scopeRestricted: boolean;
  scopes: Set<number>;
  requiresTotp: boolean;
  totpEnabled: boolean;
  mustChangePin: boolean;
  /** full = دخول كامل؛ pin_change / totp_setup = يجب إكمال خطوة قبل أي عمل */
  stage: "full" | "pin_change" | "totp_setup";
  sessionId: string;
}

export interface Ctx {
  env: Env;
  ip: string;
  ua: string;
  user: AuthUser | null;
}
