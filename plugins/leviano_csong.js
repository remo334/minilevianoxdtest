//Leviano Xer

const axios = require('axios')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const { downloadContentFromMessage } = require('@whiskeysockets/baileys')
const config = require('../config')
const { cmd } = require('../command')

const SEARCH_API = 'https://xenoytserch.vercel.app/api/ytsearch?q='
const DOWNLOAD_API = 'https://zellrayy.com/download/ytplaymusic/v2?q='
const XENOSIR_API = process.env.XENO_API || 'https://zellrayy.com/download/ytplaymusic/v2?q='
const FFMPEG_TIMEOUT = 120000

const CONTACT_NAME = 'LEVIANO XER'
const CONTACT_NUMBER = '917907997537'
const DEFAULT_POSTER = true
const DEFAULT_CONTACT = false
const MAX_MEDIA_BYTES = 60 * 1024 * 1024

const WATERMARK_PATH = path.join(__dirname, '..', 'assets', 'watermark.png')
const WATERMARK_SIDE = 'bottom-right'
const WATERMARK_WIDTH_PCT = 0.30
const WATERMARK_MARGIN_PCT = 0.04
const WATERMARK_OPACITY = 0.95

const GIPHY_KEY = process.env.GIPHY_KEY || 'dc6zaTOxFJmzC'
const TENOR_KEY = process.env.TENOR_KEY || 'LIVDSRZULELA'
const GIF_MAX_BYTES = 8 * 1024 * 1024

const GIF_DIR = path.join(__dirname, '..', 'assets', 'gifs')
const MOODS = {
    romantic: ['love', 'luv', 'pyar', 'pyaar', 'ishq', 'ishk', 'mohabbat', 'prema', 'premam', 'kadhal', 'kaadhal', 'premi', 'heart', 'dil', 'kiss', 'romantic', 'sanam', 'sajna', 'tere', 'tera', 'tum', 'hum', 'mazha', 'mizhi', 'neeyo', 'anuraga', 'priya', 'thaalam', 'kannil', 'kanmani', 'nenjame', 'azhake'],
    sad: ['sad', 'broken', 'alone', 'tears', 'cry', 'judai', 'dard', 'bewafa', 'bewafaa', 'alvida', 'goodbye', 'miss you', 'pain', 'viraham', 'vedana', 'kanneer', 'lonely', 'heartbreak', 'tanha'],
    party: ['party', 'dance', 'dj', 'remix', 'mashup', 'beat', 'club', 'naacho', 'nacho', 'dhol', 'kuthu', 'jalsa', 'masti'],
    devotional: ['bhajan', 'ganesh', 'ganapati', 'krishna', 'shiva', 'sivan', 'hanuman', 'ram ', 'allah', 'bismillah', 'ayyappa', 'devi', 'durga', 'om ', 'mantra', 'aarti', 'ayyappan', 'murugan'],
    mass: ['mass', 'rowdy', 'theme', 'bgm', 'thalapathy', 'thala', 'leo', 'jawan', 'kgf', 'vikram', 'baasha', 'villain', 'fire', 'warrior', 'power']
}

const MOOD_QUERIES = {
    romantic: ['romantic couple', 'love couple hug', 'romantic kiss', 'couple in love', 'romantic rain couple'],
    sad: ['sad alone', 'crying sad', 'heartbroken', 'sad rain window', 'lonely night'],
    party: ['party dance', 'dancing party', 'club dance', 'celebration dance', 'dj party'],
    devotional: ['temple lamp', 'diya aarti', 'lord krishna', 'lord shiva', 'prayer lamp'],
    mass: ['mass hero walk', 'fire explosion', 'swag walk slow motion', 'badass walk', 'power fire'],
    default: ['music vibes', 'headphones music', 'music waves', 'music aesthetic', 'listening music']
}

// jimp v1 exports { Jimp } (older v0 exported the class directly)
let Jimp = null
try { const j = require('jimp'); Jimp = j.Jimp || j } catch { Jimp = null }

