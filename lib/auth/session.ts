import "server-only";

import { cache } from "react";

import { createClient } from "@/lib/supabase/server";

/**
 * The signed-in user for THIS request. Wrapped in React cache() so the
 * dashboard layout and the page share one Supabase client and one
 * auth.getUser() round trip instead of repeating them.
 */
export const getSessionUser = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
});

export type MyAccess = { role: string | null; is_active: boolean | null; approved: boolean | null };

/** Role + access flags of the signed-in user (one RPC, cached per request). Null when signed out or on error. */
export const getMyAccess = cache(async (): Promise<MyAccess | null> => {
  const { supabase, user } = await getSessionUser();
  if (!user) return null;
  const { data, error } = await supabase.rpc("get_my_dashboard_access").maybeSingle<MyAccess>();
  if (error) {
    console.error("[auth] access check failed", error.code);
    return null; // fail closed
  }
  return data ?? null;
});
