// One-file panel build (design §3.2, D4): bundles src/panel/** into dist/panel.html with the
// script and the styles inline, then refuses any reference that would leave the frame.
//
//   node scripts/build-panel.mjs           one build, minified
//   node scripts/build-panel.mjs --watch   rebuild on change, not minified
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PANEL = join(ROOT, 'src/panel')
const TEMPLATE = join(PANEL, 'index.html')
const STYLES = ['base.css', 'canvas.css', 'list.css'].map((name) => join(PANEL, 'styles', name))
const OUT = join(ROOT, 'dist/panel.html')
const CSS_MARKER = '/*__PANEL_CSS__*/'
const JS_MARKER = '/*__PANEL_JS__*/'

const watch = process.argv.includes('--watch')
const minify = !watch

function viewsPresent() {
  return {
    canvas: existsSync(join(PANEL, 'canvas/index.ts')),
    list: existsSync(join(PANEL, 'list/index.ts'))
  }
}

/** The synthesized entry (G1): each view folder that exists registers itself, then start(). */
function entry() {
  const views = viewsPresent()
  const lines = []
  if (views.canvas) lines.push("import './canvas/index'")
  if (views.list) lines.push("import './list/index'")
  if (watch) lines.push(`import '${WATCH_MODULE}'`)
  lines.push("import { start } from './main'", 'start()')
  return lines.join('\n') + '\n'
}

/** Watch mode: a virtual, empty module that registers the template and the stylesheets as
 *  watch files, so editing them rebuilds too (design §3.2 step 8). */
const WATCH_MODULE = 'panel-watch-files'
const watchFilesPlugin = {
  name: 'panel-watch-files',
  setup(build) {
    build.onResolve({ filter: /^panel-watch-files$/ }, () => ({ path: WATCH_MODULE, namespace: 'panel-watch' }))
    build.onLoad({ filter: /.*/, namespace: 'panel-watch' }, () => ({
      contents: '',
      loader: 'js',
      watchFiles: [TEMPLATE, ...STYLES]
    }))
  }
}

/** A runtime import of an `orca` module in panel code is a bug (E1): the frame API is a global. */
const noOrcaRuntime = {
  name: 'no-orca-runtime-import',
  setup(build) {
    build.onResolve({ filter: /^orca(\/|$)/ }, (args) => ({
      errors: [
        {
          text: `runtime import of '${args.path}' in panel code; use \`import type\` (the frame API is the global \`orca\`)`
        }
      ]
    }))
  }
}

async function buildCss() {
  const parts = STYLES.filter((file) => existsSync(file)).map((file) => readFileSync(file, 'utf8'))
  const { code, warnings } = await esbuild.transform(parts.join('\n'), { loader: 'css', minify })
  printWarnings(warnings)
  return code
}

function printWarnings(warnings = []) {
  for (const w of warnings) {
    console.warn(`warning: ${w.location ? `${w.location.file}:${w.location.line}: ` : ''}${w.text}`)
  }
}

/** A failed build leaves no output behind, so Orca never loads a stale or partial panel. */
function removeOutput() {
  rmSync(OUT, { force: true })
  rmSync(`${OUT}.tmp`, { force: true })
}

