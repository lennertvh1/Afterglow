import { build } from 'esbuild';
import { cp, rm, mkdir, readFile, writeFile } from 'node:fs/promises';
await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
const r = await build({
  entryPoints: ['src/main.jsx'], bundle: true, splitting: true, format: 'esm', outdir: 'dist/assets',
  entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]', assetNames: '[name]-[hash]',
  minify: true, metafile: true, target: ['chrome100', 'firefox110', 'safari16'],
  jsx: 'automatic', jsxImportSource: 'preact', loader: { '.woff2': 'file' },
});
await cp('public', 'dist', { recursive: true });
const [js, meta] = Object.entries(r.metafile.outputs).find(([, v]) => v.entryPoint === 'src/main.jsx');
// The two main fonts load together with the page, so letters do not change shape after a refresh.
const fonts = Object.keys(r.metafile.outputs).filter(f => /-latin-wght-normal-[^/]*\.woff2$/.test(f)).map(f => `<link rel="preload" href="${f.replace('dist', '')}" as="font" type="font/woff2" crossorigin>\n`).join('');
const html = await readFile('src/index.html', 'utf8');
await writeFile('dist/index.html', html.replace('%FONTS%', fonts).replace('%JS%', js.replace('dist', '')).replace('%CSS%', meta.cssBundle.replace('dist', '')));
// The passkey library goes into one file next to the server, so the image needs no node_modules.
await build({ entryPoints: ['own/webauthn.mjs'], bundle: true, platform: 'node', format: 'esm', target: 'node24', minify: true, outfile: 'webauthn.bundle.mjs', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
