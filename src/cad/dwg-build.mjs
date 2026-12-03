import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export function dwgEnginePlugin(dependencies) {
  const directory = join(dependencies, '@njbestway/acad-rust-converter/dist');
  return {
    name: 'atelier-dwg-engine',
    setup(build) {
      build.onResolve({ filter: /^atelier:dwg-(engine|writer)$/ }, ({ path }) => ({
        path: path.slice('atelier:dwg-'.length),
        namespace: 'atelier-dwg',
      }));
      build.onLoad({ filter: /.*/, namespace: 'atelier-dwg' }, async ({ path }) => {
        if (path === 'writer') {
          const wasm = await readFile(fileURLToPath(new URL('./dwg-writer/atelier_dwg_writer.wasm', import.meta.url)));
          return { contents: 'export const gzipWasm = ' + JSON.stringify(gzipSync(wasm, { level: 9 }).toString('base64')) + ';', loader: 'js' };
        }
        const wasm = await readFile(join(directory, 'acad-rust_bg.wasm'));
        const compressed = gzipSync(wasm, { level: 9 }).toString('base64');
        return {
          contents: [
            'export { transcodeDwgToDxf } from "./acad-rust-converter-main-thread.js";',
            'export const gzipWasm = ' + JSON.stringify(compressed) + ';',
          ].join('\n'),
          loader: 'js',
          resolveDir: directory,
        };
      });
    },
  };
}