/** Design §3.2 step 6: anything that would load from outside the file fails the build. */
function verify(html) {
  const problems = []
  const check = (pattern, what) => {
    const match = html.match(pattern)
    if (match) problems.push(`${what}: ${match[0].slice(0, 80)}`)
  }
  check(/<link\b/i, '<link>')
  check(/<script\b[^>]*\bsrc\s*=/i, '<script src>')
  check(/<(?:img|source)\b[^>]*\bsrc\s*=\s*(?!["']?data:)[^>]*>/i, '<img>/<source> with a non-data src')
  check(/@import\b/i, '@import')
  check(/url\(\s*(?!["']?data:)/i, 'url() not followed by data:')
  check(/@font-face\b/i, '@font-face')
  check(/\bsrcset\s*=/i, 'srcset')
  check(/<(?:iframe|object|embed|video|audio|base)\b/i, '<iframe|object|embed|video|audio|base>')
  check(/image-set\(/i, 'image-set()')
  // Network APIs in the script: the frame has no network (S1, FR-PLUGIN-07).
  check(/\bfetch\(/, 'fetch(')
  check(/\bXMLHttpRequest\b/, 'XMLHttpRequest')
  check(/\bWebSocket\b/, 'WebSocket')
  check(/\bEventSource\b/, 'EventSource')
  check(/\bsendBeacon\b/, 'sendBeacon')
  return problems
}

async function emit(js) {
  const css = await buildCss()
  const template = readFileSync(TEMPLATE, 'utf8')
  if (template.split(CSS_MARKER).length !== 2 || template.split(JS_MARKER).length !== 2) {
    throw new Error('src/panel/index.html must contain exactly one CSS and one JS marker')
  }
  // `<!--`, `<script` and `</script` would change how the HTML parser reads the inline script;
  // `\x3C` is `<` inside JS strings, templates and regular expressions alike.
  const safeJs = js.replace(/<(?=!--|\/?script)/gi, '\\x3C')
  // The escape is only safe inside strings, templates and regexes: `i<scriptCount` in code would
  // become a syntax error. Parse the inlined script once and fail the build if it no longer parses.
  try {
    await esbuild.transform(safeJs, { loader: 'js', logLevel: 'silent' })
  } catch (error) {
    const detail = error?.errors?.[0]?.text ?? String(error?.message ?? error)
    throw new Error(`the inlined script does not parse after escaping <!--, <script, </script: ${detail}`)
  }
  const safeCss = css.replace(/<\/style/gi, '<\\/style')
  // Function replacers: a `$` in the bundle must not be read as a replacement pattern.
  const html = template.replace(CSS_MARKER, () => safeCss).replace(JS_MARKER, () => safeJs)
  const problems = verify(html)
  if (problems.length > 0) {
    throw new Error(`dist/panel.html would load from outside the file:\n  ${problems.join('\n  ')}`)
  }
  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(`${OUT}.tmp`, html)
  renameSync(`${OUT}.tmp`, OUT)
  const views = viewsPresent()
  const yes = (flag) => (flag ? 'yes' : 'no')
  console.log(
    `panel.html ${Buffer.byteLength(html)} bytes views: canvas=${yes(views.canvas)} list=${yes(views.list)}`
  )
}

function options() {
  return {
    stdin: { contents: entry(), resolveDir: PANEL, loader: 'ts', sourcefile: 'panel-entry.ts' },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    write: false,
    minify,
    sourcemap: false,
    legalComments: 'none',
    tsconfigRaw: '{}',
    logLevel: 'silent',
    plugins: [noOrcaRuntime]
  }
}

function report(error) {
  const messages = error?.errors?.length
    ? error.errors.map((e) => `${e.location ? `${e.location.file}:${e.location.line}: ` : ''}${e.text}`)
    : [String(error?.message ?? error)]
  console.error(`build failed:\n  ${messages.join('\n  ')}`)
}

if (!watch) {
  try {
    const result = await esbuild.build(options())
    printWarnings(result.warnings)
    await emit(result.outputFiles[0].text)
  } catch (error) {
    printWarnings(error?.warnings)
    report(error)
    removeOutput()
    process.exit(1)
  }
} else {
  const emitOnEnd = {
    name: 'emit-panel-html',
    setup(build) {
      build.onEnd(async (result) => {
        printWarnings(result.warnings)
        if (result.errors.length > 0) {
          report({ errors: result.errors })
          removeOutput()
          return
        }
        try {
          await emit(result.outputFiles[0].text)
        } catch (error) {
          report(error)
          removeOutput()
        }
      })
    }
  }
  const base = options()
  const context = await esbuild.context({ ...base, plugins: [...base.plugins, watchFilesPlugin, emitOnEnd] })
  await context.watch()
  console.log('watching src/panel (Ctrl-C to stop)')
}
