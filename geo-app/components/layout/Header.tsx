export default function Header() {
  return (
    <header className="sticky top-0 z-10 border-b border-[#E2E8F0] bg-white">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center bg-[#3B82F6] font-bold text-white">
            G
          </div>
          <span className="text-sm font-semibold text-[#0F172A]">
            GEO 诊断
          </span>
        </div>
        <nav className="flex items-center gap-5 text-sm">
          <a href="/" className="text-[#475569] hover:text-[#0F172A]">
            免费诊断
          </a>
          <a href="#service" className="text-[#475569] hover:text-[#0F172A]">
            服务介绍
          </a>
        </nav>
      </div>
    </header>
  );
}
