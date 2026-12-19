// MiniMax 音色快速复刻：上传你的录音 → voice_clone → 得到可用于 t2a_v2 的 voice_id。
// 用法：
//   set MINIMAX_API_KEY=sk-...
//   node scripts/minimax-clone.mjs <录音文件.mp3|m4a|wav> [自定义voice_id]
// 可选环境变量：MINIMAX_BASE_URL（默认 https://api.minimaxi.com）、MINIMAX_MODEL（默认 speech-02-hd）。
// 录音要求：10 秒 ~ 5 分钟，≤20MB，尽量安静环境、正常语速朗读一段英文。
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'

const KEY = process.env.MINIMAX_API_KEY || ''
const BASE = (process.env.MINIMAX_BASE_URL || 'https://api.minimaxi.com').replace(/\/+$/, '')
if (!KEY) { console.error('缺少 MINIMAX_API_KEY'); process.exit(1) }
const file = process.argv[2]
if (!file) { console.error('用法: node scripts/minimax-clone.mjs <录音文件> [voice_id]'); process.exit(1) }
const voiceId = process.argv[3] || `fif_voice_${Date.now().toString(36)}`
if (!/^[a-zA-Z][a-zA-Z0-9_-]{7,255}$/.test(voiceId)) {
  console.error('voice_id 需字母开头、≥8 位，仅字母数字-_'); process.exit(1)
}

// 1) 上传录音
const buf = await readFile(file)
const form = new FormData()
form.append('purpose', 'voice_clone')
form.append('file', new Blob([buf], { type: `audio/${extname(file).slice(1).replace('m4a', 'mp4')}` }), basename(file))
const upRes = await fetch(`${BASE}/v1/files/upload`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${KEY}` },
  body: form,
  signal: AbortSignal.timeout(120_000),
})
const up = await upRes.json()
if (up?.base_resp?.status_code !== 0 || !up?.file?.file_id) {
  console.error('上传失败:', JSON.stringify(up).slice(0, 500)); process.exit(1)
}
console.log('file_id =', up.file.file_id)

// 2) 克隆（带一句试听文本，同时激活 voice_id）
const cloneRes = await fetch(`${BASE}/v1/voice_clone`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    file_id: String(up.file.file_id),
    voice_id: voiceId,
    text: 'Hello! This is my cloned voice speaking English for the FiF oral training system. I hope it sounds natural and clear.',
    model: process.env.MINIMAX_MODEL || 'speech-02-hd',
  }),
  signal: AbortSignal.timeout(120_000),
})
const clone = await cloneRes.json()
console.log(JSON.stringify(clone, null, 2).slice(0, 1500))
if (clone?.base_resp?.status_code === 0) {
  console.log('\n✅ voice_id =', voiceId)
  console.log('把它填进 cordis.patch.yml 的 tts.voice，engine 改 minimax；或导出 FIF_TTS_VOICE 环境变量给 dev server。')
} else {
  process.exit(1)
}