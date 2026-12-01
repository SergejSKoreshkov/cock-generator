// Bundles src/main.ts and inlines it (plus the sponsor logo) into one self-contained dist/index.html.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';

const r = await build({ entryPoints: ['src/main.ts'], bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, legalComments: 'none' });
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const logo = 'data:image/png;base64,' + readFileSync('assets/cr_logo_white.png').toString('base64');
const html = readFileSync('index.template.html', 'utf8')
  .replaceAll('__CR_LOGO__', logo)
  .replace('<script>/*BUNDLE*/</script>', () => `<script>${js}</script>`);
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', html);
writeFileSync('dist/.nojekyll', '');
console.log(`dist/index.html ${(html.length / 1024).toFixed(0)} KB`);