async function applyWatermark(thumbBuffer) {
    if (!Jimp || !thumbBuffer) return thumbBuffer
    try {
        if (!fs.existsSync(WATERMARK_PATH)) return thumbBuffer
        const [base, mark] = await Promise.all([
            Jimp.read(thumbBuffer),
            Jimp.read(WATERMARK_PATH)
        ])

        const targetW = Math.round(base.bitmap.width * WATERMARK_WIDTH_PCT)
        mark.resize({ w: targetW })
        if (WATERMARK_OPACITY < 1) mark.opacity(WATERMARK_OPACITY)

        const margin = Math.round(base.bitmap.width * WATERMARK_MARGIN_PCT)
        let x, y
        switch (WATERMARK_SIDE) {
            case 'bottom-left':  x = margin;                                    y = base.bitmap.height - mark.bitmap.height - margin; break
            case 'top-right':    x = base.bitmap.width - mark.bitmap.width - margin; y = margin; break
            case 'top-left':     x = margin;                                    y = margin; break
            case 'bottom-right':
            default:             x = base.bitmap.width - mark.bitmap.width - margin; y = base.bitmap.height - mark.bitmap.height - margin
        }

        base.composite(mark, x, y)
        return await base.getBuffer('image/png')
    } catch (err) {
        console.error('[CSONG] watermark failed:', err.message)
        return thumbBuffer
    }
}

let FFMPEG = 'ffmpeg'
try { FFMPEG = require('ffmpeg-static') || 'ffmpeg' } catch {}
if (process.env.FFMPEG_PATH) FFMPEG = process.env.FFMPEG_PATH

const WAVE_STYLES = ['real', 'heartbeat', 'ecg', 'mountain', 'beat', 'pulse', 'equalizer', 'ramp', 'smooth', 'vinyl']
const DEFAULT_WAVE = 'vinyl'
const WAVE_BARS = 64

const clampBar = v => Math.max(5, Math.min(100, Math.round(v)))

function smoothBars(arr, passes = 1) {
    let a = arr.slice()
    for (let p = 0; p < passes; p++) {
        a = a.map((v, i) => ((a[i - 1] ?? v) + v * 2 + (a[i + 1] ?? v)) / 4)
    }
    return a
}

const ECG_PATTERN = [0.14, 0.24, 0.30, 0.20, 0.12, 0.06, 0.55, 1.0, 0.30, 0.05, 0.14, 0.22, 0.38, 0.40, 0.26, 0.14]

function styleBars(style) {
    const n = WAVE_BARS
    const out = []
    for (let i = 0; i < n; i++) {
        const t = i / (n - 1)
        let v
        switch (style) {
            case 'vinyl': {
                v = 0.45 + 0.28 * Math.sin(i * 0.22) + 0.18 * Math.sin(i * 0.48 + 0.7)
                break
            }
            case 'mountain': {
                const env = Math.pow(Math.sin(Math.PI * t), 1.1)
                v = 0.14 + 0.86 * env + 0.07 * Math.sin(i * 0.9)
                break
            }
            case 'beat': {
                const base = i % 8 === 0 ? 1 : i % 4 === 0 ? 0.72 : i % 2 === 0 ? 0.46 : 0.24
                v = base * (0.9 + Math.random() * 0.1)
                break
            }
            case 'pulse': {
                const pat = [0.15, 0.2, 0.5, 1, 0.35, 0.7, 0.25, 0.15]
                v = pat[i % 8] * (0.92 + Math.random() * 0.08)
                break
            }
            case 'ecg':
                v = ECG_PATTERN[i % 16] * (0.97 + Math.random() * 0.03)
                break
            case 'ramp':
                v = 0.14 + 0.86 * t + 0.06 * Math.sin(i * 0.8)
                break
            case 'smooth':
                v = 0.5 + 0.34 * Math.sin(i * 0.28) + 0.14 * Math.sin(i * 0.71 + 1)
                break
            case 'equalizer':
            default:
                v = 0.2 + Math.random() * 0.8
        }
        out.push(v * 100)
    }
    return style === 'equalizer' ? smoothBars(out, 2) : out
}

