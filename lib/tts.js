// TTS 层：文本 → 音频（edge-tts 输出 mp3，SAPI 兜底输出 wav，MiniMax 云端克隆音色输出 mp3）。
// 不再依赖 ffmpeg：解码交给页面里的 AudioContext.decodeAudioData。
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describeError } from './log.js'

const execFileAsync = promisify(execFile)

// edge-tts 默认输出 24kHz / 48kbps 单声道 mp3，用来估算时长足够
const EDGE_BITRATE = 48_000
// MiniMax t2a_v2 默认 audio_setting.bitrate=128000
const MINIMAX_BITRATE = 128_000

function sha1(text) {
  return createHash('sha1').update(text).digest('hex').slice(0, 20)
}

/** 逐帧解析 mp3 头累加真实时长（支持 MPEG1/2 Layer III，CBR/VBR 都准）。 */
function mp3DurationMs(buf) {
  const BITRATES_V1L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
  const BITRATES_V2L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
  const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }
  let off = 0
  // 跳过 ID3v2
  if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'ID3') {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)
    off = 10 + size
  }
  let ms = 0, frames = 0
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) { off++; continue }
    const verBits = (buf[off + 1] >> 3) & 3 // 3=MPEG1 2=MPEG2 0=MPEG2.5
    const layer = (buf[off + 1] >> 1) & 3 // 1=Layer III
    if (layer !== 1 || verBits === 1) { off++; continue }
    const brIdx = (buf[off + 2] >> 4) & 0xf
    const srIdx = (buf[off + 2] >> 2) & 3
    const pad = (buf[off + 2] >> 1) & 1
    const rates = RATES[verBits]
    if (!rates || srIdx > 2 || brIdx === 0 || brIdx === 15) { off++; continue }
    const bitrate = (verBits === 3 ? BITRATES_V1L3 : BITRATES_V2L3)[brIdx] * 1000
    const rate = rates[srIdx]
    const samples = verBits === 3 ? 1152 : 576
    const len = Math.floor((samples / 8) * (bitrate / rate)) + pad
    if (len <= 4) { off++; continue }
    ms += (samples / rate) * 1000
    frames++
    off += len
  }
  return frames > 0 ? Math.round(ms) : null
}

