// 调试服务持有已登录的浏览器，只接受本机客户端请求。
import { createServer } from 'node:http'
import { describeError } from '../lib/log.js'

function json(res, code, body) {
  const text = JSON.stringify(body, null, 1)
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(text)
}

export function createDevServer(routes, log) {
  return createServer(async (req, res) => {
    const port = req.socket.localPort
    const { host, origin } = req.headers
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host) ||
        (origin !== undefined && origin !== `http://${host}`)) {
      return json(res, 403, { error: '仅接受本机同源请求' })
    }
    const path = req.url.split('?')[0]
    if (!Object.hasOwn(routes, path)) return json(res, 404, { error: 'no route' })
    let body = {}
    if (req.method === 'POST') {
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return json(res, 415, { error: '需要 application/json' })
      }
      try {
        const chunks = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 1024 * 1024) return json(res, 413, { error: '请求体超过 1 MiB' })
          chunks.push(chunk)
        }
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
      } catch {
        return json(res, 400, { error: '需要有效的 JSON 对象' })
      }
    } else if (req.method !== 'GET' || !['/status', '/pages'].includes(path)) {
      return json(res, 405, { error: '请使用 POST' })
    }
    try {
      const result = await routes[path](body)
      return json(res, 200, result)
    } catch (err) {
      log.error(`${path} 失败：${describeError(err)}`)
      return json(res, 500, { error: describeError(err) })
    }
  })
}
