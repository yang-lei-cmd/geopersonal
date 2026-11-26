import { DiagnosisResult, ENGINES } from "@/lib/types";

/** 只有真实候选列表解析才显示位次；live 本轮未测量，不以文本出现冒充第 1 位。 */
export default function RankingTable({ result }: { result: DiagnosisResult }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">
        <thead><tr className="border-b border-[#E2E8F0] text-left text-xs text-[#64748B]">
          <th className="py-2 pr-4 font-medium">引擎</th><th className="py-2 pr-4 font-medium">本轮品牌文本</th><th className="py-2 font-medium">真实推荐位次</th>
        </tr></thead>
        <tbody>{ENGINES.map((e) => {
          const status = result.engineStatus?.[e.id];
          const mention = result.mentionRateByEngine[e.id];
          const rank = result.rankingByEngine[e.id];
          return <tr key={e.id} className="border-b border-[#E2E8F0]">
            <td className="py-2 pr-4 font-medium">{e.name}</td>
            <td className="py-2 pr-4 text-[#475569]">{status === "ok" ? (mention ? "出现" : "未出现") : status === "skipped" ? "未启用" : status === "error" ? "调用失败" : "未知"}</td>
            <td className="py-2 text-[#64748B]">{typeof rank === "number" ? `第 ${rank} 位` : "未测量"}</td>
          </tr>;
        })}</tbody>
      </table>
      <p className="mt-2 text-xs text-[#64748B]">本轮是单轮品牌提示下的文本观察，不是候选推荐排名；官网引用与情感倾向也未测量。</p>
    </div>
  );
}
