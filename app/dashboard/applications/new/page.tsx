import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { ApplicationForm } from "@/components/applications/application-form";
import { getStaffContext } from "@/lib/auth/require-staff";
import { getMembershipDurations } from "@/lib/memberships/durations.server";

export const metadata = { title: "New application" };
export const dynamic = "force-dynamic";

/** Dashboard application form: employees get the public options, admins the extra pricing options. */
export default async function NewApplicationPage() {
  const ctx = await getStaffContext();
  if (!ctx) redirect("/dashboard/sea");
  const durations = await getMembershipDurations();

  return (
    <div className="force-light mx-auto flex max-w-5xl flex-col gap-6 font-brand-body text-neutral-900">
      <header className="space-y-2">
        <Link href="/dashboard/applications" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" aria-hidden />
          Applications
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">New application</h1>
        <p className="text-sm text-muted-foreground">
          {ctx.isAdmin
            ? "As an admin you can give additional people their own membership, duration and dates, or price everyone at the additional rate."
            : "Fill in the applicant’s details. The price is calculated from the official price list."}
        </p>
      </header>
      <ApplicationForm mode={ctx.isAdmin ? "admin" : "employee"} durations={durations} />
    </div>
  );
}
