// Probe the CloudBase MCP server over stdio: initialize + tools/list
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const profileDir = 'C:/Users/linqi/.dsh/profiles/web';
const launchScript = path.join(profileDir, 'node_modules/@cloudbase/dsh-plugin/scripts/mcp-launch.mjs');

const child = spawn(process.execPath, [launchScript], {
  cwd: profileDir,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, NO_COLOR: '1' },
});

let buf = '';
let stage = 0;
const timeout = setTimeout(() => {
  console.error('TIMEOUT after 25s, stage=' + stage + ' buf=' + buf.slice(-500));
  child.kill();
  process.exit(1);
}, 25000);

function send(obj) {
  child.stdin.write(JSON.stringify(obj) + '\n');
}

child.stdout.on('data', (d) => {
  buf += d.toString();
  const lines = buf.split('\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    const s = line.trim();
    if (!s) continue;
    let msg;
    try { msg = JSON.parse(s); } catch { continue; }
    if (msg.id === 1) {
      stage = 1;
      console.log('INITIALIZE_OK server=' + JSON.stringify(msg.result?.serverInfo || msg.result?.protocolVersion || null));
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    } else if (msg.id === 2) {
      stage = 2;
      const tools = msg.result?.tools || [];
      console.log('TOOLS_COUNT=' + tools.length);
      for (const t of tools) console.log('TOOL: ' + t.name + ' | ' + (t.description || '').slice(0, 90).replace(/\s+/g, ' '));
      clearTimeout(timeout);
      child.kill();
      process.exit(0);
    }
  }
});

child.stderr.on('data', (d) => {
  const s = d.toString();
  if (/error|fail/i.test(s)) console.error('STDERR: ' + s.slice(0, 300).replace(/\s+/g, ' '));
});

child.on('exit', (code) => {
  if (stage < 2) {
    console.error('EXIT code=' + code + ' stage=' + stage);
    clearTimeout(timeout);
    process.exit(2);
  }
});

send({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'probe', version: '1.0.0' },
  },
});
