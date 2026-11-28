import React, { useEffect, useRef, useState } from 'react';
import { Table, Button, Space, Input, Select, Tag, Modal, Form, message, Popconfirm } from 'antd';
import { admin, currentUser } from '../api.js';

const STATUS_OPTIONS = [
  { value: 'draft', label: '草稿' },
  { value: 'published', label: '已发布' },
  { value: 'archived', label: '已归档' }
];
const STATUS_COLOR = { draft: 'default', published: 'green', archived: 'orange' };
const STATUS_LABEL = { draft: '草稿', published: '已发布', archived: '已归档' };

function fmt(v) {
  if (!v) return '-';
  // 兼容 PostgREST 的 6 位微秒（Safari 不接受超过 3 位小数）
  const d = new Date(String(v).replace(/(\.\d{3})\d+/, '$1'));
  if (isNaN(d.getTime())) return String(v).slice(0, 19);
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

export default function Contents() {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState();
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState('');
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form] = Form.useForm();
  // 只认最后一次请求，避免快速切页/筛选时旧响应覆盖新结果
  const reqSeq = useRef(0);
  // 已提交的筛选（点「查询」才更新），翻页不会带上未提交的输入
  const applied = useRef({ keyword: '', category: '', tags: '' });

  const load = async (p, ps, kw, st, ct, tg) => {
    const seq = ++reqSeq.current;
    setLoading(true);
    try {
      const d = await admin('content_list', {
        page: p,
        pageSize: ps,
        keyword: kw || undefined,
        status: st || undefined,
        category: ct || undefined,
        tags: tg || undefined
      });
      if (seq !== reqSeq.current) return;
      const list = d.list || [];
      const tot = d.total || 0;
      setRows(list);
      setTotal(tot);
      // 页码越界（如删掉末页最后一条 / 改状态后过滤出当前页）：回落到最后一页
      if (!list.length && p > 1) {
        const lastPage = Math.max(1, Math.ceil(tot / ps));
        if (lastPage !== p) setPage(lastPage);
      }
    } catch (e) {
      if (seq !== reqSeq.current) return;
      message.error((e && e.message) || '加载内容列表失败');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(page, pageSize, applied.current.keyword, statusFilter, applied.current.category, applied.current.tags);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, statusFilter]);

  const search = () => {
    applied.current = { keyword, category, tags };
    if (page === 1) load(1, pageSize, keyword, statusFilter, category, tags);
    else setPage(1);
  };
  const reload = () => load(page, pageSize, applied.current.keyword, statusFilter, applied.current.category, applied.current.tags);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ status: 'draft' });
    setOpen(true);
  };

  const openEdit = (row) => {
    setEditing(row);
    form.resetFields();
    form.setFieldsValue({
      title: row.title,
      category: row.category,
      tags: Array.isArray(row.tags) ? row.tags.join(',') : '',
      status: row.status,
      body: row.body
    });
    setOpen(true);
  };

  const submit = async () => {
    let v;
    try {
      v = await form.validateFields();
    } catch (err) {
      return; // 表单校验失败：antd 已在对应字段上给出提示
    }
    const payload = {
      title: v.title,
      category: v.category,
      tags: v.tags,
      status: v.status,
      body: v.body
    };
    try {
      if (editing) {
        await admin('content_update', Object.assign({ id: editing.id }, payload));
        message.success('已更新');
      } else {
        await admin('content_create', payload);
        message.success('已创建');
      }
      setOpen(false);
      reload();
    } catch (e) {
      message.error((e && e.message) || '保存失败');
    }
  };

  const changeStatus = async (row, st) => {
    try {
      await admin('content_set_status', { id: row.id, status: st });
      message.success('已' + STATUS_LABEL[st]);
      reload();
    } catch (e) {
      message.error((e && e.message) || '操作失败');
    }
  };

  const remove = async (row) => {
    try {
      await admin('content_delete', { id: row.id });
      message.success('已删除');
      reload();
    } catch (e) {
      message.error((e && e.message) || '删除失败');
    }
  };

  const columns = [
    { title: '标题', dataIndex: 'title', ellipsis: true },
    { title: '分类', dataIndex: 'category', width: 120 },
    {
      title: '标签',
      dataIndex: 'tags',
      width: 180,
      render: (v) => (Array.isArray(v) && v.length ? v.map((t, i) => <Tag key={t + '-' + i}>{t}</Tag>) : '-')
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v) => <Tag color={STATUS_COLOR[v]}>{STATUS_LABEL[v] || v}</Tag>
    },
    { title: '作者', dataIndex: 'author_name', width: 110 },
    { title: '发布时间', dataIndex: 'published_at', width: 170, render: fmt },
    { title: '创建时间', dataIndex: 'created_at', width: 170, render: fmt },
    {
      title: '操作',
      width: 300,
      render: (_, row) => {
        // viewer 只读：后端会 403，这里直接不给写入口
        if (currentUser() && currentUser().role === 'viewer') return <Tag>只读</Tag>;
        const canEdit = row.can_edit !== false;
        return (
          <Space size="small">
            <Button size="small" disabled={!canEdit} onClick={() => openEdit(row)}>编辑</Button>
            {row.status !== 'published' && (
              <Button size="small" type="primary" ghost disabled={!canEdit} onClick={() => changeStatus(row, 'published')}>发布</Button>
            )}
            {row.status !== 'archived' && (
              <Button size="small" disabled={!canEdit} onClick={() => changeStatus(row, 'archived')}>归档</Button>
            )}
            {canEdit ? (
              <Popconfirm title="确认删除这条内容？" onConfirm={() => remove(row)}>
                <Button size="small" danger>删除</Button>
              </Popconfirm>
            ) : (
              <Tag>他人内容·只读</Tag>
            )}
          </Space>
        );
      }
    }
  ];

  return (
    <div style={{ background: '#fff', padding: 16, borderRadius: 8 }}>
      <Space style={{ marginBottom: 12 }} wrap>
        <Input
          placeholder="搜索标题"
          allowClear
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={search}
          style={{ width: 200 }}
        />
        <Input
          placeholder="分类"
          allowClear
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          onPressEnter={search}
          style={{ width: 140 }}
        />
        <Input
          placeholder="标签（逗号分隔，多标签为同时包含）"
          allowClear
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          onPressEnter={search}
          style={{ width: 260 }}
        />
        <Select
          placeholder="状态"
          allowClear
          options={STATUS_OPTIONS}
          value={statusFilter}
          onChange={(v) => { setStatusFilter(v); setPage(1); }}
          style={{ width: 140 }}
        />
        <Button type="primary" onClick={search}>查询</Button>
        {(!currentUser() || currentUser().role !== 'viewer') && (
          <Button onClick={openCreate}>新建内容</Button>
        )}
      </Space>
      <Table
        rowKey="id"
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
          onChange: (p, ps) => { setPage(p); setPageSize(ps); }
        }}
      />

      <Modal
        open={open}
        title={editing ? '编辑内容' : '新建内容'}
        onOk={submit}
        onCancel={() => setOpen(false)}
        width={720}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          <Form.Item name="title" label="标题" rules={[{ required: true, message: '请输入标题' }]}>
            <Input maxLength={255} />
          </Form.Item>
          <Space style={{ display: 'flex' }} align="start" wrap>
            <Form.Item name="category" label="分类">
              <Input style={{ width: 200 }} placeholder="如：健康科普" />
            </Form.Item>
            <Form.Item name="tags" label="标签（逗号分隔）">
              <Input style={{ width: 280 }} placeholder="血压,饮食" />
            </Form.Item>
            <Form.Item name="status" label="状态">
              <Select options={STATUS_OPTIONS} style={{ width: 140 }} />
            </Form.Item>
          </Space>
          <Form.Item name="body" label="正文">
            <Input.TextArea rows={8} placeholder="正文内容（多行文本）" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
