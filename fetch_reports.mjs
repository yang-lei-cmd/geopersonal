// Fetch xunlingai AI reports via their likely API
const codes = [
  'LBZfBG3icu4u9b-AKPPKjA',
  'Ef43RgDfgO_7JGrFYL_i9w',
  'n7UH4KYPY3Ic5up9nuistw'
];

const apiBase = 'https://home.xunlingai.com/api';

for (const code of codes) {
  console.log(`Fetching report for code: ${code}`);
  const urls = [
    `${apiBase}/report?code=${code}`,
    `${apiBase}/ai_report/${code}`,
    `${apiBase}/v1/report?code=${code}`,
    `https://www.xunlingai.com/api/report?code=${code}`,
    `https://api.xunlingai.com/v1/ai_report?code=${code}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { timeout: 10000 });
      const text = await res.text();
      if (text && text.length > 100) {
        console.log(`SUCCESS ${url}:`);
        console.log(text.substring(0, 800));
        console.log('---');
        break;
      }
    } catch (e) {
      // silently continue
    }
  }
}

// Try fetching main page source to find JS bundle URLs
console.log('\n--- Fetching homepage for JS bundle discovery ---');
try {
  const res = await fetch('https://www.xunlingai.com/', { timeout: 10000 });
  const html = await res.text();
  const jsMatches = html.match(/src="([^"]+\.js[^"]*)"/g) || [];
  const cssMatches = html.match(/href="([^"]+\.css[^"]*)"/g) || [];
  console.log('JS bundles:', jsMatches.map(m => m.replace(/src="|"$/g, '')));
  console.log('CSS bundles:', cssMatches.map(m => m.replace(/href="|"$/g, '')));
} catch (e) {
  console.log('Homepage fetch failed:', e.message);
}