function realBars(file) {
    return new Promise(resolve => {
        let ff
        try {
            ff = spawn(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'])
        } catch {
            return resolve(null)
        }
        const chunks = []
        let size = 0
        const timer = setTimeout(() => { try { ff.kill('SIGKILL') } catch {} resolve(null) }, 30000)
        ff.stdout.on('data', c => { size += c.length; if (size <= 40 * 1024 * 1024) chunks.push(c) })
        ff.on('error', () => { clearTimeout(timer); resolve(null) })
        ff.on('close', () => {
            clearTimeout(timer)
            try {
                const pcm = Buffer.concat(chunks)
                const samples = Math.floor(pcm.length / 2)
                if (samples < WAVE_BARS) return resolve(null)
                const per = Math.floor(samples / WAVE_BARS)
                const rms = []
                for (let b = 0; b < WAVE_BARS; b++) {
                    let sum = 0
                    for (let i = b * per; i < (b + 1) * per; i++) {
                        const s = pcm.readInt16LE(i * 2)
                        sum += s * s
                    }
                    rms.push(Math.sqrt(sum / per))
                }
                const max = Math.max(...rms)
                if (!max) return resolve(null)
                const norm = rms.map(v => Math.pow(v / max, 0.7) * 100)
                resolve(smoothBars(norm, 1))
            } catch {
                resolve(null)
            }
        })
    })
}

async function buildWaveform(style, audioFile) {
    let bars = null
    if (style === 'real' && audioFile) bars = await realBars(audioFile)
    if (style === 'heartbeat') {
        const loud = audioFile ? await realBars(audioFile) : null
        bars = styleBars('ecg').map((v, i) => loud ? v * (0.35 + 0.65 * (loud[i] / 100)) : v)
    }
    if (!bars) bars = styleBars(style === 'real' ? 'equalizer' : style)
    return new Uint8Array(bars.map(clampBar))
}

const toSeconds = (d) => String(d || '').split(':').reduce((a, b) => a * 60 + (Number(b) || 0), 0)

// never treat a YouTube page or a YouTube thumbnail as the media file
const YT_RE = /(youtu\.be|youtube\.com|ytimg\.com)/i

function findDownloadUrl(obj) {
    const preferred = ['downloadUrl', 'download', 'download_url', 'dl', 'link', 'audio', 'mp3', 'url', 'src']
    const seen = new Set()
    const walk = (o, depth = 0) => {
        if (o == null || depth > 5) return null
        if (typeof o === 'string') return (/^https?:\/\//i.test(o) && !YT_RE.test(o)) ? o : null
        if (typeof o !== 'object' || seen.has(o)) return null
        seen.add(o)
        for (const k of preferred) if (k in o) { const r = walk(o[k], depth + 1); if (r) return r }
        for (const k of Object.keys(o)) {
            if (/thumb|image|avatar|creator|author|channel|owner|developer/i.test(k)) continue
            const r = walk(o[k], depth + 1); if (r) return r
        }
        return null
    }
    return walk(obj)
}

async function withTemp(fn) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'csong-' + crypto.randomBytes(3).toString('hex') + '-'))
    try { return await fn(dir) }
    finally { fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}) }
}

