const asar = require('asar');
const fs = require('fs');

const asarPath = 'D:\\DeepSeek Harness\\resources\\app.asar';
const entries = asar.getJson(asarPath, '/');
const agentKeys = Object.keys(entries).filter(k => 
  k.includes('agent') || k.includes('context') || k.includes('inject') || k.includes('tool_call')
);
console.log('Agent/context related paths in app.asar:');
agentKeys.forEach(k => console.log('  ', k));
console.log('\n--- Total files:', Object.keys(entries).length);
