import { ReactNode } from "react";

export interface BadgeProps {
  tone?: "positive" | "warning" | "negative" | "neutral" | "brand";
  children: ReactNode;
}

const TONE: Record<string, { bg: string; color: string }> = {
  positive: {
    bg: "color-mix(in srgb, var(--semantic-positive) 14%, white)",
    color: "var(--semantic-positive)",
  },
  warning: {
    bg: "color-mix(in srgb, var(--semantic-warning) 14%, white)",
    color: "var(--semantic-warning)",
  },
  negative: {
    bg: "color-mix(in srgb, var(--semantic-negative) 14%, white)",
    color: "var(--semantic-negative)",
  },
  neutral: {
    bg: "color-mix(in srgb, var(--semantic-neutral) 14%, white)",
    color: "var(--semantic-neutral)",
  },
  brand: {
    bg: "color-mix(in srgb, var(--brand-primary) 14%, white)",
    color: "var(--brand-primary)",
  },
};

export default function Badge({ tone = "neutral", children }: BadgeProps) {
  const t = TONE[tone];
  return (
    <span
      className="inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-medium"
      style={{ backgroundColor: t.bg, color: t.color }}
    >
      {children}
    </span>
  );
}
