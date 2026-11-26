export default function Skeleton({ className = "" }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-none bg-slate-200 ${className}`}
      aria-hidden
    />
  );
}
