const { app, protocol, net } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { existsSync, statSync } = require('node:fs')
const { Readable, PassThrough } = require('node:stream')
const { handleAlibabaTts } = require('./relay/alibaba-tts.cjs')
const { resolveDesktopResources } = require('./desktop-resources.cjs')

/**
 * Production Stage loader. Instead of `file://` (which has no origin and would
 * break both `localStorage` and the history router), the built renderer is
 * served under a fixed, standard, secure custom scheme: `aisling://stage`.
 *
 * `registerStageScheme` must run before `app.whenReady()`; `registerStageProtocol`
 * must run after it. Both are idempotent.
 */
const SCHEME = 'aisling'
const HOST = 'stage'

function resolveStageDist() {
  return resolveDesktopResources({ isPackaged: Boolean(app?.isPackaged) }).stageDistDir
}

function isBuiltRendererAvailable(stageDist = resolveStageDist()) {
  return existsSync(path.join(stageDist, 'index.html'))
}

function buildStageUrl() {
  return `${SCHEME}://${HOST}/`
}

function registerStageScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ])
}

function resolveAssetPath(requestUrl, stageDist = resolveStageDist()) {
  const url = new URL(requestUrl)
  let pathname = decodeURIComponent(url.pathname)
  if (pathname === '' || pathname === '/')
    pathname = '/index.html'
  const relative = pathname.replace(/^\/+/, '')
  const root = path.resolve(stageDist)
  const filePath = path.resolve(root, relative)
  const rel = path.relative(root, filePath)
  if (rel.startsWith('..') || path.isAbsolute(rel))
    return undefined
  return filePath
}

async function handleStageRequest(request) {
  try {
    const url = new URL(request.url)
    if (url.hostname === HOST && url.pathname === '/api/relay/alibaba-tts')
      return await handleSpeechRequest(request)
    if (url.hostname === HOST && url.pathname === '/api/relay/web-search') {
      const query = url.searchParams.get('q')?.trim() ?? ''
      if (!query || query.length > 500)
        return new Response('Search query must be 1–500 characters.', { status: 400 })
      try {
        const upstream = await fetch(`https://lite.duckduckgo.com/lite/?${new URLSearchParams({ q: query })}`, { signal: AbortSignal.timeout(10000) })
        return new Response(await upstream.text(), { status: upstream.status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      }
      catch {
        return new Response('Could not reach DuckDuckGo Lite.', { status: 502 })
      }
    }
    const stageDist = resolveStageDist()
    let filePath = resolveAssetPath(request.url, stageDist)
    if (!filePath || !existsSync(filePath) || statSync(filePath).isDirectory()) {
      // Unknown paths fall back to the SPA shell so client-side routes work.
      filePath = path.join(stageDist, 'index.html')
    }
    return net.fetch(pathToFileURL(filePath).toString())
  }
  catch {
    return new Response('Not found', { status: 404 })
  }
}

/** Adapt Electron's Fetch protocol to the existing HTTP relay without opening a server. */
async function handleSpeechRequest(request) {
  const input = Object.assign(Readable.from([Buffer.from(await request.arrayBuffer())]), { method: request.method })
  const body = new PassThrough()
  const stream = Readable.toWeb(body)
  return new Promise((resolve, reject) => {
    const output = Object.assign(body, {
      headersSent: false,
      writeHead(status, headers) {
        this.headersSent = true
        resolve(new Response(stream, { status, headers }))
        return this
      },
    })
    const abort = () => { body.destroy(); reject(new Error('Speech request cancelled')) }
    request.signal.addEventListener('abort', abort, { once: true })
    body.once('close', () => request.signal.removeEventListener('abort', abort))
    if (request.signal.aborted) { abort(); return }
    void handleAlibabaTts(
      /** @type {import('node:http').IncomingMessage} */ (/** @type {unknown} */ (input)),
      /** @type {import('node:http').ServerResponse} */ (/** @type {unknown} */ (output)),
    ).catch(error => { body.destroy(error); reject(error) })
  })
}

let protocolRegistered = false

function registerStageProtocol() {
  if (protocolRegistered)
    return
  protocolRegistered = true
  protocol.handle(SCHEME, handleStageRequest)
}

module.exports = {
  SCHEME,
  HOST,
  get STAGE_DIST() { return resolveStageDist() },
  resolveStageDist,
  resolveAssetPath,
  isBuiltRendererAvailable,
  buildStageUrl,
  registerStageScheme,
  registerStageProtocol,
}
