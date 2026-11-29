import type { Metadata } from "next";
import "./globals.css";
import { SiteFooter } from "@/components/SiteFooter";

export const metadata: Metadata = {
  title: "geo-dx · AI 可见度诊断",
  description:
    "只用各家 AI 平台的直连 API，测「客户问 AI 时，它会不会提到你」——报告含提及率与 95% 置信区间、一致性校验、逐条回答原文。",
};

export default function RootLayout({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <html lang="zh-CN">
      <body>
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
