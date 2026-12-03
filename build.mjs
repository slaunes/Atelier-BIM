import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dwgEnginePlugin } from './src/cad/dwg-build.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const dependencies = process.env.ATELIER_DEPENDENCIES ?? join(root, 'node_modules');
const load = createRequire(import.meta.url);
const { build } = load(join(dependencies, 'esbuild'));
const read = (path, encoding) => readFile(join(root, path), encoding);
const dependencyFile = (path) => readFile(join(dependencies, path));

const [html, css, font, javascript] = await Promise.all([
  read('src/index.html', 'utf8'),
  read('src/style.css', 'utf8'),
  dependencyFile('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'),
  build({
    absWorkingDir: root,
    entryPoints: ['src/main.js'],
    bundle: true,
    write: false,
    format: 'iife',
    minify: true,
    loader: { '.wasm': 'dataurl' },
    plugins: [dwgEnginePlugin(dependencies)],
    legalComments: 'inline',
    nodePaths: [dependencies],
    target: ['chrome109', 'firefox115', 'safari16.4'],
  }),
]);

const style = css.replace('__INTER_FONT__', 'data:font/woff2;base64,' + font.toString('base64'));
const script = javascript.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const page = html
  .replace('<!-- APP_STYLE -->', () => '<style>\n' + style + '\n</style>')
  .replace('<!-- APP_SCRIPT -->', () => '<script>\n' + script + '\n</script>');
await writeFile(join(root, 'Atelier-BIM.html'), page);

const licenseDirectory = join(root, 'licences');
await mkdir(licenseDirectory, { recursive: true });
for (const [name, path] of [
  ['Three.js.txt', 'three/LICENSE'],
  ['Lucide.txt', 'lucide/LICENSE'],
  ['Inter.txt', '@fontsource-variable/inter/LICENSE'],
  ['Web-IFC.txt', 'web-ifc/LICENSE.md'],
  ['Acad-Rust.txt', '@njbestway/acad-rust-converter/LICENSE'],
  ['Acad-Rust-Notice.txt', '@njbestway/acad-rust-converter/NOTICE'],
  ['Dxf-Parser.txt', 'dxf-parser/LICENSE'],
]) {
  await writeFile(join(licenseDirectory, name), await dependencyFile(path));
}
