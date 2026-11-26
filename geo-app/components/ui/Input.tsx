import { InputHTMLAttributes, useId } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  /** 字段下方的说明文字，用于口径/成本提示（不要塞进 placeholder） */
  hint?: string;
}

export default function Input({
  label,
  error,
  hint,
  id,
  className = "",
  ...rest
}: InputProps) {
  // 用 useId 生成稳定且合法的 id：不再拿 label 拼（会出现带空格和 * 的 id，
  // 同 label 的两个输入框还会撞 id，导致 htmlFor 指向错乱）
  const autoId = useId();
  const inputId = id ?? autoId;
  return (
    <div className="flex flex-col gap-1">
      {label && (
        <label
          htmlFor={inputId}
          className="text-xs font-medium text-[#475569]"
        >
          {label}
        </label>
      )}
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        className={`rounded-none border px-3 py-2 text-sm text-[#0F172A] outline-none transition-colors placeholder:text-[#94A3B8] focus:border-[#3B82F6] ${
          error ? "border-[#EF4444]" : "border-[#E2E8F0]"
        } ${className}`}
        {...rest}
      />
      {hint && <span className="text-xs text-[#94A3B8]">{hint}</span>}
      {error && <span className="text-xs text-[#EF4444]">{error}</span>}
    </div>
  );
}
