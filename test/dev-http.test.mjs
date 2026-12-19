import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createDevServer } from './dev-http.mjs'
import { createLog } from '../lib/log.js'

test('本地调试接口拒绝跨站请求、非 JSON、无效请求体和有副作用的 GET', async t => {
  const calls = []
  const server = createDevServer({
    '/status': () => ({ ok: true }),
    '/run': body => { calls.push(body); return { ok: true } },
  }, createLog())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  const post = (body, headers) => fetch(base + '/run', {
    method: 'POST', body, headers: { 'content-type': 'application/json', ...headers },
  })
  assert.equal((await fetch(base + '/status')).status, 200)
  assert.equal((await fetch(base + '/run')).status, 405)
  assert.equal((await post('{}', { origin: 'https://example.com' })).status, 403)
  assert.equal((await post('{}', { 'content-type': 'text/plain' })).status, 415)
  for (const data of ['{', '', '[]', 'null']) assert.equal((await post(data)).status, 400)
  assert.equal((await post('a'.repeat(1024 * 1024 + 1))).status, 413)
  assert.deepEqual(calls, [])
  assert.equal((await post('{"id":1}')).status, 200)
  assert.deepEqual(calls, [{ id: 1 }])
})
