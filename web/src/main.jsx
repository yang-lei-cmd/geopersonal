import React from 'react';
import ReactDOM from 'react-dom/client';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import 'antd/dist/reset.css';
import dayjs from 'dayjs';
import 'dayjs/locale/zh-cn';
import App from './App.jsx';

dayjs.locale('zh-cn');

// 防点击劫持兜底：CSP 的 frame-ancestors 只能在响应头里生效，meta 不支持；
// 在拿到自定义域名 + 响应头之前，先用顶级导航自解框（可被浏览器策略阻止时静默失败）。
if (typeof window !== 'undefined' && window.top !== window.self) {
  try {
    window.top.location.href = window.self.location.href;
  } catch (e) {
    document.documentElement.style.display = 'none';
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: '#1677ff' } }}>
    <App />
  </ConfigProvider>
);
