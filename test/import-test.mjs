import { BASE } from './_env.mjs';

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const t = await r.text();
  let j = null;
  try { j = JSON.parse(t); } catch (e) { /* ignore */ }
  return { status: r.status, json: j };
}

(async () => {
  const login = await post('/api-login', { username: process.env.QA_ADMIN_USER || 'admin', password: process.env.QA_ADMIN_PASSWORD || '' });
  const token = login.json.token;

  const csv = [
    'title,category,tags,status,body',
    '导入验收-有效行,批量导入,"甲,乙",draft,这是通过 CSV 导入的正文',
    ',批量导入,,draft,这一行没有标题应当失败'
  ].join('\n');

  const imp = await post('/api-admin', { action: 'import_csv', token, csv });
  console.log('IMPORT', JSON.stringify(imp, null, 2));

  const list = await post('/api-admin', { action: 'content_list', token, keyword: '导入验收-有效行' });
  console.log('LIST_AFTER_IMPORT', JSON.stringify(list.json.data, null, 2));

  const exp = await post('/api-admin', { action: 'export_csv', token, keyword: '导入验收-有效行' });
  console.log('EXPORT_AFTER_IMPORT', JSON.stringify({ count: exp.json.data.count, row: exp.json.data.csv.split(/\r?\n/)[1] || '' }, null, 2));

  process.exit(0);
})();
