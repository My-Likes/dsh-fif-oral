// 音色来源验证：确认某段音频是否真的由指定 MiniMax 音色（如克隆音色）合成。
//
// 原理：同一段文本分别用「目标音色」和「对照音色」现场合成，计算三者的梅尔频谱指纹余弦相似度。
// 待测音频与目标音色的相似度应显著高于它与对照音色的相似度，即证明音色来源。
// （MiniMax 合成是非确定性的，逐字节比对不适用，频谱比对才是正确验法。）
//
// 用法：
//   MINIMAX_API_KEY=sk-... node scripts/verify-voice.mjs <音频.mp3> [voice_id] [对照voice_id] [文本]
//   省略 voice_id 时取环境变量 FIF_TTS_VOICE（默认 ygVoiceV1）；对照默认 English_expressive_narrator。
//   文本须与待测音频朗读的内容一致；建议直接传合成时用的原句。
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')

const KEY = process.env.MINIMAX_API_KEY || (await readFile(join(homedir(), '.dsh', 'fif-oral', 'minimax-key.txt'), 'utf8').catch(() => ''))
const [file, voiceArg, controlArg, textArg] = process.argv.slice(2)
const VOICE = voiceArg || process.env.FIF_TTS_VOICE || 'ygVoiceV1'
const CONTROL = controlArg || 'English_expressive_narrator'
const MODEL = process.env.MINIMAX_MODEL || 'speech-02-hd'
const BASE = (process.env.MINIMAX_BASE_URL || 'https://api.minimaxi.com').replace(/\/+$/, '')

if (!KEY) { console.error('缺少 MINIMAX_API_KEY（或 ~/.dsh/fif-oral/minimax-key.txt）'); process.exit(1) }
if (!file || !textArg) {
  console.error('用法: node scripts/verify-voice.mjs <音频.mp3> [voice_id] [对照voice_id] "<朗读的文本>"')
  process.exit(1)
}

async function synth(voiceId, text) {
  const res = await fetch(`${BASE}/v1/t2a_v2`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, text, stream: false, output_format: 'hex', language_boost: 'English',
      voice_setting: { voice_id: voiceId, speed: 1, vol: 1, pitch: 0 },
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
    }),
    signal: AbortSignal.timeout(120_000),
  })
  const j = await res.json()
  if (j?.base_resp?.status_code !== 0 || !j?.data?.audio) throw new Error(`${voiceId}: ${JSON.stringify(j?.base_resp)}`)
  return Buffer.from(j.data.audio, 'hex')
}

// 用浏览器 AudioContext 解码（与插件注入麦克风同一解码路径），计算 24 带梅尔频谱指纹
async function fingerprints(buffers) {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage()
    return await page.evaluate(async (list) => {
      const N = 512, HOP = 256, BANDS = 24
      const mel = (f) => 2595 * Math.log10(1 + f / 700)
      const imel = (m) => 700 * (10 ** (m / 2595) - 1)
      function fft(re, im) {
        const n = re.length
        for (let i = 1, j = 0; i < n; i++) {
          let bit = n >> 1
          for (; j & bit; bit >>= 1) j ^= bit
          j ^= bit
          if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]] }
        }
        for (let len = 2; len <= n; len <<= 1) {
          const ang = (-2 * Math.PI) / len
          for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0
            for (let k = 0; k < len / 2; k++) {
              const ur = re[i + k], ui = im[i + k]
              const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci
              const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr
              re[i + k] = ur + vr; im[i + k] = ui + vi
              re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi
              const nr = cr * Math.cos(ang * (k + 1)) - ci * Math.sin(ang * (k + 1))
              ci = cr * Math.sin(ang * (k + 1)) + ci * Math.cos(ang * (k + 1)); cr = nr
            }
          }
        }
      }
      const out = []
      for (const b64 of list) {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const ac = new AudioContext({ sampleRate: 16000 })
        const audio = await ac.decodeAudioData(bytes.buffer)
        const pcm = audio.getChannelData(0)
        const rate = audio.sampleRate
        const lo = mel(80), hi = mel(7500)
        const bins = []
        for (let b = 0; b <= BANDS + 1; b++) bins.push(Math.round((imel(lo + ((hi - lo) * b) / (BANDS + 1)) / (rate / 2)) * (N / 2)))
        const win = new Float32Array(N)
        for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1))
        const acc = new Float64Array(BANDS)
        let frames = 0
        const re = new Float64Array(N), im = new Float64Array(N)
        for (let s = 0; s + N <= pcm.length; s += HOP) {
          for (let t = 0; t < N; t++) { re[t] = pcm[s + t] * win[t]; im[t] = 0 }
          fft(re, im)
          for (let b = 0; b < BANDS; b++) {
            let e = 0, cnt = 0
            for (let k = bins[b]; k <= bins[b + 2] && k < N / 2; k++) { e += re[k] * re[k] + im[k] * im[k]; cnt++ }
            acc[b] += cnt ? e / cnt : 0
          }
          frames++
        }
        const fp = Array.from(acc, (v) => Math.log(1 + v / Math.max(1, frames)))
        const norm = Math.sqrt(fp.reduce((s, v) => s + v * v, 0)) || 1
        out.push({ fp: fp.map((v) => v / norm), seconds: audio.duration })
        await ac.close()
      }
      return out
    }, buffers.map((b) => b.toString('base64')))
  } finally {
    await browser.close()
  }
}

console.log(`待测: ${file}\n目标音色: ${VOICE}  对照音色: ${CONTROL}  模型: ${MODEL}`)
const [target, control] = await Promise.all([synth(VOICE, textArg), synth(CONTROL, textArg)])
const [fTest, fTarget, fControl] = await fingerprints([await readFile(file), target, control])
const cos = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0)

console.log(`时长: 待测 ${fTest.seconds.toFixed(1)}s | ${VOICE} ${fTarget.seconds.toFixed(1)}s | ${CONTROL} ${fControl.seconds.toFixed(1)}s`)
console.log(`待测 vs ${VOICE}: ${cos(fTest.fp, fTarget.fp).toFixed(4)}   <-- 应明显更高`)
console.log(`待测 vs ${CONTROL}: ${cos(fTest.fp, fControl.fp).toFixed(4)}`)
console.log(`两音色基线差: ${cos(fTarget.fp, fControl.fp).toFixed(4)}`)
