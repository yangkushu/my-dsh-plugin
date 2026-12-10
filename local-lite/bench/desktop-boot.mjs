// Bridge for the bundled Desktop 0.2.2-rc.1 CLI: the isolated profile's
// loader can miss in-box packages in app.asar. Retry those exact imports
// from the bundled CLI's own resolution anchor; do not replace any plugins.
import { registerHooks } from 'node:module'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const resources = process.env.BENCH_RESOURCES
const runtime = join(resources, 'app.asar', 'dsh')
const parentURL = pathToFileURL(join(runtime, 'node_modules/@deepseek-ai/dsh/lib/bin.js')).href
const profileRoot = join(process.env.DSH_HOME, 'profiles') + sep
registerHooks({ resolve(specifier, context, next) {
  try {
    return next(specifier, context)
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('@deepseek-ai/') ||
        !context.parentURL?.startsWith('file:') || !fileURLToPath(context.parentURL).startsWith(profileRoot)) throw error
    return next(specifier, { ...context, parentURL })
  }
} })

const { runDesktopCli } = await import(pathToFileURL(join(runtime, 'node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')))
await runDesktopCli(runtime, join(resources, 'runtime'))
