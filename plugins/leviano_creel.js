//Leviano Xer
// .creel : send an Instagram reel / post to a WhatsApp channel

const axios = require('axios')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn, spawnSync } = require('child_process')
const { cmd } = require('../command')
const { fetchSafe, toBuffer, friendly, MAX_BYTES } = require('./leviano_download')

let FFMPEG = 'ffmpeg'
try { FFMPEG = require('ffmpeg-static') || 'ffmpeg' } catch {}
if (process.env.FFMPEG_PATH) FFMPEG = process.env.FFMPEG_PATH

const IG_API = 'https://api-aswin-sparky.koyeb.app/api/downloader/igdl?url='
const IG_RE = /https?:\/\/(?:www\.)?(?:instagram\.com|instagr\.am)\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]+[^\s,]*/i
const CHANNEL_LINK_RE = /whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i
const NEWSLETTER_JID_RE = /\d+@newsletter/i
const DEFAULT_CAPTION = '『 ʟ ᴇ ᴠ ɪ ᴀ ɴ ᴏ 』'
const MAX_ITEMS = 10
const PAGE_UA = 'facebookexternalhit/1.1'

function decodeHtml(s) {
    const named = { amp: '&', quot: '"', lt: '<', gt: '>', apos: "'", nbsp: ' ' }
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
        if (e[0] !== '#') return named[e.toLowerCase()] ?? all
        const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))
        return code <= 0x10ffff ? String.fromCodePoint(code) : all
    })
}

