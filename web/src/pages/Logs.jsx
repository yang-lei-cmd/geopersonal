import React, { useEffect, useRef, useState } from 'react';
import { Table, Space, Input, Button, Tag, message } from 'antd';
import { admin } from '../api.js';

const ACTION_LABEL = {
  login_success: '登录成功',
  login_failed: '登录失败',
  user_create: '新建用户',
  user_update: '更新用户',
  user_reset_password: '重置密码',
  user_set_status: '改用户状态',
  content_create: '新建内容',
  content_update: '更新内容',
  content_delete: '删除内容',
  content_set_status: '改内容状态',
  import_csv: 'CSV 导入',
  export_csv: 'CSV 导出',
  export_job_create: '创建导出任务',
  export_job_download: '下载导出结果',
  lead_reveal: '查看线索明文',
  lead_export: '导出线索',
  job_reveal: '查看诊断明文'
};

function fmt(v) {
  if (!v) return '-';
  // 兼容 PostgREST 的 6 位微秒（Safari 不接受超过 3 位小数）
  const d = new Date(String(v).replace(/(\.\d{3})\d+/, '$1'));
  if (isNaN(d.getTime())) return String(v).slice(0, 19);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

export default function Logs() {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [action, setAction] = useState('');
  const [loading, setLoading] = useState(false);
  // 只认最后一次请求，避免快速切页时旧响应覆盖新结果
  const reqSeq = useRef(0);

  const load = async (p, ps, act) => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const d = await admin('log_list', { page: p, pageSize: ps, log_action: act || undefined });
      if (seq !== reqSeq.current) return;
      const list = d.list || [];
      const tot = d.total || 0;
      setRows(list);
      setTotal(tot);
      // 页码越界（如按 action 过滤后总数变少）：回落到最后一页，避免停在空页
      if (!list.length && p > 1) {
        const lastPage = Math.max(1, Math.ceil(tot / ps));
        if (lastPage !== p) setPage(lastPage);
      }
    } catch (e) {
      if (seq !== reqSeq.current) return;
      message.error((e && e.message) || '加载操作日志失败');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(page, pageSize, action);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize]);

  const columns = [
    { title: '时间', dataIndex: 'created_at', width: 170, render: fmt },
    {
      title: '动作',
      dataIndex: 'action',
      width: 130,
      render: (v) => <Tag>{ACTION_LABEL[v] || v}</Tag>
    },
    { title: '操作者', width: 120, render: (_, r) => r.actor_name || (r.actor_id ? String(r.actor_id).slice(0, 8) : '-') },
    { title: '对象类型', dataIndex: 'target_type', width: 100 },
    { title: '对象', dataIndex: 'target_id', width: 200, ellipsis: true },
    {
      title: '详情',
      dataIndex: 'detail',
      ellipsis: true,
      render: (v) => (v == null ? '-' : JSON.stringify(v))
    }
  ];

  return (
    <div style={{ background: '#fff', padding: 16, borderRadius: 8 }}>
      <Space style={{ marginBottom: 12 }}>
        <Input
          placeholder="按 action 过滤，如 login_failed"
          allowClear
          value={action}
          onChange={(e) => setAction(e.target.value)}
          onPressEnter={() => { if (page === 1) load(1, pageSize, action); else setPage(1); }}
          style={{ width: 260 }}
        />
        <Button type="primary" onClick={() => { if (page === 1) load(1, pageSize, action); else setPage(1); }}>查询</Button>
      </Space>
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1100 }}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          showTotal: (t) => '共 ' + t + ' 条',
          onChange: (p, ps) => { setPage(p); setPageSize(ps); }
        }}
      />
    </div>
  );
}
