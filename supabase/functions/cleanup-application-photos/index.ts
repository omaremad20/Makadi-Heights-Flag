// Supabase Edge Function (Deno): deletes application photos (daily purge, see
// migration 20261213120100_photo_cleanup_daily_purge.sql).
// Deploy with JWT verification OFF (it authenticates with its own secret):
//   supabase functions deploy cleanup-application-photos --no-verify-jwt
// The shared secret and the live switch live in Vault (photo_cleanup_secret,
// photo_cleanup_live) and are checked through the database, so no function
// secrets are needed. SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided
// by the platform.
import { createClient } from "npm:@supabase/supabase-js@2";

import { PHOTO_BUCKET, runPhotoCleanup, type Candidate, type CleanupDb, type CleanupStorage } from "../_shared/photo-cleanup.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const given = req.headers.get("x-cleanup-secret") ?? "";
  if (given.length < 32 || given.length > 256) {
    return new Response("Unauthorized", { status: 401 });
  }

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // The secret is compared inside the database (Vault), never stored here.
  const { data: authorized, error: authError } = await supabase.rpc("photo_cleanup_authorized", { p_secret: given });
  if (authError) {
    console.error(JSON.stringify({ msg: "photo cleanup auth check failed", code: authError.code }));
    return new Response("Unavailable", { status: 503 });
  }
  if (authorized !== true) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: { kind?: string; dryRun?: boolean } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const kind = body.kind === "manual" ? "manual" : "scheduled";
  // Live deletion needs BOTH the Vault switch and the caller not asking for a dry run.
  const { data: liveFlag } = await supabase.rpc("photo_cleanup_live");
  const live = liveFlag === true && body.dryRun !== true;

  const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
    return data as T;
  };

  const db: CleanupDb = {
    startRun: (dryRun, k) => rpc<number | null>("start_photo_cleanup_run", { p_dry_run: dryRun, p_trigger_kind: k }),
    candidates: (limit) => rpc<Candidate[]>("photo_cleanup_candidates", { p_limit: limit }),
    stillEligible: (photoId) => rpc<boolean>("photo_cleanup_still_eligible", { p_photo_id: photoId }),
    finishItem: (photoId, action, existed) =>
      rpc<string>("finish_photo_cleanup_item", { p_photo_id: photoId, p_action: action, p_object_existed: existed }),
    finishRun: (runId, totals, error, details) =>
      rpc<string>("finish_photo_cleanup_run", {
        p_run_id: runId,
        p_candidates: totals.candidates,
        p_deleted: totals.deleted,
        p_expired: totals.expired,
        p_failed: totals.failed,
        p_error: error,
        p_details: details,
      }),
  };

  // Bound to the photo bucket only. Never reads or deletes anything else.
  const bucket = supabase.storage.from(PHOTO_BUCKET);
  const storage: CleanupStorage = {
    async exists(path) {
      const { data, error } = await bucket.exists(path);
      if (error) throw new Error(`exists: ${error.message}`);
      return Boolean(data);
    },
    async remove(path) {
      const { error } = await bucket.remove([path]);
      if (error) throw new Error(`remove: ${error.message}`);
    },
  };

  try {
    const summary = await runPhotoCleanup({
      db,
      storage,
      dryRun: !live,
      kind,
      log: (msg, extra) => console.log(JSON.stringify({ msg, ...extra })),
    });
    console.log(JSON.stringify({ msg: "photo cleanup finished", ...summary, failures: undefined }));
    return Response.json(summary, { status: summary.status === "failed" ? 500 : 200 });
  } catch (e) {
    console.error(JSON.stringify({ msg: "photo cleanup crashed", error: e instanceof Error ? e.message : String(e) }));
    return Response.json({ status: "failed" }, { status: 500 });
  }
});