function mainCaption(text) {
    for (const raw of String(text || '').split(/\r?\n/)) {
        const line = raw
            .replace(/https?:\/\/\S+/g, '')
            .replace(/(^|\s)(?:[#@][\p{L}\p{M}\p{N}_.]+)+/gu, '$1')
            .replace(/\s+/g, ' ')
            .trim()
        if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(line)) continue
        if (/^(follow|like (and|&)|share (this|with)|subscribe|credits?\b)/i.test(line)) continue
        const chars = Array.from(line)
        return chars.length > 200 ? chars.slice(0, 200).join('').trim() + '…' : line
    }
    return ''
}

function apiCaption(data) {
    for (const o of [data, data?.data?.[0]]) {
        for (const k of ['caption', 'title', 'description']) {
            if (typeof o?.[k] === 'string' && o[k].trim()) return o[k]
        }
    }
    return ''
}

async function pageCaption(url) {
    try {
        const { data } = await axios.get(url, { timeout: 15000, headers: { 'User-Agent': PAGE_UA } })
        for (const tag of String(data).match(/<meta\s[^>]*>/gi) || []) {
            if (!/property="og:(title|description)"/i.test(tag)) continue
            const content = tag.match(/content="([^"]*)"/i)
            const quotedPart = content && decodeHtml(content[1]).match(/:\s*["“]([\s\S]*)["”]\.?\s*$/)
            if (quotedPart) return quotedPart[1]
        }
    } catch (e) {
        console.log('[CREEL] caption fetch failed:', e.message)
    }
    return ''
}

function ffmpeg(args) {
    return new Promise((resolve, reject) => {
        const ff = spawn(FFMPEG, ['-hide_banner', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
        let err = ''
        const timer = setTimeout(() => ff.kill('SIGKILL'), 240000)
        ff.stderr.on('data', c => { err = (err + c).slice(-8000) })
        ff.on('error', e => { clearTimeout(timer); reject(e) })
        ff.on('close', code => { clearTimeout(timer); resolve({ code, err }) })
    })
}

async function probeVideoCodec(filePath) {
    const info = await ffmpeg(['-i', filePath])
    return info.err.match(/Video:\s*([a-zA-Z0-9_]+)/i)?.[1]?.toLowerCase() || ''
}

async function toH264(buffer) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'creel-'))
    try {
        const input = path.join(dir, 'in.mp4')
        const output = path.join(dir, 'out.mp4')
        await fs.promises.writeFile(input, buffer)

        const codec = await probeVideoCodec(input)
        const videoArgs = codec === 'h264'
            ? ['-c:v', 'copy']
            : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']

        let done = await ffmpeg(['-i', input, ...videoArgs, '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', output])
        if (done.code !== 0 && codec === 'h264') {
            // Fallback to re-encode if stream copy fails (e.g., bad timestamps/profile)
            done = await ffmpeg([
                '-i', input,
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
                output
            ])
        }
        if (done.code !== 0) throw new Error('FFMPEG_FAILED')

        const result = await fs.promises.readFile(output)
        if (!result.length) throw new Error('EMPTY_VIDEO')
        if (result.length > MAX_BYTES) throw new Error('FILE_TOO_LARGE')
        return result
    } finally {
        fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
}

async function ytdlpBin() {
    if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH
    const name = process.platform === 'win32' ? 'yt-dlp.exe'
        : process.platform === 'darwin' ? 'yt-dlp_macos'
        : process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux'
    const local = path.join(__dirname, '..', 'bin', name)
    if (fs.existsSync(local)) return local
    if (spawnSync('yt-dlp', ['--version'], { timeout: 10000 }).status === 0) return 'yt-dlp'

    const tmp = local + '.creel'
    try {
        const res = await axios.get(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${name}`, {
            responseType: 'arraybuffer',
            timeout: 180000
        })
        const buf = Buffer.from(res.data)
        if (buf.length < 1024 * 100) throw new Error('YTDLP_DOWNLOAD_INVALID')
        await fs.promises.mkdir(path.dirname(local), { recursive: true })
        await fs.promises.writeFile(tmp, buf, { mode: 0o755 })
        await fs.promises.rename(tmp, local)
        return local
    } catch (e) {
        fs.promises.unlink(tmp).catch(() => {})
        throw e
    }
}

function runYtdlp(bin, args) {
    return new Promise((resolve, reject) => {
        const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
        let err = ''
        const timer = setTimeout(() => p.kill('SIGKILL'), 240000)
        p.stderr.on('data', c => { err = (err + c).slice(-1200) })
        p.on('error', e => { clearTimeout(timer); reject(e) })
        p.on('close', code => {
            clearTimeout(timer)
            code === 0 ? resolve() : reject(new Error(err.trim() || 'YTDLP_FAILED'))
        })
    })
}

async function hdReel(url) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'creel-dl-'))
    try {
        const file = path.join(dir, 'out.mp4')
        const args = [
            '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '20',
            '--max-filesize', String(MAX_BYTES),
            '-S', 'res,vcodec:h264', '-f', 'bv*+ba/b', '--merge-output-format', 'mp4',
            '-o', file
        ]
        if (FFMPEG !== 'ffmpeg' && fs.existsSync(FFMPEG)) {
            const loc = fs.statSync(FFMPEG).isDirectory() ? FFMPEG : path.dirname(FFMPEG)
            args.push('--ffmpeg-location', loc)
        }
        if (process.env.YTDLP_COOKIES) args.push('--cookies', process.env.YTDLP_COOKIES)
        if (process.env.YTDLP_PROXY) args.push('--proxy', process.env.YTDLP_PROXY)

        await runYtdlp(await ytdlpBin(), [...args, url])
        if (!fs.existsSync(file)) throw new Error('YTDLP_NO_FILE')
        return await toH264(await fs.promises.readFile(file))
    } catch (e) {
        console.log('[CREEL] HD download failed, using normal quality:', e.message)
        return null
    } finally {
        fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    }
}

async function resolveChannel(conn, text) {
    const jid = text.match(NEWSLETTER_JID_RE)
    if (jid) return { jid: jid[0].toLowerCase(), name: null }
    const link = text.match(CHANNEL_LINK_RE)
    if (!link) return null
    if (typeof conn?.newsletterMetadata !== 'function') throw new Error('CHANNEL_NOT_FOUND')
    const meta = await conn.newsletterMetadata('invite', link[1])
    if (!meta?.id) throw new Error('CHANNEL_NOT_FOUND')
    return { jid: meta.id, name: meta.name ?? meta.thread_metadata?.name?.text ?? null }
}

function errorText(e) {
    if (e?.message === 'CHANNEL_NOT_FOUND') return 'Channel not found. Check the link.'
    if (e?.message === 'NO_RESULT') return 'Could not get that reel. Check that the link is public.'
    if (e?.message === 'FILE_TOO_LARGE') return 'Media is too large to send to WhatsApp.'
    return friendly(e)
}

cmd({
    pattern: 'creel',
    alias: ['channelreel'],
    desc: 'Send an Instagram reel to a WhatsApp channel.',
    category: 'owner',
    react: '🎬',
    filename: __filename
},
async (conn, mek, m, { q, quoted, prefix, isOwner, isSudo, getSettings, reply }) => {
    try {
        if (!isOwner && !isSudo) return reply('Only the bot owner can use this command.')

        const input = String(q || '')
        const quotedText = quoted?.msg?.text || quoted?.msg?.caption || quoted?.text ||
            quoted?.conversation || quoted?.extendedTextMessage?.text || ''
        const igMatch = input.match(IG_RE) || String(quotedText).match(IG_RE)
        const channel = await resolveChannel(conn, `${input} ${quotedText}`)

        if (!channel || !igMatch) {
            return reply(
                `Usage:\n` +
                `${prefix}creel <channel link/jid> , <reel link>\n` +
                `Reply to a reel link: ${prefix}creel <channel link/jid>`
            )
        }

        const name = channel.name || channel.jid
        await reply(`Sending reel to *${name}* ...`)

        const igUrl = igMatch[0].split('?')[0]
        let data = null
        try {
            ({ data } = await axios.get(IG_API + encodeURIComponent(igUrl), { timeout: 30000 }))
        } catch (e) {
            console.log('[CREEL] api failed:', e.message)
        }

        const items = Array.isArray(data?.data) ? data.data.filter(i => i?.url) : []
        let caption = mainCaption(apiCaption(data)) || mainCaption(await pageCaption(igUrl))
        if (!caption && typeof getSettings === 'function') {
            try { caption = String((await getSettings())?.caption || '').trim() } catch {}
        }
        if (!caption) caption = DEFAULT_CAPTION

        let sent = 0
        let lastErr = null

        const isVideoUrl = /\/(?:reel|reels|tv)\//i.test(igUrl)
        const hd = isVideoUrl ? await hdReel(igUrl) : null

        if (hd) {
            await conn.sendMessage(channel.jid, { video: hd, mimetype: 'video/mp4', caption })
            sent++
        } else {
            if (!items.length) throw new Error('NO_RESULT')
            for (const item of items.slice(0, MAX_ITEMS)) {
                try {
                    const { res } = await fetchSafe(item.url)
                    const contentLen = Number(res.headers['content-length'] || 0)
                    if (contentLen > MAX_BYTES) {
                        res.data?.destroy?.()
                        throw new Error('FILE_TOO_LARGE')
                    }
                    const buffer = await toBuffer(res.data)
                    if (buffer.length > MAX_BYTES) throw new Error('FILE_TOO_LARGE')

                    const isVideo = item.type === 'video' || /\.(mp4|mov|webm)(\?|$)/i.test(item.url)
                    const payload = isVideo
                        ? { video: await toH264(buffer), mimetype: 'video/mp4', caption }
                        : { image: buffer, caption }

                    await conn.sendMessage(channel.jid, payload)
                    sent++
                } catch (err) {
                    lastErr = err
                    console.log('[CREEL] item failed:', err.message)
                }
            }
        }

        if (!sent) throw lastErr || new Error('NO_RESULT')
        await reply(`Sent to ${name} ✅`)
    } catch (e) {
        console.log('[CREEL]', e)
        return reply(errorText(e))
    }
})
