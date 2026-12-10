"use strict";
// واجهة خفيفة بلا مكتبات. كل المبالغ تصل من الخادم بالهللة وتُعرض بأرقام إنجليزية.
const $app = document.getElementById("app");
const $who = document.getElementById("who");

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) el.setAttribute(k, v);
  }
  for (const k of kids.flat()) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}

async function api(path, body) {
  const opts = { method: body === undefined ? "GET" : "POST", headers: { "x-sf-csrf": "1" }, credentials: "same-origin" };
  if (body !== undefined) { opts.headers["content-type"] = "application/json"; opts.body = JSON.stringify(body); }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({ ok: false, error: { message: "استجابة غير متوقعة" } }));
  if (!res.ok) { const e = new Error(data.error?.message || "خطأ"); e.code = data.error?.code; e.status = res.status; throw e; }
  return data;
}

function fmt(hal) {
  if (hal === null || hal === undefined) return null;
  const neg = hal < 0, a = Math.abs(hal);
  const whole = Math.trunc(a / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + whole + "." + String(a % 100).padStart(2, "0");
}

/** تحويل نصي دقيق من ريال إلى هللة (بدون كسور عشرية). */
function toHalalas(s) {
  const m = /^(-)?(\d{1,13})(?:\.(\d{1,2}))?$/.exec(String(s).trim().replace(/,/g, ""));
  if (!m) return null;
  const v = Number(m[2]) * 100 + Number((m[3] || "").padEnd(2, "0"));
  return m[1] ? -v : v;
}

function form(title, fields, submitText, onSubmit) {
  const err = h("div", { class: "err" });
  const inputs = {};
  const f = h("form", { class: "card narrow" }, h("h2", {}, title));
  for (const fl of fields) {
    inputs[fl.name] = h("input", { name: fl.name, type: fl.type || "text", inputmode: fl.inputmode, autocomplete: fl.autocomplete || "off", required: fl.optional ? undefined : "" });
    f.append(h("label", {}, fl.label), inputs[fl.name]);
  }
  f.append(h("div", { style: "margin-top:12px" }, h("button", { type: "submit" }, submitText)), err);
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault(); err.textContent = "";
    const vals = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value]));
    try { await onSubmit(vals, err); } catch (e) { err.textContent = e.message; }
  });
  return f;
}

/** التواريخ والأرقام تُعرض من اليسار لليمين داخل النص العربي */
const ltr = (x) => h("bdi", { dir: "ltr" }, x);

function render(...nodes) { $app.replaceChildren(...nodes); }

async function boot() {
  const health = await api("/api/health");
  if (!health.initialized) return showBootstrap();
  try {
    const me = await api("/api/auth/me");
    return route(me.user);
  } catch { return showLogin(); }
}

function showBootstrap() {
  $who.replaceChildren();
  render(form("التهيئة الأولى — إنشاء مدير النظام", [
    { name: "setup_code", label: "رمز التهيئة (من إعدادات الأسرار)", type: "password" },
    { name: "username", label: "اسم المستخدم (إنجليزي)" },
    { name: "display_name", label: "الاسم الظاهر" },
    { name: "pin", label: "الرقم السري (6–12 رقماً)", type: "password", inputmode: "numeric" },
  ], "إنشاء", async (v) => { await api("/api/setup/bootstrap", v); showLogin(); }));
}

function showLogin(needTotp = false, saved = {}) {
  $who.replaceChildren();
  const fields = [
    { name: "username", label: "اسم المستخدم", autocomplete: "username" },
    { name: "pin", label: "الرقم السري", type: "password", inputmode: "numeric", autocomplete: "current-password" },
  ];
  if (needTotp) fields.push({ name: "totp", label: "رمز التحقق من تطبيق المصادقة", inputmode: "numeric" });
  const f = form("تسجيل الدخول", fields, "دخول", async (v) => {
    try { await api("/api/auth/login", v); boot(); }
    catch (e) { if (e.code === "totp_required") return showLogin(true, v); throw e; }
  });
  for (const [k, val] of Object.entries(saved)) { const i = f.querySelector(`[name=${k}]`); if (i) i.value = val; }
  render(f);
}

function route(user) {
  $who.replaceChildren(user.display_name + " ",
    h("button", { onclick: () => showPinChange(true) }, "تغيير رقمي السري"), " ",
    h("button", { onclick: async () => { await api("/api/auth/logout", {}); boot(); } }, "خروج"));
  if (user.stage === "pin_change") return showPinChange();
  if (user.stage === "totp_setup") return showTotpSetup();
  return showDashboard(user);
}

