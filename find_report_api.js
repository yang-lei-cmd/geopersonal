const https = require('https');

// Search for ai_report or report-related patterns in app.js
https.get({hostname: 'www.xunlingai.com', path: '/static/js/app.60f26f06.js', timeout: 15000}, (res) => {
  let d = '';
  res.on('data', c => d += c);
  res.on('end', () => {
    // Look for ai_report route
    const idx = d.indexOf('ai_report');
    if (idx >= 0) {
      console.log('=== ai_report context ===');
      console.log(d.substring(Math.max(0, idx-300), Math.min(d.length, idx+500)));
    } else {
      console.log('ai_report not found in JS bundle');
    }
    
    // Look for getAiReport or fetchAiReport
    const fnIdx = d.indexOf('getAiReport');
    if (fnIdx >= 0) {
      console.log('=== getAiReport context ===');
      console.log(d.substring(Math.max(0, fnIdx-100), Math.min(d.length, fnIdx+400)));
    }
    
    // Look for report code parameter pattern
    const patterns = ['/report', '?code=', 'reportCode', 'report_code'];
    for (const p of patterns) {
      const re = new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      let m;
      while ((m = re.exec(d)) !== null && m.index < 50000) {
        console.log(`Pattern [${p}] at ${m.index}: ...${d.substring(Math.max(0,m.index-60), Math.min(d.length, m.index+p.length+60))}...`);
      }
    }
  });
}).on('error', e => console.log('Error:', e.message));
