// Builds dist/time-demo.html: one self-contained page (HTML + CSS + JS inlined) that runs the
// whole prototype in the browser against mock Halo data. Usage: npm run build:demo
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const shim = (name) => path.join(__dirname, 'shims', name);

(async () => {
  const result = await esbuild.build({
    entryPoints: [path.join(__dirname, 'entry.js')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    alias: { fs: shim('empty.js'), path: shim('path.js'), crypto: shim('crypto.js'), dotenv: shim('dotenv.js') },
    define: {
      __dirname: '"/"',
      'process.env': JSON.stringify({ AUTH_MODE: 'mock', HALO_MODE: 'mock', HALO_CACHE_SECONDS: '0', PROXY_HALO_TEAMS: 'Project Managers' }),
    },
  });
  const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const css = fs.readFileSync(path.join(root, 'public', 'styles.css'), 'utf8');
  let html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

  // The app shell's <body> content, minus its own stylesheet/script tags.
  const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'))
    .replace(/<link[^>]*fonts\.g[^>]*>/g, '')
    .replace(/<script[^>]*src="\/app\.js"[^>]*><\/script>/, '');

  const demoCss = `
:root{color-scheme:light}
body{background:var(--off)}
#demoLogin{position:fixed;inset:0;z-index:200;overflow-y:auto;display:flex;justify-content:center;align-items:flex-start;padding:48px 16px;background:linear-gradient(180deg,var(--green) 0,var(--teal) 220px,var(--dark) 460px)}
#demoLogin .demo-hint{color:var(--teal)!important}
#demoLogin .demo-error{color:var(--danger)}
#demoLogin .demo-reset{margin-top:0;font-size:13px}
#demoLogin .demo-reset .link-btn{padding:0;font-size:13px}`;

  const logo = 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'public', 'assets', 'sparkhound-logo-white.png')).toString('base64');
  const inlineAssets = (t) => t.split('/assets/sparkhound-logo-white.png').join(logo);
  const font = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600&display=swap">';

  const out = `<title>Sparkhound Time Demo</title>
${font}
<meta name="claude:viewport-fit-sides" content="cover">
<style>${css}${demoCss}</style>
<div id="demoLogin" hidden></div>
${inlineAssets(body)}
<script>${inlineAssets(js)}</script>
`;
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'dist', 'time-demo.html'), out);
  console.log(`dist/time-demo.html  ${(out.length / 1024).toFixed(0)} KB`);
})().catch((e) => { console.error(e); process.exit(1); });
