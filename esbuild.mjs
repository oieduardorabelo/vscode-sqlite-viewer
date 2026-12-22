import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const isWatch = process.argv.includes('--watch');
const isProduction = process.argv.includes('--production') || process.env.NODE_ENV === 'production';

function copyWasm() {
  const srcWasm = path.resolve('node_modules/sql.js/dist/sql-wasm.wasm');
  const distDir = path.resolve('dist');
  const destWasm = path.join(distDir, 'sql-wasm.wasm');
  fs.mkdirSync(distDir, { recursive: true });
  fs.copyFileSync(srcWasm, destWasm);
  console.log(`[esbuild] copied sql-wasm.wasm -> ${path.relative(process.cwd(), destWasm)}`);
}

const ctx = await esbuild.context({
  entryPoints: { extension: 'src/extension.ts', dbWorker: 'src/db/dbWorker.ts' },
  bundle: true,
  outdir: 'dist',
  format: 'cjs',
  platform: 'node',
  target: 'node18',
  external: ['vscode'],
  sourcemap: !isProduction,
  minify: isProduction,
  logLevel: 'info',
  plugins: [
    {
      name: 'copy-sql-wasm',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length === 0) {
            copyWasm();
          }
        });
      }
    }
  ]
});

if (isWatch) {
  await ctx.watch();
  console.log('[esbuild] watching extension...');
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
