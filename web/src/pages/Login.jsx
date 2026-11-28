import React, { useEffect, useState } from 'react';
import { Card, Form, Input, Button, Typography, message } from 'antd';
import { consumeAuthNotice, login, saveSession } from '../api.js';

export default function Login({ onSuccess }) {
  const [loading, setLoading] = useState(false);

  // token 过期时 api.js 会清登录态并 reload，提示经 sessionStorage 带到这里
  useEffect(() => {
    const notice = consumeAuthNotice();
    if (notice) message.warning(notice);
  }, []);

  const onFinish = async (values) => {
    setLoading(true);
    try {
      const res = await login(values.username, values.password);
      saveSession(res.token, res.user);
      message.success('登录成功');
      onSuccess(res.user);
    } catch (e) {
      message.error((e && e.message) || '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f0f2f5' }}>
      <Card style={{ width: 380 }}>
        <Typography.Title level={4} style={{ textAlign: 'center', marginBottom: 24 }}>
          内容管理后台
        </Typography.Title>
        <Form layout="vertical" onFinish={onFinish}>
          <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
            <Input size="large" autoComplete="username" placeholder="admin" />
          </Form.Item>
          <Form.Item name="password" label="密码" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password size="large" autoComplete="current-password" placeholder="请输入密码" />
          </Form.Item>
          <Button type="primary" htmlType="submit" size="large" block loading={loading}>
            登录
          </Button>
        </Form>
      </Card>
    </div>
  );
}
