import "server-only";

import { getMyAccess, getSessionUser } from "@/lib/auth/session";

type ServerClient = Awaited<ReturnType<typeof getSessionUser>>["supabase"];

export type StaffContext = {
  supabase: ServerClient;
  userId: string;
  email: string | null;
  role: "admin" | "employee";
  isAdmin: boolean;
};

/**
 * Server-side check for pages and actions open to every approved staff member
 * (admins and employees), e.g. creating an application from the dashboard.
 * Returns null for signed-out, unapproved or inactive users (fail closed).
 * Admin-only work must still use getAdminContext() / is_active_approved_admin(),
 * and the database re-checks everything (RLS, staff_create_application).
 */
export async function getStaffContext(): Promise<StaffContext | null> {
  const [{ supabase, user }, access] = await Promise.all([getSessionUser(), getMyAccess()]);
  if (!user || !access || access.approved !== true || access.is_active !== true) return null;
  if (access.role !== "admin" && access.role !== "employee") return null;
  return {
    supabase,
    userId: user.id,
    email: user.email ?? null,
    role: access.role,
    isAdmin: access.role === "admin",
  };
}
