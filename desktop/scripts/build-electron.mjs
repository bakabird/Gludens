import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const esmEntries = ['main', 'companion-preview'].map(name => `src/${name}.ts`).filter(existsSync)
const cjsEntries = ['preload', 'companion-preload', 'browser-audio-preload'].map(name => `src/${name}.ts`).filter(existsSync)

rmSync('dist/electron', { recursive: true, force: true })
mkdirSync('dist/native', { recursive: true })
copyFileSync('native/LiteWindow.ps1', 'dist/native/LiteWindow.ps1')
// Browser-only installs can run without Xcode. Invoking the xcrun shim on
// a clean Mac would prompt for developer tools before Lite could open.
if (process.platform === 'darwin' && spawnSync('xcode-select', ['-p']).status === 0) {
  const source = 'native/LiteWindow.swift'
  const binary = 'dist/native/LiteWindow'
  if (!existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs) {
    const result = spawnSync('xcrun', ['swiftc', '-parse-as-library', '-O', source, '-o', binary], {
      env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: '13.0' }, stdio: 'inherit',
    })
    if (result.status !== 0) {
      rmSync(binary, { force: true })
      console.warn('App window capture unavailable. Install Xcode Command Line Tools and rebuild.')
    }
  }
}

await build({
  entryPoints: esmEntries,
  outdir: 'dist/electron',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // The bundled MCP SDK uses CommonJS dependencies for stdio transport.
  banner: { js: "import { createRequire as nodeRequire } from 'node:module'; const require = nodeRequire(import.meta.url);" },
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