export function createTts(config, logger) {
  const cacheDir = join(config.workDir, 'tts-cache')
  const tmpDir = join(config.workDir, 'tmp')
  const pythonCandidates = Array.isArray(config.pythonPath) ? config.pythonPath : [config.pythonPath, 'python3', 'py']

  let resolvedPython = null

  /** MiniMax t2a_v2：voice_id 可以是官方音色，也可以是 voice_clone 出来的自定义音色。 */
  async function runMinimax(text, voiceId, outFile, speedOverride) {
    if (!config.minimaxApiKey) throw new Error('缺少 MiniMax API Key（tts.minimaxApiKey 或环境变量 MINIMAX_API_KEY）')
    const speedPct = String(config.rate || '+0%').match(/^([+-]?\d+)%$/)
    const speed = speedOverride ?? (speedPct ? Math.max(0.5, Math.min(2, 1 + Number(speedPct[1]) / 100)) : 1)
    const url = `${config.minimaxBaseUrl}/v1/t2a_v2${config.minimaxGroupId ? `?GroupId=${encodeURIComponent(config.minimaxGroupId)}` : ''}`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.minimaxApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.minimaxModel,
        text,
        stream: false,
        output_format: 'hex',
        language_boost: 'English',
        voice_setting: { voice_id: voiceId, speed, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: MINIMAX_BITRATE, format: 'mp3', channel: 1 },
      }),
      signal: AbortSignal.timeout(120_000),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) throw new Error(`MiniMax HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`)
    const code = body?.base_resp?.status_code
    if (code !== undefined && code !== 0) throw new Error(`MiniMax 错误 ${code}: ${body?.base_resp?.status_msg || ''}`)
    const hex = body?.data?.audio
    if (!hex || typeof hex !== 'string') throw new Error(`MiniMax 未返回音频：${JSON.stringify(body).slice(0, 300)}`)
    const buf = Buffer.from(hex, 'hex')
    if (buf.length < 800) throw new Error(`MiniMax 音频过小（${buf.length}B）`)
    await writeFile(outFile, buf)
    // extra_info.audio_length 与码率估算都不可靠（<#秒#> 停顿会拉偏），用 mp3 帧头精确数时长
    return mp3DurationMs(buf) ?? Math.round((buf.length * 8 * 1000) / MINIMAX_BITRATE)
  }

  async function pickPython() {
    if (resolvedPython) return resolvedPython
    for (const candidate of pythonCandidates) {
      if (!candidate) continue
      try {
        await execFileAsync(candidate, ['-c', 'import edge_tts'], { windowsHide: true, timeout: 20_000 })
        resolvedPython = candidate
        logger?.info(`TTS 使用 Python: ${candidate}`)
        return candidate
      } catch {
        /* 试下一个 */
      }
    }
    resolvedPython = null
    return null
  }

  async function runEdge(text, voice, rate, outFile) {
    const python = await pickPython()
    if (!python) throw new Error('找不到带 edge_tts 的 Python（pip install edge-tts），也没有 ffmpeg/SAPI 兜底可用')
    await execFileAsync(python, ['-m', 'edge_tts', '--text', text, '--voice', voice, '--rate', rate, '--write-media', outFile], {
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    })
  }

  async function runSapi(text, voice, outFile) {
    if (process.platform !== 'win32') throw new Error('SAPI 只在 Windows 可用')
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$ErrorActionPreference = "Stop"',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      `try { $s.SelectVoice('${String(voice).replace(/'/g, "''")}') } catch {}`,
      `$s.SetOutputToWaveFile('${String(outFile).replace(/'/g, "''")}')`,
      '$text = [Console]::In.ReadToEnd()',
      '$s.Speak($text)',
      '$s.Dispose()',
    ].join('\n')
    await new Promise((resolve, reject) => {
      const child = execFile(
        process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
        (err, _stdout, stderr) => {
          if (err) reject(new Error(`SAPI 合成失败: ${describeError(err)} ${stderr || ''}`))
          else resolve()
        },
      )
      child.stdin.end(text)
    })
  }

  /** 单句合成 → { b64, mime, durationMs }（磁盘缓存）。 */
  async function synthOne(text, voice, rate) {
    const key = sha1(`${config.engine}|${config.engine === 'minimax' ? config.minimaxModel : ''}|${voice}|${rate}|${text}`)
    for (const ext of ['mp3', 'wav']) {
      const cacheFile = join(cacheDir, `${key}.${ext}`)
      try {
        const st = await stat(cacheFile)
        if (st.size > 800) {
          const body = await readFile(cacheFile)
          const mime = ext === 'mp3' ? 'audio/mpeg' : 'audio/wav'
          const durationMs = ext === 'mp3'
            ? (mp3DurationMs(body) ?? Math.round((body.length * 8 * 1000) / (config.engine === 'minimax' ? MINIMAX_BITRATE : EDGE_BITRATE)))
            : null
          return { b64: body.toString('base64'), mime, durationMs, bytes: body.length }
        }
      } catch {
        /* 未命中 */
      }
    }

    await mkdir(cacheDir, { recursive: true })
    await mkdir(tmpDir, { recursive: true })
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const mp3 = join(tmpDir, `tts-${stamp}.mp3`)
    const wav = join(tmpDir, `tts-${stamp}.wav`)

    try {
      if (config.engine === 'minimax') {
        // rate 字符串（如 +50%）换算成 MiniMax speed；缓存 key 已含 rate，不同速度不会串
        const pct = String(rate || '+0%').match(/^([+-]?\d+)%$/)
        const speedOverride = pct ? Math.max(0.5, Math.min(2, 1 + Number(pct[1]) / 100)) : undefined
        const durationMs = await runMinimax(text, voice, mp3, speedOverride)
        const body = await readFile(mp3)
        await writeFile(join(cacheDir, `${key}.mp3`), body).catch(() => {})
        return { b64: body.toString('base64'), mime: 'audio/mpeg', durationMs, bytes: body.length }
      }
      if (config.engine !== 'sapi') {
        try {
          await runEdge(text, voice, rate, mp3)
          const body = await readFile(mp3)
          await writeFile(join(cacheDir, `${key}.mp3`), body).catch(() => {})
          return { b64: body.toString('base64'), mime: 'audio/mpeg', durationMs: Math.round((body.length * 8 * 1000) / EDGE_BITRATE), bytes: body.length }
        } catch (err) {
          logger?.warn(`edge-tts 不可用，回退 SAPI：${describeError(err)}`)
        }
      }
      await runSapi(text, config.sapiVoice, wav)
      const body = await readFile(wav)
      await writeFile(join(cacheDir, `${key}.wav`), body).catch(() => {})
      return { b64: body.toString('base64'), mime: 'audio/wav', durationMs: null, bytes: body.length }
    } finally {
      await rm(mp3, { force: true }).catch(() => {})
      await rm(wav, { force: true }).catch(() => {})
    }
  }

  /**
   * 把一个"录音回合"需要的文本合成好。
   * @param {string[]} segments
   * @returns {Promise<{items:{b64,mime,durationMs}[], durationMs:number, segments:string[]}>}
   */
  async function synthesize(segments, opts = {}) {
    const voice = opts.voice || config.voice
    const rate = opts.rate || config.rate
    const texts = segments.map((s) => String(s || '').trim()).filter(Boolean)
    if (!texts.length) throw new Error('没有可朗读的文本')
    const items = []
    let durationMs = 0
    for (const text of texts) {
      const one = await synthOne(text, voice, rate)
      items.push(one)
      durationMs += one.durationMs || 0
    }
    return { items, durationMs, segments: texts }
  }

  async function listVoices() {
    if (config.engine === 'minimax') {
      return [
        `当前 MiniMax 音色: ${config.voice}`,
        '官方英文音色示例: English_expressive_narrator / English_radiant_girl / English_magnetic_voiced_man',
        '自定义克隆音色: 用 scripts/minimax-clone.mjs 上传你的录音生成 voice_id 后填进 tts.voice',
      ]
    }
    const python = await pickPython()
    if (!python) return ['找不到带 edge_tts 的 Python，无法列音色']
    try {
      const { stdout } = await execFileAsync(python, ['-m', 'edge_tts', '--list-voices'], {
        windowsHide: true,
        timeout: 60_000,
        maxBuffer: 8 * 1024 * 1024,
      })
      return stdout
        .split(/\r?\n/)
        .filter((line) => /en-US|en-GB|en-AU/.test(line))
        .slice(0, 60)
    } catch (err) {
      return [`音色列表不可用：${describeError(err)}`]
    }
  }

  async function doctor() {
    if (config.engine === 'minimax') {
      let probe = '未测试'
      try {
        const one = await synthOne('Hello, this is a MiniMax voice check.', config.voice, config.rate)
        probe = `OK（${one.bytes}B / ${Math.round((one.durationMs || 0) / 100) / 10}s）`
      } catch (err) {
        probe = `失败：${describeError(err)}`
      }
      return {
        engine: 'minimax',
        baseUrl: config.minimaxBaseUrl,
        model: config.minimaxModel,
        apiKey: config.minimaxApiKey ? `已配置（…${config.minimaxApiKey.slice(-6)}）` : '缺失',
        voice: config.voice,
        rate: config.rate,
        probe,
        python: '不需要（MiniMax 走 HTTP）',
        ffmpeg: '不需要（解码在浏览器里做）',
      }
    }
    const python = await pickPython()
    return {
      engine: config.engine,
      python: python || '未找到（edge-tts 需要 pip install edge-tts）',
      voice: config.voice,
      rate: config.rate,
      sapiVoice: config.sapiVoice,
      ffmpeg: '不需要（解码在浏览器里做）',
    }
  }

  return { synthesize, listVoices, doctor }
}
