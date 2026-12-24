"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  Phone,
  Ticket,
  User,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";

export type ScanStatus = "idle" | "loading" | "checked_in" | "already_checked_in" | "not_found" | "configuration_required" | "error";

export interface ScanResultData {
  status: ScanStatus;
  message?: string;
  guest?: {
    name: string;
    mobile_number: string;
    regNum: string;
    category?: string;
    subcategory?: string;
  };
  checkin?: {
    time: string | null;
  } | null;
}

interface ScanResultProps {
  result: ScanResultData;
  onConfirm: () => void;
  onDismiss: () => void;
  isCheckingIn: boolean;
}

const statusConfig: Record<
  Exclude<ScanStatus, "idle" | "loading">,
  { color: string; icon: LucideIcon; title: string }
> = {
  checked_in: {
    color: "emerald",
    icon: CheckCircle2,
    title: "Entry Granted",
  },
  already_checked_in: {
    color: "amber",
    icon: AlertTriangle,
    title: "Already Checked In",
  },
  not_found: {
    color: "red",
    icon: XCircle,
    title: "Invalid Ticket",
  },
  configuration_required: {
    color: "amber",
    icon: AlertTriangle,
    title: "Ticket Setup Required",
  },
  error: {
    color: "red",
    icon: XCircle,
    title: "Scan Failed",
  },
};

function formatCheckinTime(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

export default function ScanResult({
  result,
  onConfirm,
  onDismiss,
  isCheckingIn,
}: ScanResultProps) {
  if (result.status === "idle") return null;

  if (result.status === "loading") {
    return (
      <div className="flex items-center justify-center gap-3 rounded-xl border border-border bg-card p-5 text-muted-foreground" role="status">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span className="font-medium">Checking ticket...</span>
      </div>
    );
  }

  const config = statusConfig[result.status];
  const isSuccess = result.status === "checked_in";
  const Icon = config.icon;
  const iconColor = config.color === "emerald"
    ? "text-emerald-700 dark:text-emerald-300"
    : config.color === "amber"
      ? "text-amber-700 dark:text-amber-300"
      : "text-red-700 dark:text-red-300";
  const accentColor = config.color === "emerald"
    ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50"
    : config.color === "amber"
      ? "border-amber-500 bg-amber-50 dark:bg-amber-950/50"
      : "border-red-500 bg-red-50 dark:bg-red-950/50";
  const checkinTime = formatCheckinTime(result.checkin?.time);

  return (
    <section
      className={`fixed inset-0 z-[100] flex h-[100dvh] w-screen items-center justify-center overflow-y-auto p-4 sm:p-8 ${accentColor}`}
      role="status"
      aria-live="assertive"
      aria-label={`${config.title}${result.message ? `: ${result.message}` : ""}`}
    >
      <div className="flex max-h-full w-full max-w-4xl flex-col items-center justify-center overflow-y-auto py-4 text-center">
        <div className={`mb-5 flex h-24 w-24 shrink-0 items-center justify-center rounded-full bg-white shadow-lg dark:bg-slate-900 sm:mb-8 sm:h-32 sm:w-32 ${iconColor}`}>
          <Icon className="h-14 w-14 sm:h-20 sm:w-20" strokeWidth={2.5} aria-hidden="true" />
        </div>
        <h2 className={`text-4xl font-black tracking-tight sm:text-6xl ${iconColor}`}>
          {config.title}
        </h2>
        {result.message && (
          <p className="mt-3 max-w-3xl text-lg font-semibold sm:mt-5 sm:text-2xl">
            {result.message}
          </p>
        )}

        {result.guest && (
          <div className="mt-6 grid w-full max-w-2xl gap-3 rounded-2xl border border-black/10 bg-white/80 p-4 text-left shadow-sm dark:border-white/10 dark:bg-slate-950/60 sm:mt-8 sm:grid-cols-2 sm:gap-5 sm:p-7">
            <Detail icon={User} label="Attendee" value={result.guest.name} />
            {(result.guest.subcategory || result.guest.category) && (
              <Detail
                icon={Ticket}
                label="Ticket"
                value={result.guest.subcategory || result.guest.category || ""}
              />
            )}
            {result.guest.mobile_number && (
              <Detail icon={Phone} label="Mobile" value={result.guest.mobile_number} />
            )}
            <Detail icon={Ticket} label="Registration ID" value={result.guest.regNum} />
            {checkinTime && <Detail icon={Clock} label="Check-in time" value={checkinTime} />}
          </div>
        )}

        <Button
          onClick={isSuccess || result.status === "already_checked_in" ? onConfirm : onDismiss}
          disabled={isCheckingIn}
          size="lg"
          className="mt-6 min-h-14 w-full max-w-sm text-lg font-bold sm:mt-8"
          variant={isSuccess ? "default" : "outline"}
        >
          {isSuccess || result.status === "already_checked_in" ? "Next Scan" : "Try Again"}
        </Button>
      </div>
    </section>
  );
}

function Detail({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="break-words text-base font-bold sm:text-lg">{value}</p>
      </div>
    </div>
  );
}
