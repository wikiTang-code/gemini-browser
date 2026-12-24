import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

export const CONFIG_DIR = join(homedir(), '.config', 'orca-gemini-browser')

function configFile(env = process.env) {
  return env.GEMINI_BROWSER_CONFIG_FILE || join(CONFIG_DIR, 'config.json')
}

export function readConfig(env = process.env) {
  try {
    const raw = JSON.parse(readFileSync(configFile(env), 'utf8'))
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function expandHome(p, home = homedir()) {
  const s = String(p || '').trim()
  if (!s) return ''
  if (s === '~') return home
  if (s.startsWith('~/') || s.startsWith('~\\')) return join(home, s.slice(2))
  return isAbsolute(s) ? s : ''
}

export function resolveDataDir(env = process.env, cfg = readConfig(env)) {
  const fromEnv = expandHome(env.GEMINI_BROWSER_DATA_DIR)
  if (fromEnv) return fromEnv
  const fromCfg = expandHome(cfg.dataDir)
  if (fromCfg) return fromCfg
  return CONFIG_DIR
}

/**
 * Explicit proxy override only. Returning '' lets Chrome inherit Windows/macOS
 * system proxy automatically (zero-config when user switches proxy ports).
 */
export function resolveProxyServer(env = process.env, cfg = readConfig(env)) {
  const candidates = [
    env.GEMINI_PROXY_SERVER,
    cfg.proxyServer,
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
  ]
  for (const c of candidates) {
    const v = String(c || '').trim()
    if (v) return v
  }
  return ''
}

export function resolvePaths(env = process.env) {
  const cfg = readConfig(env)
  const dataDir = resolveDataDir(env, cfg)
  return {
    configDir: CONFIG_DIR,
    dataDir,
    proxyServer: resolveProxyServer(env, cfg),
    chromeProfileDir: join(dataDir, 'chrome-profile'),
    chromeCacheDir: join(dataDir, 'chrome-cache'),
    engineStateFile: join(dataDir, 'engine.json'),
    readyFile: join(dataDir, 'headless-ready.json'),
    historyCacheFile: join(dataDir, 'history-cache.json'),
    mcpEntryFile: join(CONFIG_DIR, 'mcp-entry.json'),
  }
}

export function configFileExists(env = process.env) {
  return existsSync(configFile(env))
}
