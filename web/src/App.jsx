import React, { useEffect, useState } from 'react';
import { Layout, Menu, Button, Space, Tag, Typography } from 'antd';
import Login from './pages/Login.jsx';
import Users from './pages/Users.jsx';
import Contents from './pages/Contents.jsx';
import ImportExport from './pages/ImportExport.jsx';
import Leads from './pages/Leads.jsx';
import Jobs from './pages/Jobs.jsx';
import GeoDx from './pages/GeoDx.jsx';
import Logs from './pages/Logs.jsx';
import { currentUser, logout, onAuthSignal } from './api.js';

const { Header, Sider, Content } = Layout;

const ROLE_LABEL = { admin: '管理员', editor: '编辑', viewer: '只读' };

export default function App() {
  const [user, setUser] = useState(currentUser());
  const [key, setKey] = useState('contents');

  // 其它标签页登出 / 401 过期时，api.js 已清掉本页会话并派发信号，这里只切界面
  useEffect(() => {
    const unsubscribe = onAuthSignal(() => {
      setUser(null);
    });
    return unsubscribe;
  }, []);

  if (!user) {
    return <Login onSuccess={(u) => { setUser(u); setKey('contents'); }} />;
  }

  const isAdmin = user.role === 'admin';
  // 角色 → 可见页面：viewer 只读（内容/线索/诊断），editor 加导入导出，admin 再加用户与日志
  const canWrite = isAdmin || user.role === 'editor';
  const items = [
    isAdmin ? { key: 'users', label: '用户管理' } : null,
    { key: 'contents', label: '内容管理' },
    { key: 'leads', label: '线索管理' },
    { key: 'jobs', label: '诊断记录' },
    { key: 'geodx', label: 'GEO 诊断' },
    canWrite ? { key: 'transfer', label: '导入导出' } : null,
    isAdmin ? { key: 'logs', label: '操作日志' } : null
  ].filter(Boolean);

  const activeKey = items.some((i) => i.key === key) ? key : 'contents';

  let page = null;
  if (activeKey === 'users') page = <Users />;
  else if (activeKey === 'contents') page = <Contents />;
  else if (activeKey === 'leads') page = <Leads />;
  else if (activeKey === 'jobs') page = <Jobs />;
  else if (activeKey === 'geodx') page = <GeoDx />;
  else if (activeKey === 'transfer') page = <ImportExport />;
  else page = <Logs />;

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider theme="dark" width={200}>
        <div style={{ color: '#fff', padding: '18px 16px', fontWeight: 600, fontSize: 16 }}>内容管理后台</div>
        <Menu
          theme="dark"
          mode="inline"
          selectedKeys={[activeKey]}
          items={items}
          onClick={(e) => setKey(e.key)}
        />
      </Sider>
      <Layout>
        <Header style={{ background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px' }}>
          <Typography.Text strong>{items.find((i) => i.key === activeKey)?.label}</Typography.Text>
          <Space>
            <Typography.Text>{user.display_name || user.username}</Typography.Text>
            <Tag color={isAdmin ? 'red' : 'blue'}>{ROLE_LABEL[user.role] || user.role}</Tag>
            <Button size="small" onClick={() => { logout(); setUser(null); }}>退出登录</Button>
          </Space>
        </Header>
        <Content style={{ margin: 16 }}>{page}</Content>
      </Layout>
    </Layout>
  );
}
