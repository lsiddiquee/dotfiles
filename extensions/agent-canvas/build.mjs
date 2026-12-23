import { build } from 'esbuild';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { proposalSchemaV1, proposalSchemaV2 } from './src/proposal.mjs';

await rm(new URL('./dist', import.meta.url), { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['src/extension.mjs'], outfile: 'dist/extension.cjs',
  bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], target: 'node20',
});
await build({
  entryPoints: { review: 'src/webview.jsx' }, outdir: 'dist/webview',
  bundle: true, platform: 'browser', format: 'esm',
  minify: true, target: 'es2022', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
await mkdir('schemas', { recursive: true });
for (const [version, schema] of [[1, proposalSchemaV1], [2, proposalSchemaV2]]) {
  await writeFile(`schemas/proposal.v${version}.schema.json`, `${JSON.stringify(z.toJSONSchema(schema), null, 2)}\n`);
}
