export default function Footer() {
  return (
    <footer className="mt-12 border-t border-[#E2E8F0] bg-white">
      <div className="mx-auto flex max-w-5xl flex-col gap-2 px-4 py-6 text-xs text-[#94A3B8]">
        <div>© 2026 GEO 诊断 · 生成式引擎优化服务</div>
        <div>
          live 模式记录所选 AI 引擎的本次实际回答；单轮文本观察不等于稳定基线。
          mock 仅用于开发演示并明确标合成，不用于 GEO 验收。
        </div>
        <div>
          联系方式以你提交诊断时填写的手机号为准，我们会据此与你联系。
        </div>
      </div>
    </footer>
  );
}
