"use client";
import { ownerPreviewRefreshable, ownerPreviewTransportRead } from "./ownerPreviewVerification";
import { dashboardBootstrapReadUrl, dashboardResponseError, ensureDashboardSession, type DashboardSession } from "./dashboardAuthClient";
import catalog from "./dashboardRoleCatalog.json";

export type DashboardRoleAccess = {
  mode: "owner" | "legacy" | "assigned";
  roleId: string | null;
  roleName: string | null;
  version: number;
  permissions: string[];
  canView: boolean;
};
const retiredPages = new Set<string>(["channelquality", ...catalog.retiredPages]);
const codes = new Set(catalog.pages.flatMap(page => page.actions.map(action => page.id + "." + action.id)));
export function validateDashboardRoleAccess(value: unknown): DashboardRoleAccess {
  const v = value as DashboardRoleAccess;
  if (!v || typeof v !== "object" || !["owner", "legacy", "assigned"].includes(v.mode)
    || typeof v.canView !== "boolean" || !Number.isSafeInteger(v.version) || v.version < 0
    || !Array.isArray(v.permissions) || v.permissions.length > 500
    || v.permissions.some(key => typeof key !== "string" || key.length > 160 || !/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(key))
    || (v.mode === "assigned" && (typeof v.roleId !== "string" || !/^[0-9a-f-]{36}$/i.test(v.roleId)))
    || (v.roleName !== null && typeof v.roleName !== "string")) throw Error("角色权限响应不完整，请重新验证。");
  // During a rolling release the server may know newer permissions. Unknown
  // read keys grant nothing locally; role creation/assignment still uses the
  // separate strict catalog validator and the authoritative SQL gateway.
  const permissions = Array.from(new Set(v.permissions.filter(key => codes.has(key))));
  return {...v, permissions, canView: v.canView && (v.mode !== "assigned" || permissions.some(key => key.endsWith(".view") && !retiredPages.has(key.split(".")[0])))};
}
export function dashboardRoleAllows(access: DashboardRoleAccess | null | undefined, page: string, action = "view"): boolean {
  if(page === "collector_control")return !!access && access.canView && (access.mode === "owner" || access.mode === "assigned" && access.permissions.includes(page + ".view") && access.permissions.includes(page + "." + action));
  return !retiredPages.has(page) && !!access && access.canView && (!["success_analysis", "daily_comparison", "channel_status", "payout_attempt_failures", "payout_stage_analysis"].includes(page) || access.mode !== "legacy") && (access.mode !== "assigned"
    || access.permissions.includes(page + ".view") && access.permissions.includes(page + "." + action));
}
export async function readDashboardRoleAccess(session: DashboardSession, signal?: AbortSignal, observeSession?:(current:DashboardSession)=>void): Promise<DashboardRoleAccess> {
  signal?.throwIfAborted();
  let current = await ensureDashboardSession(session);
  const observe = () => {
    signal?.throwIfAborted();
    if (current.user.id !== session.user.id) throw Error("当前登录账号已改变");
    observeSession?.(current);
  };
  observe();
  const base = String(process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/$/, "");
  const url = new URL(base);
  if (url.protocol !== "https:" || url.origin !== base) throw Error("后台地址配置无效");
  const target = dashboardBootstrapReadUrl("role-access") ?? base + "/rest/v1/rpc/dashboard_role_access";
  for (let attempt = 0; ; attempt++) {
    observe();
    const response = await ownerPreviewTransportRead(() => fetch(target, {method: "POST", body: "{}", signal,
      cache: "no-store", redirect: "error", credentials: "omit", headers: {Authorization: `Bearer ${current.access_token}`,
        apikey: String(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || ""), "Content-Type": "application/json"}}), signal);
    signal?.throwIfAborted();
    if (response.ok) {
      const value = await ownerPreviewTransportRead(() => response.json(), signal);
      signal?.throwIfAborted();
      return validateDashboardRoleAccess(value);
    }
    let payload: unknown; try { payload = await ownerPreviewTransportRead(() => response.json(), signal); } catch (cause) {
      if (signal?.aborted) throw cause; payload = null;
    }
    signal?.throwIfAborted();
    const data = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const code = data.code === "42501" && data.message === "application_session_denied" ? "application_session_denied" : data.code;
    const fallback = [401, 403].includes(response.status) ? "角色权限验证未通过，请重新登录或联系管理员。" : "角色权限暂时无法读取，请重试。";
    const error = dashboardResponseError(response.status, {code, message: fallback}, fallback);
    if (attempt === 0 && ownerPreviewRefreshable(error)) {
      current = await ensureDashboardSession(current, true);
      observe();
      continue;
    }
    throw error;
  }
}
