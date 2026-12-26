import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'

const esmEntries = ['main', 'companion-preview'].map(name => `src/${name}.ts`).filter(existsSync)
const cjsEntries = ['preload', 'companion-preload', 'browser-audio-preload'].map(name => `src/${name}.ts`).filter(existsSync)

rmSync('dist/electron', { recursive: true, force: true })

await build({
  entryPoints: esmEntries,
  outdir: 'dist/electron',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['electron'],
  sourcemap: true,
})

await build({
  entryPoints: cjsEntries,
  outdir: 'dist/electron',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['electron'],
  sourcemap: true,
})

mkdirSync('dist/electron', { recursive: true })
copyFileSync('src/browser-audio.html', 'dist/electron/browser-audio.html')
writeFileSync('dist/electron/package.json', JSON.stringify({ type: 'module' }, null, 2) + '\n')
