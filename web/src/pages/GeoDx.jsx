import React, { useEffect, useState } from 'react';
import { Table, Tabs, Tag, Typography } from 'antd';
import { admin } from '../api.js';

const { Text } = Typography;

function fmt(v) {
  if (!v) return '-';
  const d = new Date(String(v).replace(/(\.\d{3})\d+/, '$1'));
  if (isNaN(d.getTime())) return String(v).slice(0, 19);
  const p = (n) => String(n).padStart(2, '0');
  return (
    d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
  );
}

const pctText = (v) => (typeof v === 'number' ? (v * 100).toFixed(1) + '%' : '-');

export default function GeoDx() {
  const [tab, setTab] = useState('jobs');
  const [jobs, setJobs] = useState({ list: [], total: 0 });
  const [leads, setLeads] = useState({ list: [], total: 0 });
  const [verified, setVerified] = useState({ list: [], total: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = async (which, page = 1, pageSize = 10) => {
    setLoading(true);
    setError(null);
    try {
      let action = 'geodx_job_list';
      let setter = setJobs;
      if (which === 'leads') {
        action = 'geodx_lead_list';
        setter = setLeads;
      } else if (which === 'verified') {
        action = 'geodx_verified_list';
        setter = setVerified;
      }
      const data = await admin(action, { page, pageSize });
      setter({ list: data.list || [], total: data.total || 0 });
    } catch (e) {
      setError(e && e.message ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load('jobs');
  }, []);

  const jobColumns = [
    { title: '运行号', dataIndex: 'run_id', width: 210, render: (v) => <Text code>{v}</Text> },
    { title: '品牌', dataIndex: 'brand_name', width: 160 },
    { title: '行业', dataIndex: 'industry', width: 110 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (v) => <Tag color={v === 'succeeded' ? 'green' : v === 'failed' ? 'red' : 'blue'}>{v || '-'}</Tag>,
    },
    { title: '提及率', dataIndex: 'mention_rate', width: 90, render: pctText },
    { title: '有效回答', dataIndex: 'valid', width: 90 },
    { title: '完成时间', dataIndex: 'saved_at', width: 175, render: fmt },
  ];

  const leadColumns = [
    { title: '姓名', dataIndex: 'name', width: 100 },
    { title: '邮箱', dataIndex: 'email', width: 210 },
    { title: '手机号', dataIndex: 'phone', width: 140 },
    { title: '问题', dataIndex: 'question', ellipsis: true },
    { title: '关联作业', dataIndex: 'job_id', width: 210, render: (v) => (v ? <Text code>{v}</Text> : '-') },
    { title: '提交时间', dataIndex: 'created_at', width: 175, render: fmt },
  ];

  const verifiedColumns = [
    { title: '邮箱', dataIndex: 'email', width: 230 },
    {
      title: '状态',
      dataIndex: 'status',
      width: 110,
      render: (v) => <Tag color={v === '已提交体检' ? 'green' : 'blue'}>{v}</Tag>,
    },
    { title: '关联作业', dataIndex: 'job_id', width: 210, render: (v) => (v ? <Text code>{v}</Text> : '-') },
    { title: '校验时间', dataIndex: 'created_at', width: 175, render: fmt },
  ];

  const paginationFor = (total) => ({
    total,
    showSizeChanger: true,
    showTotal: (t) => `共 ${t} 条`,
    onChange: (page, pageSize) => void load(tab, page, pageSize),
  });

  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>
        GEO 诊断（geo-dx）的提交记录：诊断作业、留资、邮箱校验。数据来自云数据库，容器重启不会丢；邮箱/手机号默认打码，管理员可看全量。
      </p>
      {error && <p style={{ color: '#cf1322' }}>{error}</p>}
      <Tabs
        activeKey={tab}
        onChange={(key) => {
          setTab(key);
          void load(key);
        }}
        items={[
          {
            key: 'jobs',
            label: `诊断作业（${jobs.total}）`,
            children: (
              <Table
                size="small"
                rowKey="run_id"
                loading={loading}
                columns={jobColumns}
                dataSource={jobs.list}
                pagination={paginationFor(jobs.total)}
              />
            ),
          },
          {
            key: 'leads',
            label: `留资（${leads.total}）`,
            children: (
              <Table
                size="small"
                rowKey="id"
                loading={loading}
                columns={leadColumns}
                dataSource={leads.list}
                pagination={paginationFor(leads.total)}
              />
            ),
          },
          {
            key: 'verified',
            label: `邮箱校验（${verified.total}）`,
            children: (
              <Table
                size="small"
                rowKey="id"
                loading={loading}
                columns={verifiedColumns}
                dataSource={verified.list}
                pagination={paginationFor(verified.total)}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
