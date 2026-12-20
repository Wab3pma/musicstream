import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('./dist/', import.meta.url))
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.json': 'application/json', '.webmanifest':'application/manifest+json' }
const port = Number(process.env.MUSICSTREAM_PREVIEW_PORT || 4173)
createServer((request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405); response.end(); return }
  let filename
  try { const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); filename = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`) } catch { response.writeHead(400); response.end(); return }
  if (!filename.startsWith(root.endsWith(sep) ? root : root + sep)) { response.writeHead(403); response.end(); return }
  let file
  try { file = statSync(filename); if (!file.isFile()) throw new Error() } catch { response.writeHead(404); response.end('Not found'); return }
  const headers = { 'Content-Type': mime[extname(filename)] || 'application/octet-stream', 'Content-Length': file.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' }
  const range = request.headers.range?.match(/^bytes=(\d*)-(\d*)$/)
  let start = 0, end = file.size - 1
  if (range) {
    if (!range[1] && range[2]) start = Math.max(0, file.size - Number(range[2]))
    else { start = Number(range[1] || 0); if (range[2]) end = Math.min(end, Number(range[2])) }
    if (start > end || start >= file.size) { response.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); response.end(); return }
    headers['Content-Range'] = `bytes ${start}-${end}/${file.size}`; headers['Content-Length'] = end - start + 1
  }
  response.writeHead(range ? 206 : 200, headers)
  if (request.method === 'HEAD') response.end()
  else createReadStream(filename, { start, end }).on('error', () => response.destroy()).pipe(response)
}).listen(port, '127.0.0.1', () => console.log(`Local: http://127.0.0.1:${port}/`))
