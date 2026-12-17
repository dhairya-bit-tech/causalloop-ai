interface BadgeProps {
  tone: "green" | "red" | "amber" | "blue" | "slate";
  children: React.ReactNode;
}

const TONE_MAP = {
  green: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
  red: "bg-red-500/10 text-red-400 border-red-500/30",
  amber: "bg-amber-500/10 text-amber-400 border-amber-500/30",
  blue: "bg-blue-500/10 text-blue-400 border-blue-500/30",
  slate: "bg-slate-500/10 text-slate-300 border-slate-500/30",
};

export function StatusBadge({ tone, children }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium ${TONE_MAP[tone]}`}
    >
      {children}
    </span>
  );
}

export function severityTone(severity: string): BadgeProps["tone"] {
  if (severity === "critical" || severity === "high") return "red";
  if (severity === "medium") return "amber";
  return "blue";
}

export function statusTone(status: string): BadgeProps["tone"] {
  if (status === "resolved" || status === "validated" || status === "passed" || status === "verified_fix")
    return "green";
  if (status === "reproduced" || status === "open" || status === "failed" || status === "failed_validation")
    return "red";
  if (status === "investigating" || status === "inconclusive" || status === "candidate")
    return "amber";
  return "blue";
}