function runFfmpeg(args) {
    return new Promise((resolve, reject) => {
        let ff
        try { ff = spawn(FFMPEG, ['-y', '-v', 'error', ...args], { stdio: ['ignore', 'ignore', 'pipe'] }) }
        catch (e) { return reject(e) }
        let err = ''
        const timer = setTimeout(() => { try { ff.kill('SIGKILL') } catch {} reject(new Error('FFMPEG_TIMEOUT')) }, FFMPEG_TIMEOUT)
        ff.stderr.on('data', c => { err = (err + c).slice(-1500) })
        ff.on('error', e => { clearTimeout(timer); reject(e) })
        ff.on('close', code => {
            clearTimeout(timer)
            code === 0 ? resolve() : reject(new Error('FFMPEG_FAILED: ' + err.trim()))
        })
    })
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// hard timeout so one dead API can't stall the whole chain
const withTimeout = (p, ms, name) => Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${name}_TIMEOUT`)), ms))
])

async function searchSong(query) {
    try {
        const { data } = await axios.get(SEARCH_API + encodeURIComponent(query), { timeout: 15000 })
        const first = data?.results?.[0]
        if (first?.url) return first
    } catch (e) { console.log('[CSONG] search api failed:', e.message) }

    // fallback: yt-search
    const yts = require('yt-search')
    const v = (await yts(query)).videos[0]
    if (!v) throw new Error('NO_RESULT')
    return { url: v.url, title: v.title, duration: v.timestamp, thumbnail: v.thumbnail }
}

// options: retries (file host may still be converting), minBytes (reject empty / error pages)
async function fetchBuffer(url, maxBytes = MAX_MEDIA_BYTES, { retries = 1, minBytes = 0 } = {}) {
    let last
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            const res = await axios.get(url, {
                responseType: 'stream',
                timeout: 120000,
                maxRedirects: 5,
                headers: { 'User-Agent': 'Mozilla/5.0', Referer: new URL(url).origin + '/', Accept: '*/*' }
            })
            const type = String(res.headers['content-type'] || '')
            console.log(`[CSONG] fetch try ${attempt} status=${res.status} type=${type} len=${res.headers['content-length']}`)
            if (/text\/|html|json/i.test(type)) { res.data.destroy(); throw new Error('API_FAIL') }
            if (Number(res.headers['content-length']) > maxBytes) { res.data.destroy(); throw new Error('FILE_TOO_LARGE') }
            const chunks = []
            let size = 0
            for await (const c of res.data) {
                size += c.length
                if (size > maxBytes) { res.data.destroy(); throw new Error('FILE_TOO_LARGE') }
                chunks.push(c)
            }
            const buf = Buffer.concat(chunks)
            if (buf.length < minBytes) throw new Error('API_FAIL')
            return buf
        } catch (e) {
            if (e?.message === 'FILE_TOO_LARGE') throw e
            last = e
            console.log(`[CSONG] fetch try ${attempt} failed:`, e.message, e.response?.status || '')
            if (attempt < retries) await sleep(2500)
        }
    }
    throw last
}

const AUDIO_FETCH = { retries: 3, minBytes: 10 * 1024 }

// call an API that returns JSON containing a media link, then download that link
async function viaApi(base, videoUrl) {
    const { data } = await axios.get(base + encodeURIComponent(videoUrl), {
        timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0' }
    })
    if (data?.status === false || data?.success === false) throw new Error('API_FAIL')
    const link = findDownloadUrl(data)
    if (!link) {
        console.log('[CSONG] no link in response:', JSON.stringify(data).slice(0, 300))
        throw new Error('API_FAIL')
    }
    return fetchBuffer(link, MAX_MEDIA_BYTES, AUDIO_FETCH)
}

async function downloadSong(videoUrl) {
    const steps = [
        ['xenosir api', () => viaApi(XENOSIR_API, videoUrl)],
        ['xeno api', () => viaApi(DOWNLOAD_API.replace(/\?url=$/, '?format=mp3&url='), videoUrl)],
        ['savetube', async () => {
            const { savetubeDownload } = require('../lib/savetube')
            const r = await withTimeout(savetubeDownload(videoUrl, 'mp3'), 40000, 'SAVETUBE')
            if (!r?.url) throw new Error('API_FAIL')
            return fetchBuffer(r.url, MAX_MEDIA_BYTES, AUDIO_FETCH)
        }],
        ['yt-dlp', async () => {
            const { ytdlpDownload } = require('../lib/ytdlp')
            const r = await withTimeout(ytdlpDownload(videoUrl, { kind: 'audio', maxBytes: MAX_MEDIA_BYTES }), 120000, 'YTDLP')
            return r.buffer
        }]
    ]

    // optional extra APIs from env: YT_MP3_APIS="https://a/api?url=,https://b/api?url="
    const extras = (process.env.YT_MP3_APIS || '').split(',').map(s => s.trim()).filter(Boolean)
    extras.forEach((base, i) => steps.splice(2 + i, 0, ['extra ' + base, () => viaApi(base, videoUrl)]))

    let last
    for (const [name, run] of steps) {
        try { return await run() }
        catch (e) {
            if (e?.message === 'FILE_TOO_LARGE') throw e
            console.log(`[CSONG] ${name} failed:`, e?.message || e)
            last = e
        }
    }
    throw last || new Error('API_FAIL')
}

async function downloadQuotedAudio(audioNode) {
    const stream = await downloadContentFromMessage(audioNode, 'audio')
    const chunks = []
    let size = 0
    for await (const c of stream) {
        size += c.length
        if (size > MAX_MEDIA_BYTES) throw new Error('FILE_TOO_LARGE')
        chunks.push(c)
    }
    return Buffer.concat(chunks)
}

async function toVoiceNote(buffer, style) {
    return withTemp(async (dir) => {
        const inFile = path.join(dir, 'in.bin')
        const outFile = path.join(dir, 'out.ogg')
        await fs.promises.writeFile(inFile, buffer)
        await runFfmpeg(['-i', inFile, '-vn', '-map_metadata', '-1', '-c:a', 'libopus', '-b:a', '64k', '-ar', '48000', '-ac', '1', '-f', 'ogg', outFile])
        const ogg = await fs.promises.readFile(outFile)
        const waveform = await buildWaveform(style, outFile)
        return { ogg, waveform }
    })
}

async function getThumb(url) {
    if (!url) return null
    try {
        const { data } = await axios.get(url, { responseType: 'arraybuffer', timeout: 20000 })
        return await applyWatermark(Buffer.from(data))
    } catch (e) {
        console.log('[CSONG] thumbnail failed:', e.message)
        return null
    }
}

function detectMood(title) {
    const t = ' ' + String(title || '').toLowerCase() + ' '
    let best = null
    let bestScore = 0
    for (const [mood, words] of Object.entries(MOODS)) {
        let score = 0
        for (const w of words) {
            const word = w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            if (new RegExp('(^|[^a-z0-9])' + word + '([^a-z0-9]|$)').test(t)) score++
        }
        if (score > bestScore) { best = mood; bestScore = score }
    }
    return best || 'default'
}

const randOf = (arr) => arr[Math.floor(Math.random() * arr.length)]

async function giphyRandom(query) {
    const { data } = await axios.get('https://api.giphy.com/v1/gifs/search', {
        params: { api_key: GIPHY_KEY, q: query, limit: 25, offset: Math.floor(Math.random() * 25), rating: 'pg-13', lang: 'en' },
        timeout: 20000
    })
    const list = (data?.data || []).map(g => {
        const orig = g?.images?.original_mp4
        const small = g?.images?.fixed_height?.mp4
        if (orig?.mp4 && Number(orig.mp4_size || 0) > 0 && Number(orig.mp4_size) <= GIF_MAX_BYTES) return orig.mp4
        return small || orig?.mp4 || null
    }).filter(Boolean)
    if (!list.length) throw new Error('NO_GIF')
    return randOf(list)
}

async function tenorRandom(query) {
    const { data } = await axios.get('https://g.tenor.com/v1/search', {
        params: { q: query, key: TENOR_KEY, limit: 25, media_filter: 'minimal', contentfilter: 'medium', random: true },
        timeout: 20000
    })
    const list = (data?.results || []).map(r => r?.media?.[0]?.mp4?.url || r?.media?.[0]?.tinymp4?.url).filter(Boolean)
    if (!list.length) throw new Error('NO_GIF')
    return randOf(list)
}

async function onlineGif(mood) {
    const query = randOf(MOOD_QUERIES[mood] || MOOD_QUERIES.default)
    let url = null
    try { url = await giphyRandom(query) } catch (e) { console.log('[CSONG] giphy failed:', e.message) }
    if (!url) {
        try { url = await tenorRandom(query) } catch (e) { console.log('[CSONG] tenor failed:', e.message) }
    }
    if (!url) return null
    return fetchBuffer(url, GIF_MAX_BYTES)
}

function listGifs(mood) {
    try {
        const dir = path.join(GIF_DIR, mood)
        return fs.readdirSync(dir)
            .filter(f => /\.(gif|mp4)$/i.test(f))
            .map(f => path.join(dir, f))
    } catch {
        return []
    }
}

function pickGif(mood) {
    let files = listGifs(mood)
    if (!files.length && mood !== 'default') files = listGifs('default')
    if (!files.length) return null
    return files[Math.floor(Math.random() * files.length)]
}

async function gifToMp4(file) {
    if (/\.mp4$/i.test(file)) return fs.promises.readFile(file)
    return withTemp(async (dir) => {
        const outFile = path.join(dir, 'out.mp4')
        await runFfmpeg(['-i', file, '-movflags', 'faststart', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-an', outFile])
        return fs.promises.readFile(outFile)
    })
}

async function sendPoster(conn, jid, video, botName) {
    const caption = posterCaption(video, botName)
    const mood = detectMood(video.title)

    try {
        const buf = await onlineGif(mood)
        if (buf) {
            await conn.sendMessage(jid, { video: buf, gifPlayback: true, mimetype: 'video/mp4', caption })
            return
        }
    } catch (e) {
        console.log('[CSONG] online gif failed:', e.message)
    }

    try {
        const gifFile = pickGif(mood)
        if (gifFile) {
            const buf = await gifToMp4(gifFile)
            await conn.sendMessage(jid, { video: buf, gifPlayback: true, mimetype: 'video/mp4', caption })
            return
        }
    } catch (e) {
        console.log('[CSONG] local gif failed:', e.message)
    }

    try {
        const thumbUrl = video.thumbnail || video.thumb || video.image || video.img
        const thumb = await getThumb(thumbUrl)
        if (thumb) {
            await conn.sendMessage(jid, { image: thumb, caption })
            return
        }
    } catch (e) {
        console.log('[CSONG] thumb poster failed:', e.message)
    }

    await conn.sendMessage(jid, { text: caption })
}

const CHANNEL_LINK_RE = /whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i
const NEWSLETTER_JID_RE = /^\d+@newsletter$/i

async function resolveChannel(conn, target) {
    const t = String(target || '').trim()
    if (NEWSLETTER_JID_RE.test(t)) return { jid: t.toLowerCase(), name: null }
    const m = t.match(CHANNEL_LINK_RE)
    if (m) {
        const meta = await conn.newsletterMetadata('invite', m[1])
        if (!meta?.id) throw new Error('CHANNEL_NOT_FOUND')
        return { jid: meta.id, name: meta.name ?? meta.thread_metadata?.name?.text ?? null }
    }
    throw new Error('BAD_TARGET')
}

function parseInput(q) {
    let text = String(q || '').trim()
    let wave = DEFAULT_WAVE
    const w = text.match(/\s*--(?:wave|w)[=\s]+([a-z]+)\s*/i)
    if (w) {
        if (WAVE_STYLES.includes(w[1].toLowerCase())) wave = w[1].toLowerCase()
        text = (text.slice(0, w.index) + ' ' + text.slice(w.index + w[0].length)).trim()
    }
    const i = text.indexOf(',')
    if (i === -1) return { target: text, song: '', wave }
    return { target: text.slice(0, i).trim(), song: text.slice(i + 1).trim(), wave }
}

function posterCaption(v, botName) {
    return `*${v.title || 'Song'}*\n\n` +
        `⏱ ${v.duration || v.timestamp || '-'}\n\n` +
        `『 ʟ ᴇ ᴠ ɪ ᴀ ɴ ᴏ 』`
}

function friendly(e) {
    const msg = String(e?.message || e)
    if (msg === 'NO_RESULT') return 'No song found for that name.'
    if (msg === 'BAD_TARGET') return 'That is not a channel link or channel JID.'
    if (msg === 'CHANNEL_NOT_FOUND') return 'Channel not found. Check the link.'
    if (msg === 'FILE_TOO_LARGE') return 'That file is too large.'
    if (msg === 'TOO_LONG') return 'That song is too long.'
    if (msg === 'NO_AUDIO') return 'The replied message is not an audio.'
    if (msg === 'API_FAIL') return 'Could not download that song right now. Try again later.'
    if (msg.startsWith('FFMPEG')) return 'Could not convert the audio. Try another song.'
    return 'Could not send the song: ' + msg.slice(0, 150)
}

const MAX_MINUTES = 15

cmd({
    pattern: 'csong',
    alias: ['csend', 'channelsong'],
    desc: 'Send a song to a WhatsApp channel.',
    category: 'owner',
    react: '🎵',
    filename: __filename
},
async (conn, mek, m, { from, q, quoted, prefix, isOwner, isSudo, getSettings, reply }) => {
    try {
        if (!isOwner && !isSudo) return reply('Only the bot owner can use this command.')

        const { target, song, wave } = parseInput(q)
        const audioNode = quoted && !Array.isArray(quoted) ? (quoted.audioMessage || quoted.message?.audioMessage) : null

        if (!target || (!song && !audioNode)) {
            return reply(
                `Usage:\n` +
                `${prefix}csong <channel link/jid> , <song name>\n` +
                `Reply to an audio: ${prefix}csong <channel link/jid>\n` +
                `Optional: --wave <${WAVE_STYLES.join('|')}>`
            )
        }

        const channel = await resolveChannel(conn, target)
        const botName = (await getSettings()).botName || config.BOT_NAME

        let video = null
        let raw
        if (audioNode) {
            raw = await downloadQuotedAudio(audioNode)
        } else {
            video = await searchSong(song)
            if (toSeconds(video.duration || video.timestamp) > MAX_MINUTES * 60) throw new Error('TOO_LONG')
            await reply(`Sending *${video.title}* to ${channel.name || channel.jid} ...`)
            raw = await downloadSong(video.url)
        }

        const { ogg, waveform } = await toVoiceNote(raw, wave)

        if (video && DEFAULT_POSTER) {
            await sendPoster(conn, channel.jid, video, botName)
        }

        if (DEFAULT_CONTACT) {
            const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${CONTACT_NAME}\nTEL;type=CELL;waid=${CONTACT_NUMBER}:+${CONTACT_NUMBER}\nEND:VCARD`
            await conn.sendMessage(channel.jid, { contacts: { displayName: CONTACT_NAME, contacts: [{ vcard }] } })
        }

        await conn.sendMessage(channel.jid, {
            audio: ogg,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true,
            waveform
        })

        await reply(`Sent to ${channel.name || channel.jid} ✅`)
    } catch (e) {
        console.log('[CSONG]', e)
        reply(friendly(e))
    }
})
