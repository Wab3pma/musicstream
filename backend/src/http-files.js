import { createReadStream, statSync } from 'node:fs'
import { resolve, sep, extname } from 'node:path'

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.json': 'application/json','.webmanifest':'application/manifest+json' }
export function sendFile(reply, request, root, pathname) {
  let filename
  try { filename = resolve(root, `.${decodeURIComponent(pathname)}`) } catch { return reply.code(400).send() }
  if (!filename.startsWith(root.endsWith(sep) ? root : root + sep)) return reply.code(403).send()
  let file
  try { file = statSync(filename); if (!file.isFile()) throw new Error() } catch { return reply.code(404).send() }
  let start = 0, end = file.size - 1
  const header = request.headers.range
  const range = header?.match(/^bytes=(\d*)-(\d*)$/)
  if (header && (!range || !range[1] && !range[2])) return reply.code(416).header('Content-Range', `bytes */${file.size}`).send()
  if (range) {
    if (!range[1]) start = Math.max(0, file.size - Number(range[2]))
    else { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])) }
    if (start > end || start >= file.size) return reply.code(416).header('Content-Range', `bytes */${file.size}`).send()
    reply.code(206).header('Content-Range', `bytes ${start}-${end}/${file.size}`)
  }
  reply.header('Content-Type', mime[extname(filename)] || 'application/octet-stream').header('Content-Length', end - start + 1).header('Accept-Ranges', 'bytes').header('Cache-Control', 'no-cache')
  return request.method === 'HEAD' ? reply.send() : reply.send(createReadStream(filename, { start, end }))
}
