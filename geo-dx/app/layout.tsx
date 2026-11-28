import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "geo-dx · AI 可见度诊断",
  description:
    "只用各家 AI 平台的直连 API，测「客户问 AI 时，它会不会提到你」——带采样口径、Wilson 区间、交叉校验闸口与逐条证据。",
};

export default function RootLayout({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
