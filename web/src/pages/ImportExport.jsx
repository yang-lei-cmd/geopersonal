import React, { useEffect, useRef, useState } from 'react';
import { Card, Upload, Button, Space, Input, Select, Alert, message, Typography, Progress, Tag } from 'antd';
import { admin } from '../api.js';

const STATUS_OPTIONS = [
  { value: 'draft', label: '草稿' },
  { value: 'published', label: '已发布' },
  { value: 'archived', label: '已归档' }
];

const JOB_STATUS_LABEL = { pending: '排队中', running: '生成中', done: '已完成', failed: '失败' };

function saveCsv(csv, filename) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'contents.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // 延后释放：Safari/Firefox 对同步 revoke 可能取消下载
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ImportExport() {
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState(null);

  const [status, setStatus] = useState();
  const [category, setCategory] = useState('');
  const [keyword, setKeyword] = useState('');
  const [tags, setTags] = useState('');
  const [exporting, setExporting] = useState(false);

  const [job, setJob] = useState(null);
  const [running, setRunning] = useState(false);
  // 组件卸载后停止推进，避免继续打云函数 / 对已卸载组件 setState
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false;
  }, []);

  const uploadProps = {
    accept: '.csv,text/csv',
    showUploadList: false,
    beforeUpload: (file) => {
      const reader = new FileReader();
      reader.onload = () => {
        setCsv(String(reader.result || ''));
        setFileName(file.name);
        setResult(null);
      };
      reader.readAsText(file, 'utf-8');
      return false;
    }
  };

  const doImport = async () => {
    if (!csv.trim()) {
      message.warning('请先选择 CSV 文件');
      return;
    }
    setImporting(true);
    setResult(null);
    try {
      const d = await admin('import_csv', { csv });
      setResult(d);
      message.success('导入完成：成功 ' + d.inserted + ' 行，失败 ' + d.failed + ' 行');
    } catch (e) {
      message.error((e && e.message) || '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const filterPayload = () => ({
    status: status || undefined,
    category: category || undefined,
    keyword: keyword || undefined,
    tags: tags || undefined
  });

  const doExport = async () => {
    setExporting(true);
    try {
      const d = await admin('export_csv', filterPayload());
      saveCsv(d.csv, d.filename);
      message.success('已导出 ' + d.count + ' 条');
    } catch (e) {
      message.error((e && e.message) || '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const doAsyncExport = async () => {
    setRunning(true);
    setJob(null);
    try {
      const c = await admin('export_job_create', filterPayload());
      if (!alive.current) return;
      setJob({ jobId: c.jobId, status: 'pending', processed: 0, total: 0, fileName: c.fileName });
      let guard = 0;
      let last = null;
      while (guard++ < 400) {
        last = await admin('export_job_step', { jobId: c.jobId, pageSize: 500 });
        if (!alive.current) return;
        setJob(last);
        if (last.done) break;
        // 每块之间稍作停顿，避免把云函数打到限流
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      if (!last || !last.done) {
        message.info('任务已转后台，定时触发器每分钟自动推进，稍后可再查看进度');
        return;
      }
      const d = await admin('export_job_download', { jobId: c.jobId });
      if (!alive.current) return;
      if (d.mode === 'url' && d.url) {
        // 带 noopener 的 window.open 恒返回 null（规范如此），必须先开空窗再写 location；
        // 打不开说明真被拦截，再给可点链接兜底
        let w = null;
        try { w = window.open('', '_blank'); } catch (e) { w = null; }
        if (w) {
          try { w.opener = null; } catch (e) { /* 跨域时忽略 */ }
          w.location.href = d.url;
          message.success('已生成下载直链（' + d.count + ' 行，链接有时效）');
        } else {
          message.info({
            content: (
              <span>
                浏览器拦截了新窗口，请手动
                <a href={d.url} target="_blank" rel="noopener noreferrer">点此下载</a>
                （链接 1 小时内有效）
              </span>
            ),
            duration: 15
          });
        }
      } else {
        saveCsv(d.csv, d.filename);
        message.success('异步导出完成：' + d.count + ' 行');
      }
    } catch (e) {
      if (alive.current) message.error((e && e.message) || '异步导出失败');
    } finally {
      if (alive.current) setRunning(false);
    }
  };

  const percent = job && job.total ? Math.min(100, Math.round((job.processed / job.total) * 100)) : 0;

  return (
    <Space direction="vertical" size={16} style={{ display: 'flex' }}>
      <Card title="导入内容（CSV）" size="small">
        <Space direction="vertical" style={{ width: '100%' }}>
          <Typography.Text type="secondary">
            表头示例：title,category,tags,status,body。title 必填（≤255），status 取 draft/published/archived（缺省 draft），tags 用逗号分隔或 JSON 数组。单次最多 500 行，逐行校验，返回成功/失败行数。
          </Typography.Text>
          <Space>
            <Upload {...uploadProps}>
              <Button>选择 CSV 文件</Button>
            </Upload>
            <Typography.Text>{fileName ? '已选择：' + fileName : '未选择文件'}</Typography.Text>
            <Button type="primary" loading={importing} onClick={doImport}>开始导入</Button>
          </Space>
          {result && (
            <Alert
              type={result.failed ? 'warning' : 'success'}
              showIcon
              message={'成功 ' + result.inserted + ' 行，失败 ' + result.failed + ' 行（共 ' + result.total + ' 行）'}
              description={
                result.errors && result.errors.length ? (
                  <div>
                    {result.errors.map((e, i) => (
                      <div key={i}>第 {e.line} 行：{e.reason}{e.title ? '（' + e.title + '）' : ''}</div>
                    ))}
                  </div>
                ) : null
              }
            />
          )}
        </Space>
      </Card>

      <Card title="导出筛选条件" size="small">
        <Space wrap>
          <Input
            placeholder="标题关键字"
            allowClear
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ width: 180 }}
          />
          <Input
            placeholder="分类"
            allowClear
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            style={{ width: 140 }}
          />
          <Input
            placeholder="标签（逗号分隔，AND）"
            allowClear
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            style={{ width: 220 }}
          />
          <Select
            placeholder="状态"
            allowClear
            options={STATUS_OPTIONS}
            value={status}
            onChange={setStatus}
            style={{ width: 140 }}
          />
        </Space>
      </Card>

      <Card title="导出内容（CSV）" size="small">
        <Space direction="vertical" style={{ width: '100%' }}>
          <Space wrap>
            <Button type="primary" loading={exporting} onClick={doExport}>同步导出（≤2000 行，立即下载）</Button>
            <Button loading={running} onClick={doAsyncExport}>异步导出（大数据量，分块）</Button>
          </Space>
          {job && (
            <div>
              <Space size="small" wrap>
                <Tag color={job.status === 'done' ? 'green' : 'blue'}>{JOB_STATUS_LABEL[job.status] || job.status}</Tag>
                <Typography.Text>任务 {String(job.jobId).slice(0, 8)}…</Typography.Text>
                <Typography.Text type="secondary">
                  已处理 {job.processed} / {job.total} 行
                </Typography.Text>
              </Space>
              <Progress percent={percent} size="small" status={job.status === 'done' ? 'success' : 'active'} />
            </div>
          )}
        </Space>
      </Card>
    </Space>
  );
}
