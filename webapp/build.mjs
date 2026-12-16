// Builds the web app into ../public/app: hashed, minified bundles, the CSS
// inlined into index.html, a service worker that caches the shell, and the
// manifest for "Add to home screen".   node build.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { build } from 'esbuild';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
const OUT = path.join(HERE, '../public/app');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const result = await build({
  entryPoints: [path.join(HERE, 'src/main.js')],
  bundle: true, splitting: true, format: 'esm', minify: true, target: 'es2020',
  outdir: path.join(OUT, 'assets'), entryNames: '[name]-[hash]', chunkNames: 'c-[hash]',
  legalComments: 'none', metafile: true, define: { __EMU__: process.argv.includes('--dev') ? 'true' : 'false' }, logLevel: 'warning',
});
const outputs = Object.keys(result.metafile.outputs).map((f) => path.relative(OUT, path.resolve(f)).replace(/\\/g, '/'));
const entry = outputs.find((f) => /assets\/main-/.test(f));
// Chunks the entry imports statically load at start; preload them in parallel.
const startChunks = result.metafile.outputs[Object.keys(result.metafile.outputs).find((k) => k.includes('main-'))]
  .imports.filter((i) => i.kind === 'import-statement').map((i) => path.relative(OUT, path.resolve(i.path)).replace(/\\/g, '/'));

for (const f of fs.readdirSync(path.join(HERE, 'static'))) fs.copyFileSync(path.join(HERE, 'static', f), path.join(OUT, f));

const css = fs.readFileSync(path.join(HERE, 'src/styles.css'), 'utf8').replace(/\n/g, '');
fs.writeFileSync(path.join(OUT, 'index.html'), `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>MAlert · Emergency rides for pregnant women</title>
<meta name="description" content="Call an emergency ride to the hospital from your browser. No app install needed.">
<meta name="theme-color" content="#0A3D24">
<link rel="manifest" href="/app/manifest.webmanifest">
<link rel="icon" href="/app/icon-96.png">
<link rel="apple-touch-icon" href="/app/icon-192.png">
${[entry, ...startChunks].map((f) => `<link rel="modulepreload" href="/app/${f}">`).join('\n')}
<style>${css}</style>
</head><body>
<main id="app"><div class="center muted">Loading MAlert…</div></main>
<noscript><p style="padding:20px">MAlert needs JavaScript. Turn it on, or <a href="/#download">get the app</a>.</p></noscript>
<script type="module" src="/app/${entry}"></script>
</body></html>
`);

fs.writeFileSync(path.join(OUT, 'manifest.webmanifest'), JSON.stringify({
  name: 'MAlert', short_name: 'MAlert', description: 'Emergency rides for pregnant women',
  start_url: '/app/', scope: '/app/', display: 'standalone', background_color: '#F6F8F7', theme_color: '#0A3D24',
  icons: [{ src: '/app/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/app/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
}));

// The shell is cached on first visit; later visits open with no download.
const shell = ['/app/', '/app/manifest.webmanifest', '/app/icon-96.png', '/app/icon-192.png', ...outputs.filter((f) => f.endsWith('.js')).map((f) => '/app/' + f)];
const version = crypto.createHash('sha1').update(shell.join() + fs.readFileSync(path.join(OUT, 'index.html'))).digest('hex').slice(0, 10);
fs.writeFileSync(path.join(OUT, 'sw.js'), `const V='malert-${version}',SHELL=${JSON.stringify(shell)};
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n!==V).map(n=>caches.delete(n)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const r=e.request,u=new URL(r.url);if(r.method!=='GET'||u.origin!==location.origin||!u.pathname.startsWith('/app/'))return;
if(r.mode==='navigate'){e.respondWith(fetch(r).then(res=>{const c=res.clone();caches.open(V).then(x=>x.put('/app/',c));return res}).catch(()=>caches.match('/app/')));return}
e.respondWith(caches.match(r).then(m=>m||fetch(r).then(res=>{if(res.ok){const c=res.clone();caches.open(V).then(x=>x.put(r,c))}return res})))});
`);

// Sizes as sent over the network (gzip).
let total = 0;
const gz = (f) => zlib.gzipSync(fs.readFileSync(path.join(OUT, f)), { level: 9 }).length;
const rows = ['index.html', ...[entry, ...startChunks]].map((f) => { const g = gz(f); total += g; return `  ${f.padEnd(34)} ${(g / 1024).toFixed(1)} KB`; });
console.log('First load (gzip):\n' + rows.join('\n') + `\n  ${'TOTAL'.padEnd(34)} ${(total / 1024).toFixed(1)} KB`);
const lazy = outputs.filter((f) => f.endsWith('.js') && f !== entry && !startChunks.includes(f));
if (lazy.length) console.log('Loaded only when needed:\n' + lazy.map((f) => `  ${f.padEnd(34)} ${(gz(f) / 1024).toFixed(1)} KB`).join('\n'));
