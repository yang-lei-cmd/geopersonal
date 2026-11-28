import React, { useEffect, useRef, useState } from 'react';
import { Table, Button, Space, Input, Select, Tag, Modal, Form, message, Popconfirm } from 'antd';
import { admin } from '../api.js';

const ROLE_OPTIONS = [
  { value: 'admin', label: '管理员' },
  { value: 'editor', label: '编辑' },
  { value: 'viewer', label: '只读' }
];
const ROLE_COLOR = { admin: 'red', editor: 'blue', viewer: 'default' };
const ROLE_LABEL = { admin: '管理员', editor: '编辑', viewer: '只读' };
const STATUS_OPTIONS = [
  { value: 'active', label: '启用' },
  { value: 'disabled', label: '停用' }
];

function fmt(v) {
  if (!v) return '-';
  // 兼容 PostgREST 的 6 位微秒（Safari 不接受超过 3 位小数）
  const d = new Date(String(v).replace(/(\.\d{3})\d+/, '$1'));
  if (isNaN(d.getTime())) return String(v).slice(0, 19);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

export default function Users() {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [keyword, setKeyword] = useState('');
  const [role, setRole] = useState();
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdUser, setPwdUser] = useState(null);
  const [form] = Form.useForm();
  const [pwdForm] = Form.useForm();
  // 只认最后一次列表请求，避免旧响应覆盖新结果
  const reqSeq = useRef(0);
  // 已提交的筛选（点「查询」才更新），翻页不会带上未提交的输入
  const applied = useRef({ keyword: '' });

  const load = async (p, ps, kw, ro) => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const d = await admin('user_list', {
        page: p,
        pageSize: ps,
        keyword: kw || undefined,
        role: ro || undefined
      });
      if (seq !== reqSeq.current) return;
      const list = d.list || [];
      const tot = d.total || 0;
      setRows(list);
      setTotal(tot);
      if (!list.length && p > 1) {
        const lastPage = Math.max(1, Math.ceil(tot / ps));
        if (lastPage !== p) setPage(lastPage);
      }
    } catch (e) {
      if (seq !== reqSeq.current) return;
      message.error((e && e.message) || '加载用户列表失败');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(page, pageSize, applied.current.keyword, role);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, role]);

  const search = () => {
    applied.current = { keyword };
    // page>1 时交给 effect（setPage 触发）只发一次；否则显式 load
    if (page === 1) load(1, pageSize, keyword, role);
    else setPage(1);
  };

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ role: 'editor', status: 'active' });
    setOpen(true);
  };

  const openEdit = (row) => {
    setEditing(row);
    form.resetFields();
    form.setFieldsValue({
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      email: row.email,
      phone: row.phone,
      status: row.status
    });
    setOpen(true);
  };

  const submit = async () => {
    let v;
    try {
      v = await form.validateFields();
    } catch (e) {
      return;
    }
    try {
      if (editing) {
        await admin('user_update', {
          id: editing.id,
          display_name: v.display_name,
          email: v.email,
          phone: v.phone,
          role: v.role
        });
        message.success('已更新');
      } else {
        await admin('user_create', v);
        message.success('已创建');
      }
      setOpen(false);
      load(page, pageSize, applied.current.keyword, role);
    } catch (e) {
      message.error((e && e.message) || '保存失败');
    }
  };

  const submitPwd = async () => {
    let v;
    try {
      v = await pwdForm.validateFields();
    } catch (e) {
      return;
    }
    try {
      await admin('user_reset_password', { id: pwdUser.id, newPassword: v.newPassword });
      message.success('密码已重置');
      setPwdOpen(false);
      pwdForm.resetFields();
    } catch (e) {
      message.error((e && e.message) || '重置密码失败');
    }
  };

  const toggleStatus = async (row) => {
    const next = row.status === 'active' ? 'disabled' : 'active';
    try {
      await admin('user_set_status', { id: row.id, status: next });
      message.success('已' + (next === 'active' ? '启用' : '停用'));
      load(page, pageSize, applied.current.keyword, role);
    } catch (e) {
      message.error((e && e.message) || '操作失败');
    }
  };

  const columns = [
    { title: '用户名', dataIndex: 'username', width: 140 },
    { title: '显示名', dataIndex: 'display_name', width: 140 },
    {
      title: '角色',
      dataIndex: 'role',
      width: 90,
      render: (v) => <Tag color={ROLE_COLOR[v] || 'default'}>{ROLE_LABEL[v] || v}</Tag>
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 80,
      render: (v) => (v === 'active' ? <Tag color="green">启用</Tag> : <Tag>停用</Tag>)
    },
    { title: '邮箱', dataIndex: 'email', ellipsis: true },
    { title: '手机', dataIndex: 'phone', width: 130 },
    { title: '最近登录', dataIndex: 'last_login_at', width: 170, render: fmt },
    { title: '创建时间', dataIndex: 'created_at', width: 170, render: fmt },
    {
      title: '操作',
      width: 220,
      render: (_, row) => (
        <Space size="small">
          <Button size="small" onClick={() => openEdit(row)}>编辑</Button>
          <Button
            size="small"
            onClick={() => {
              setPwdUser(row);
              pwdForm.resetFields();
              setPwdOpen(true);
            }}
          >
            重置密码
          </Button>
          <Popconfirm
            title={row.status === 'active' ? '确认停用该用户？' : '确认启用该用户？'}
            onConfirm={() => toggleStatus(row)}
          >
            <Button size="small" danger={row.status === 'active'}>
              {row.status === 'active' ? '停用' : '启用'}
            </Button>
          </Popconfirm>
        </Space>
      )
    }
  ];

  return (
    <div style={{ background: '#fff', padding: 16, borderRadius: 8 }}>
      <Space style={{ marginBottom: 12 }} wrap>
        <Input
          placeholder="搜索用户名"
          allowClear
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={search}
          style={{ width: 200 }}
        />
        <Select
          placeholder="角色"
          allowClear
          options={ROLE_OPTIONS}
          value={role}
          onChange={(v) => {
            setRole(v);
            setPage(1);
          }}
          style={{ width: 140 }}
        />
        <Button type="primary" onClick={search}>查询</Button>
        <Button onClick={openCreate}>新建用户</Button>
      </Space>
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1200 }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          showTotal: (t) => '共 ' + t + ' 条',
          onChange: (p, ps) => {
            setPage(p);
            setPageSize(ps);
          }
        }}
      />

      <Modal open={open} title={editing ? '编辑用户' : '新建用户'} onOk={submit} onCancel={() => setOpen(false)} destroyOnClose>
        <Form form={form} layout="vertical">
          <Form.Item name="username" label="用户名" rules={[{ required: true, message: '请输入用户名' }]}>
            <Input disabled={!!editing} placeholder="3-64 位字母/数字/下划线" />
          </Form.Item>
          {!editing && (
            <Form.Item name="password" label="初始密码" rules={[{ required: true, message: '请输入初始密码' }]}>
              <Input.Password placeholder="至少 6 位" />
            </Form.Item>
          )}
          <Form.Item name="display_name" label="显示名">
            <Input />
          </Form.Item>
          <Form.Item name="role" label="角色" rules={[{ required: true }]}>
            <Select options={ROLE_OPTIONS} />
          </Form.Item>
          <Form.Item name="email" label="邮箱">
            <Input />
          </Form.Item>
          <Form.Item name="phone" label="手机">
            <Input />
          </Form.Item>
          {!editing && (
            <Form.Item name="status" label="状态">
              <Select options={STATUS_OPTIONS} />
            </Form.Item>
          )}
        </Form>
      </Modal>

      <Modal
        open={pwdOpen}
        title={'重置密码 - ' + (pwdUser ? pwdUser.username : '')}
        onOk={submitPwd}
        onCancel={() => setPwdOpen(false)}
        destroyOnClose
      >
        <Form form={pwdForm} layout="vertical">
          <Form.Item name="newPassword" label="新密码" rules={[{ required: true, message: '请输入新密码' }]}>
            <Input.Password placeholder="至少 6 位" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
