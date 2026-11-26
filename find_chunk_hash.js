const https = require('https');

// Fetch app.js to find chunk hash mapping for "36bb" and report API
https.get({hostname: 'www.xunlingai.com', path: '/static/js/app.60f26f06.js', timeout: 15000}, (res) => {
  let d = '';
  res.on('data', c => d += c);
  res.on('end', () => {
    // Find chunk hash map near the "36bb" entry
    const idx = d.indexOf('"36bb"');
    if (idx >= 0) {
      // Look backwards for the chunk hash map definition
      const start = Math.max(0, idx - 3000);
      const context = d.substring(start, Math.min(d.length, idx + 300));
      // Extract hash for 36bb
      const hashMatch = context.match(/"36bb"\s*:\s*"([^"]+)"/);
      if (hashMatch) {
        console.log('Chunk 36bb hash:', hashMatch[1]);
      }
      
      // Also search for report-related API calls in this section
      const apiPattern = /(url["']?\s*[:=]\s*["'][^"'{]*?(?:report|ai_report)[^"']*)/gi;
      let m;
      while ((m = apiPattern.exec(context)) !== null) {
        console.log('API URL found:', m[1]);
      }
    }
    
    // Search entire file for any pattern that looks like an AI report API call
    // Look for getAiReportDetail or similar function names
    const fnPatterns = ['getAiReport', 'fetchAiReport', 'aiReportGet', 'reportDetail'];
    for (const fp of fnPatterns) {
      let i = d.indexOf(fp);
      while (i >= 0) {
        const ctx = d.substring(Math.max(0,i-80), Math.min(d.length,i+300));
        console.log(`\n[${fp}] at ${i}: ${ctx.substring(0,400)}`);
        i = d.indexOf(fp, i + fp.length);
      }
    }
  });
}).on('error', e => console.log('Error:', e.message));
