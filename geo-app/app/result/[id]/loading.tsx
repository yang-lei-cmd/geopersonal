import Skeleton from "@/components/ui/Skeleton";

export default function ResultLoading() {
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-10">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-40" />
      </div>
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-32 w-full" />
      <div className="text-sm text-[#94A3B8]">正在加载诊断报告…</div>
    </main>
  );
}
