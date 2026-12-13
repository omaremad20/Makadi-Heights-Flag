"use client";

import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, CalendarClock, LoaderCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { saveDurationsAction } from "@/lib/memberships/actions";
import type { MembershipDuration } from "@/lib/memberships/durations";

/**
 * Admins choose which durations the forms offer and in which order.
 * Hidden durations stay valid for existing applications.
 */
export function DurationsManager({ durations }: { durations: MembershipDuration[] }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState(durations);
  const [isPending, startTransition] = useTransition();

  const move = (index: number, by: -1 | 1) =>
    setItems((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(index + by, 0, item);
      return next;
    });

  const save = () =>
    startTransition(async () => {
      const res = await saveDurationsAction(items.map((d, i) => ({ code: d.code, is_active: d.is_active, sort_order: (i + 1) * 10 })));
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      setItems(res.durations);
      toast.success("Durations saved.");
      setOpen(false);
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (isPending) return;
        setOpen(o);
        if (o) setItems(durations);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <CalendarClock aria-hidden />
          Durations
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Membership durations</DialogTitle>
          <DialogDescription>Choose what the application forms offer, and in which order. Existing applications are not affected.</DialogDescription>
        </DialogHeader>

        <ol className="divide-y rounded-lg border">
          {items.map((d, i) => (
            <li key={d.code} className="flex items-center gap-3 px-3 py-2">
              <Switch
                checked={d.is_active}
                onCheckedChange={(on) => setItems((list) => list.map((x) => (x.code === d.code ? { ...x, is_active: on } : x)))}
                aria-label={`Offer ${d.label}`}
              />
              <span className={d.is_active ? "flex-1 font-medium" : "flex-1 text-muted-foreground"}>
                {d.label}
                {!d.is_active && <span className="ml-2 text-xs">(hidden)</span>}
              </span>
              <Button type="button" variant="ghost" size="icon" className="size-8" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${d.label} up`}>
                <ArrowUp aria-hidden />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                disabled={i === items.length - 1}
                onClick={() => move(i, 1)}
                aria-label={`Move ${d.label} down`}
              >
                <ArrowDown aria-hidden />
              </Button>
            </li>
          ))}
        </ol>

        <DialogFooter>
          <Button variant="outline" disabled={isPending} onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button disabled={isPending || !items.some((d) => d.is_active)} onClick={save}>
            {isPending && <LoaderCircle className="animate-spin" aria-hidden />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
