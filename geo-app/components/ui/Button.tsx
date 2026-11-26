import { ButtonHTMLAttributes } from "react";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "ghost" | "accent";
  loading?: boolean;
}

const VARIANT: Record<string, string> = {
  primary: "bg-[#2563EB] text-white hover:bg-[#1D4ED8] disabled:opacity-50",
  accent: "bg-[#06B6D4] text-white hover:bg-[#0891B2] disabled:opacity-50",
  ghost:
    "border border-[#E2E8F0] bg-transparent text-[#0F172A] hover:bg-slate-50 disabled:opacity-50",
};

function Spinner() {
  return (
    <svg
      className="mr-2 h-4 w-4 animate-spin"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V4a4 4 0 00-4 4h4a4 4 0 014 4h4a4 4 0 00-4-4z"
      />
    </svg>
  );
}

export default function Button({
  variant = "primary",
  loading = false,
  children,
  disabled,
  className = "",
  type = "button",
  ...rest
}: ButtonProps) {
  const isDisabled = disabled || loading;
  return (
    <button
      type={type}
      disabled={isDisabled}
      className={`inline-flex items-center justify-center rounded-none px-4 py-2 text-sm font-medium transition-colors ${VARIANT[variant]} ${className}`}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}
