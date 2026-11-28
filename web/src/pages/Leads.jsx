import React, { useEffect, useRef, useState } from 'react';
import { Table, Space, Input, Select, Button, Tag, Modal, DatePicker, Switch, message, Typography } from 'antd';
import dayjs from 'dayjs';
import { admin, currentUser } from '../api.js';

const { RangePicker } = DatePicker;

const SOURCE_OPTIONS = [
  { value: 'geo-app', label: 'geo-app 诊断提交' },
  { value: 'geo-dx', label: 'geo-dx 留资' }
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

export default function Leads() {
  const user = currentUser() || {};
  const isAdmin = user.role === 'admin';

  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [source, setSource] = useState();
  const [keyword, setKeyword] = useState('');
  const [range, setRange] = useState(null);
  const [loading, setLoading] = useState(false);
  const [exportReveal, setExportReveal] = useState(false);
  const [detail, setDetail] = useState(null);
  const [revealingId, setRevealingId] = useState(null);
  // 只认最后一次列表请求 / 最后一次「查看完整」，避免旧响应覆盖新状态
  const reqSeq = useRef(0);
  const revealSeq = useRef(0);
  // 已提交的筛选（点「查询」才更新）；翻页只按已提交条件加载，避免带上没点查询的输入
  const applied = useRef({ keyword: '', range: null });
  const revealRef = useRef(null);

  const buildParams = () => {
    const p = {
      source: source || undefined,
      keyword: applied.current.keyword || undefined
    };
    // 时间范围没选完整（清空后 antd 传 null）时不带 from/to
    const range = applied.current.range;
    if (range && range[0] && range[1]) {
      p.from = range[0].startOf('day').toISOString();
      p.to = range[1].endOf('day').toISOString();
    }
    return p;
  };

  const load = async (pg, ps) => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const d = await admin('lead_list', Object.assign({ page: pg, pageSize: ps }, buildParams()));
      if (seq !== reqSeq.current) return;
      const list = d.list || [];
      const tot = d.total || 0;
      setRows(list);
      setTotal(tot);
      // 页码越界（如筛选后总数变少）：回落到最后一页，避免停在空页
      if (!list.length && pg > 1) {
        const lastPage = Math.max(1, Math.ceil(tot / ps));
        if (lastPage !== pg) setPage(lastPage);
      }
    } catch (e) {
      if (seq !== reqSeq.current) return;
      message.error((e && e.message) || '加载线索列表失败');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(page, pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, source]);

  const search = () => {
    applied.current = { keyword, range };
    if (page === 1) load(1, pageSize);
    else setPage(1);
  };

  const reveal = async (row) => {
    // 连点会重复写 lead_reveal 审计日志，这里做互斥
    // 用 ref 立即置位：state 未 flush 时双击仍会通过 if (revealingId) 守卫
    if (revealRef.current) return;
    revealRef.current = row.id;
    setRevealingId(row.id);
    const seq = ++revealSeq.current;
    try {
      const d = await admin('lead_reveal', { id: row.id });
      if (seq !== revealSeq.current) return;
      setDetail(d);
    } catch (e) {
      if (seq !== revealSeq.current) return;
      message.error((e && e.message) || '查看完整信息失败');
    } finally {
      revealRef.current = null;
      if (seq === revealSeq.current) setRevealingId(null);
    }
  };

  const doExport = async () => {
    try {
      const d = await admin('lead_export', Object.assign({ reveal: isAdmin && exportReveal }, buildParams()));
      const blob = new Blob([d.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = d.filename || 'leads.csv';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      message.success('已导出 ' + d.count + ' 条' + (d.revealed ? '（含明文，已记录日志）' : '（手机号已打码）'));
    } catch (e) {
      message.error((e && e.message) || '导出失败');
    }
  };

  const columns = [
    { title: '提交时间', dataIndex: 'created_at', width: 170, render: fmt },
    {
      title: '来源',
      dataIndex: 'source',
      width: 120,
      render: (v) => <Tag color={v === 'geo-app' ? 'blue' : 'purple'}>{v === 'geo-app' ? 'geo-app' : 'geo-dx'}</Tag>
    },
    { title: '品牌/企业', dataIndex: 'brand_name', width: 180, ellipsis: true },
    { title: '联系人', dataIndex: 'contact_name', width: 110 },
    {
      title: '手机号',
      dataIndex: 'phone_masked',
      width: 140,
      render: (v) => (v ? <Typography.Text code>{v}</Typography.Text> : '-')
    },
    { title: '邮箱', dataIndex: 'email_masked', width: 200, ellipsis: true },
    { title: '行业', dataIndex: 'industry', width: 120, ellipsis: true },
    { title: '问题/备注', dataIndex: 'question', ellipsis: true },
    {
      title: '操作',
      width: 120,
      render: (_, row) => (
        <Button size="small" loading={revealingId === row.id} disabled={!isAdmin || (!!revealingId && revealingId !== row.id)} onClick={() => reveal(row)}>
          {isAdmin ? '查看完整' : '需 admin'}
        </Button>
      )
    }
  ];

  return (
    <div style={{ background: '#fff', padding: 16, borderRadius: 8 }}>
      <Space style={{ marginBottom: 12 }} wrap>
        <Input
          placeholder="品牌 / 手机号 / 邮箱 / 联系人"
          allowClear
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={search}
          style={{ width: 260 }}
        />
        <Select
          placeholder="来源"
          allowClear
          options={SOURCE_OPTIONS}
          value={source}
          onChange={(v) => {
            setSource(v);
            setPage(1);
          }}
          style={{ width: 180 }}
        />
        <RangePicker value={range} onChange={(v) => setRange(v)} />
        <Button type="primary" onClick={search}>
          查询
        </Button>
        <Button onClick={doExport}>导出 CSV</Button>
        {isAdmin && (
          <Space size={4}>
            <Switch size="small" checked={exportReveal} onChange={setExportReveal} />
            <Typography.Text type="secondary">导出含明文（记日志）</Typography.Text>
          </Space>
        )}
      </Space>

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1400 }}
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

      <Modal open={!!detail} title="线索完整信息（本次查看已记入操作日志）" footer={null} onCancel={() => setDetail(null)}>
        {detail && (
          <div style={{ lineHeight: 2 }}>
            <div>来源：{detail.source}</div>
            <div>品牌/企业：{detail.brand_name || '-'}</div>
            <div>联系人：{detail.contact_name || '-'}</div>
            <div>手机号：<Typography.Text copyable>{detail.phone || '-'}</Typography.Text></div>
            <div>邮箱：<Typography.Text copyable>{detail.email || '-'}</Typography.Text></div>
          </div>
        )}
      </Modal>

      <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
        列表默认只显示打码手机号/邮箱；“查看完整”仅 admin 可用，每次查看都会写入 operation_logs（action=lead_reveal）。
      </Typography.Paragraph>
    </div>
  );
}
