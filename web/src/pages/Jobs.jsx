import React, { useEffect, useRef, useState } from 'react';
import { Table, Space, Input, Select, Button, Tag, Modal, Typography, Descriptions, message } from 'antd';
import { admin } from '../api.js';

const STATUS_OPTIONS = [
  { value: 'queued', label: '排队中' },
  { value: 'scanning', label: '诊断中' },
  { value: 'completed', label: '已完成' },
  { value: 'failed', label: '失败' }
];
const STATUS_COLOR = { queued: 'default', scanning: 'blue', completed: 'green', failed: 'red' };
const STATUS_LABEL = STATUS_OPTIONS.reduce((acc, o) => { acc[o.value] = o.label; return acc; }, {});

function fmt(v) {
  if (!v) return '-';
  // 兼容 PostgREST 的 6 位微秒（Safari 不接受超过 3 位小数）
  const d = new Date(String(v).replace(/(\.\d{3})\d+/, '$1'));
  if (isNaN(d.getTime())) return String(v).slice(0, 19);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function pct(v) {
  return typeof v === 'number' ? (v * 100).toFixed(1) + '%' : '-';
}

export default function Jobs() {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [status, setStatus] = useState();
  const [keyword, setKeyword] = useState('');
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState(null);
  const [detailId, setDetailId] = useState(null);
  // 只认最后一次列表请求 / 最后一次查看详情，避免旧响应覆盖新状态
  const reqSeq = useRef(0);
  const detailSeq = useRef(0);
  // 已提交的筛选（点「查询」才更新），翻页不会带上未提交的输入
  const applied = useRef({ keyword: '' });
  const detailRef = useRef(null);

  const load = async (pg, ps, st, kw) => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const d = await admin('job_list', { page: pg, pageSize: ps, status: st || undefined, keyword: kw || undefined });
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
      message.error((e && e.message) || '加载诊断记录失败');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(page, pageSize, status, applied.current.keyword);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, status]);

  const search = () => {
    applied.current = { keyword };
    if (page === 1) load(1, pageSize, status, keyword);
    else setPage(1);
  };

  const openDetail = async (row) => {
    // 连点会重复写 job_reveal 审计日志，这里做互斥
    // 用 ref 立即置位：state 未 flush 时双击仍会通过 if (detailId) 守卫
    if (detailRef.current) return;
    detailRef.current = row.run_id;
    setDetailId(row.run_id);
    const seq = ++detailSeq.current;
    try {
      const d = await admin('job_detail', { runId: row.run_id });
      if (seq !== detailSeq.current) return;
      setDetail(d);
    } catch (e) {
      if (seq !== detailSeq.current) return;
      message.error((e && e.message) || '加载诊断详情失败');
    } finally {
      detailRef.current = null;
      if (seq === detailSeq.current) setDetailId(null);
    }
  };

  const columns = [
    { title: '创建时间', dataIndex: 'created_at', width: 170, render: fmt },
    { title: '品牌/企业', dataIndex: 'brand_name', width: 200, ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (v) => <Tag color={STATUS_COLOR[v] || 'default'}>{STATUS_LABEL[v] || v || '-'}</Tag>
    },
    { title: '提及率', dataIndex: 'mention_rate', width: 100, render: pct },
    {
      title: '采样',
      dataIndex: 'sample',
      width: 170,
      render: (s) => (s ? `有效 ${s.valid ?? '-'} / 计划 ${s.planned ?? '-'}` : '-')
    },
    { title: '手机号', dataIndex: 'phone_masked', width: 130, render: (v) => (v ? <Typography.Text code>{v}</Typography.Text> : '-') },
    { title: '更新时间', dataIndex: 'updated_at', width: 170, render: fmt },
    { title: '错误', dataIndex: 'error', ellipsis: true },
    {
      title: '操作',
      width: 100,
      render: (_, row) => (
        <Button size="small" loading={detailId === row.run_id} disabled={!!detailId && detailId !== row.run_id} onClick={() => openDetail(row)}>
          查看
        </Button>
      )
    }
  ];

  return (
    <div style={{ background: '#fff', padding: 16, borderRadius: 8 }}>
      <Space style={{ marginBottom: 12 }} wrap>
        <Input
          placeholder="品牌/企业名"
          allowClear
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={search}
          style={{ width: 220 }}
        />
        <Select
          placeholder="状态"
          allowClear
          options={STATUS_OPTIONS}
          value={status}
          onChange={(v) => {
            setStatus(v);
            setPage(1);
          }}
          style={{ width: 140 }}
        />
        <Button type="primary" onClick={search}>
          查询
        </Button>
        <Button onClick={() => load(page, pageSize, status, applied.current.keyword)}>刷新</Button>
      </Space>

      <Table
        rowKey="run_id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={rows}
        scroll={{ x: 1300 }}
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

      <Modal
        open={!!detail}
        title="诊断任务详情"
        width={900}
        footer={null}
        onCancel={() => setDetail(null)}
      >
        {detail && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="run_id">{detail.run_id}</Descriptions.Item>
              <Descriptions.Item label="品牌">{detail.job && detail.job.request ? detail.job.request.brandName : '-'}</Descriptions.Item>
              <Descriptions.Item label="状态">{detail.job ? detail.job.status : '-'}</Descriptions.Item>
              <Descriptions.Item label="提及率">
                {detail.job && detail.job.result ? pct(detail.job.result.mentionRate) : '-'}
              </Descriptions.Item>
              <Descriptions.Item label="落库时间">{fmt(detail.saved_at)}</Descriptions.Item>
              <Descriptions.Item label="完成时间">{fmt(detail.job && detail.job.completedAt)}</Descriptions.Item>
            </Descriptions>
            <Typography.Text type="secondary">完整 payload（含各引擎证据，截断显示 20000 字符）</Typography.Text>
            <pre style={{ maxHeight: 420, overflow: 'auto', background: '#fafafa', padding: 12, fontSize: 12 }}>
              {JSON.stringify(detail.job, null, 2).slice(0, 20000)}
            </pre>
          </Space>
        )}
      </Modal>
    </div>
  );
}