function showPinChange(voluntary = false) {
  render(form(voluntary ? "تغيير الرقم السري" : "يجب تغيير الرقم السري المؤقت", [
    { name: "current_pin", label: "الرقم الحالي", type: "password", inputmode: "numeric" },
    { name: "new_pin", label: "الرقم الجديد (6–12 رقماً)", type: "password", inputmode: "numeric" },
  ], "حفظ", async (v) => { await api("/api/auth/change-pin", v); boot(); }));
}

async function showTotpSetup() {
  const s = await api("/api/auth/totp/setup", {});
  const f = form("تفعيل التحقق الثنائي (إلزامي لهذا الدور)", [{ name: "code", label: "الرمز من التطبيق", inputmode: "numeric" }], "تفعيل",
    async (v) => { await api("/api/auth/totp/confirm", v); boot(); });
  f.insertBefore(h("p", {}, "أضف هذا المفتاح في تطبيق المصادقة (Google Authenticator أو غيره):", h("br"), h("code", {}, s.secret)), f.children[1]);
  render(f);
}

const GROUPS = [
  ["actual", "أموال فعلية"], ["in_transit", "أموال في الطريق"], ["receivable", "مستحقات"], ["none", "حسابات أخرى"],
];

async function showDashboard(user) {
  const can = (p) => user.permissions.includes(p);
  const [bal, integ, drafts] = await Promise.all([
    api("/api/accounts/balances"),
    can("ledger:view") ? api("/api/ledger/integrity") : null,
    can("ledger:view") ? api("/api/ledger/entries?status=draft") : null,
  ]);
  const nodes = [];
  const incomplete = bal.accounts.filter((a) => !a.complete && a.is_active);
  nodes.push(h("div", { class: "card" },
    h("h2", {}, "الحالة كما في ", ltr(bal.as_of)),
    incomplete.length ? h("p", {}, h("span", { class: "pill incomplete" }, "غير مكتمل"), ` ${incomplete.length} حساب بانتظار رصيد افتتاحي معتمد. الأرقام لا تُعرض حتى يكتمل.`)
      : h("p", {}, h("span", { class: "pill ok" }, "مكتمل"), " كل الأرصدة الافتتاحية معتمدة."),
    integ ? h("p", {}, "توازن الدفتر: ", integ.balanced ? h("span", { class: "pill ok" }, "متوازن") : h("span", { class: "pill bad" }, "غير متوازن — أوقف العمل وراجع")) : "",
    h("p", { class: "muted" }, "لا يوجد ربط مع سمارت أو ذمم أو البنك في هذه المرحلة."),
  ));
  for (const [key, title] of GROUPS) {
    const rows = bal.accounts.filter((a) => a.liquidity === key);
    if (!rows.length) continue;
    nodes.push(h("div", { class: "card" }, h("h2", {}, title), h("table", {},
      h("thead", {}, h("tr", {}, h("th", {}, "الرمز"), h("th", {}, "الحساب"), h("th", {}, "الرصيد (ر.س)"), h("th", {}, "الحالة"))),
      h("tbody", {}, rows.map((a) => h("tr", {},
        h("td", {}, a.code), h("td", {}, a.name_ar, a.custodian_label ? h("span", { class: "muted" }, ` — ${a.custodian_label}`) : ""),
        h("td", { class: "num" }, a.complete ? fmt(a.balance_h) : "—"),
        h("td", {}, !a.is_active ? h("span", { class: "pill" }, "موقوف") : a.complete ? h("span", { class: "pill ok" }, "مكتمل") : h("span", { class: "pill incomplete" }, "غير مكتمل")),
      ))),
    )));
  }
  if (can("opening:add") && incomplete.length) nodes.push(openingForm(incomplete));
  if (drafts && drafts.entries.length) nodes.push(draftsCard(drafts.entries, can("ledger:approve"), user));
  if (can("users:view")) nodes.push(await usersCard(user, can("users:add"), can("users:edit")));
  render(...nodes);
}

function openingForm(accounts) {
  const sel = h("select", {}, accounts.map((a) => h("option", { value: a.id }, `${a.code} — ${a.name_ar}`)));
  const amt = h("input", { inputmode: "decimal", placeholder: "0.00" });
  const err = h("div", { class: "err" });
  return h("div", { class: "card" }, h("h2", {}, "إدخال رصيد افتتاحي (كما في ", ltr("2026-12-01"), ")"),
    h("p", { class: "muted" }, "يُنشأ كمسودة ويعتمدها مستخدم آخر. المبلغ بالريال حتى منزلتين."),
    h("div", { class: "row" }, h("div", {}, h("label", {}, "الحساب"), sel), h("div", {}, h("label", {}, "المبلغ"), amt),
      h("div", {}, h("button", { onclick: async () => {
        err.textContent = "";
        const v = toHalalas(amt.value);
        if (v === null) { err.textContent = "صيغة المبلغ غير صحيحة"; return; }
        try {
          if (v === 0) await api("/api/opening/confirm-zero", { account_id: Number(sel.value), note: "تأكيد رصيد صفر" });
          else await api("/api/opening", { account_id: Number(sel.value), amount_h: v });
          boot();
        } catch (e) { err.textContent = e.message; }
      } }, "حفظ كمسودة"))),
    err);
}

