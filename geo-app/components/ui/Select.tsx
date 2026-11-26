import { SelectHTMLAttributes, useId } from "react";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: string;
  error?: string;
  options: SelectOption[];
}

export default function Select({
  label,
  hint,
  error,
  options,
  id,
  className = "",
  ...rest
}: SelectProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  return (
    <div className="flex flex-col gap-1">
      {label && (
        <label
          htmlFor={selectId}
          className="text-xs font-medium text-[#475569]"
        >
          {label}
        </label>
      )}
      <select
        id={selectId}
        aria-invalid={error ? true : undefined}
        className={`rounded-none border bg-white px-3 py-2 text-sm text-[#0F172A] outline-none transition-colors focus:border-[#3B82F6] ${
          error ? "border-[#EF4444]" : "border-[#E2E8F0]"
        } ${className}`}
        {...rest}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {hint && !error && <span className="text-xs text-[#94A3B8]">{hint}</span>}
      {error && <span className="text-xs text-[#EF4444]">{error}</span>}
    </div>
  );
}
