import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTts } from '../lib/tts.js'

async function setup(t) {
  const workDir = await mkdtemp(join(tmpdir(), 'fif-cache-'))
  t.after(() => rm(workDir, { recursive: true, force: true }))
  const config = { workDir, engine: 'minimax', voice: 'test', rate: '+0%', minimaxModel: 'test', minimaxApiKey: 'mock' }
  return { config, tts: createTts(config) }
}

const audio = Buffer.alloc(1600, 42)
const response = () => Response.json({ data: { audio: audio.toString('hex') } })

test('并发相同文本只请求一次，后续可复用磁盘缓存，不产生临时音频', async t => {
  const { config, tts } = await setup(t)
  const fetch = t.mock.method(globalThis, 'fetch', response)
  const synth = () => tts.synthesize(['hello'])
  const [first, second] = await Promise.all([synth(), synth()])
  assert.deepEqual(first, second)
  assert.equal(first.items[0].b64, audio.toString('base64'))
  assert.equal(first.durationMs, 100)
  assert.deepEqual(await createTts(config).synthesize(['hello']), first)
  assert.equal(fetch.mock.callCount(), 1)
  assert.deepEqual(await readdir(config.workDir), ['tts-cache'])
})

test('合成失败可重试，不混用不同语速和音色，重复句子仍按顺序返回', async t => {
  const { tts } = await setup(t)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_, opts) => {
    const { voice_setting: { voice_id, speed } } = JSON.parse(opts.body)
    calls.push([voice_id, speed])
    if (calls.length === 1) throw Error('暂时断开')
    return response()
  })
  await assert.rejects(tts.synthesize(['hello']), /暂时断开/)
  const repeated = await tts.synthesize(['hello', 'hello'])
  assert.equal(repeated.items.length, 2)
  assert.equal(repeated.durationMs, 200)
  await tts.synthesize(['hello'], { rate: '+10%' })
  await tts.synthesize(['hello'], { voice: 'another' })
  assert.deepEqual(calls, [['test', 1], ['test', 1], ['test', 1.1], ['another', 1]])
})