function draftsCard(entries, canApprove, user) {
  const err = h("div", { class: "err" });
  return h("div", { class: "card" }, h("h2", {}, "قيود بانتظار الاعتماد"), h("table", {},
    h("thead", {}, h("tr", {}, h("th", {}, "المرجع"), h("th", {}, "التاريخ"), h("th", {}, "البيان"), h("th", {}, "المبلغ"), h("th", {}, ""))),
    h("tbody", {}, entries.map((e) => h("tr", {},
      h("td", {}, e.ref_no), h("td", {}, ltr(e.op_date)), h("td", {}, e.memo || e.type), h("td", { class: "num" }, fmt(e.total_h)),
      h("td", {}, canApprove && e.created_by !== user.id ? h("button", { onclick: async () => {
        try { await api(`/api/ledger/entries/${e.id}/approve`, {}); boot(); } catch (x) { err.textContent = x.message; }
      } }, "اعتماد") : h("span", { class: "muted" }, "بانتظار معتمد آخر")),
    )))), err);
}

const ROLES = {
  admin: "مدير النظام", manager: "المدير", accountant: "المحاسب",
  cashbox: "أمين الصندوق (يرى الصندوق فقط)", custody: "صاحب العهدة (يرى العهدة فقط)", viewer: "مطّلع",
};
const ROLE_SCOPE = { cashbox: [1101], custody: [1102] };

async function usersCard(me, canAdd, canEdit) {
  const { users } = await api("/api/users");
  const err = h("div", { class: "err" });
  const msg = h("div", { class: "muted" });
  const act = async (fn) => { err.textContent = ""; try { await fn(); boot(); } catch (e) { err.textContent = e.message; } };
  const rows = users.map((u) => h("tr", {},
    h("td", {}, u.display_name), h("td", {}, ltr(u.username)),
    h("td", {}, u.roles.map((r) => ROLES[r] || r).join("، ")),
    h("td", {}, u.is_active ? (u.must_change_pin ? h("span", { class: "pill incomplete" }, "بانتظار تغيير الرقم") : h("span", { class: "pill ok" }, "نشط")) : h("span", { class: "pill bad" }, "موقوف")),
    h("td", {}, canEdit && u.id !== me.id ? [
      h("button", { class: "secondary", onclick: () => {
        const pin = prompt(`رقم سري مؤقت جديد لـ ${u.display_name} (6–12 رقماً):`);
        if (pin) act(() => api(`/api/users/${u.id}/reset-pin`, { pin }));
      } }, "رقم سري جديد"), " ",
      u.is_active
        ? h("button", { class: "secondary", onclick: () => confirm(`إيقاف ${u.display_name}؟`) && act(() => api(`/api/users/${u.id}/disable`, {})) }, "إيقاف")
        : h("button", { class: "secondary", onclick: () => act(() => api(`/api/users/${u.id}/enable`, {})) }, "تفعيل"),
    ] : ""),
  ));
  const card = h("div", { class: "card" }, h("h2", {}, "المستخدمون"),
    h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "الاسم"), h("th", {}, "اسم الدخول"), h("th", {}, "الدور"), h("th", {}, "الحالة"), h("th", {}, ""))), h("tbody", {}, rows)));
  if (canAdd) {
    const f = { username: h("input", {}), display_name: h("input", {}), pin: h("input", { type: "password", inputmode: "numeric" }),
      role: h("select", {}, Object.entries(ROLES).map(([k, v]) => h("option", { value: k }, v))) };
    card.append(h("h2", { style: "margin-top:16px" }, "إضافة مستخدم"),
      h("div", { class: "row" },
        h("div", {}, h("label", {}, "الاسم"), f.display_name),
        h("div", {}, h("label", {}, "اسم الدخول (إنجليزي)"), f.username),
        h("div", {}, h("label", {}, "رقم سري مؤقت"), f.pin),
        h("div", {}, h("label", {}, "الدور"), f.role),
        h("div", {}, h("button", { onclick: () => act(() => api("/api/users", {
          username: f.username.value, display_name: f.display_name.value, pin: f.pin.value,
          roles: [f.role.value], scope_account_ids: ROLE_SCOPE[f.role.value] || [],
        })) }, "إضافة"))),
      h("p", { class: "muted" }, "يغيّر المستخدم الرقم المؤقت بنفسه عند أول دخول."));
  }
  card.append(msg, err);
  return card;
}

boot().catch((e) => render(h("div", { class: "card" }, "تعذر التحميل: ", e.message)));
