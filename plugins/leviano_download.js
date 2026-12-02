//Leviano Xd
const axios = require('axios')
const dns = require('dns').promises
const net = require('net')
const yts = require('yt-search')
const { cmd } = require('../command')

const { ytdlpDownload } = require('../lib/ytdlp')
const { savetubeDownload } = require('../lib/savetube')

const MAX_MB = 500
const MAX_BYTES = MAX_MB * 1024 * 1024
const MAX_MINUTES = 100
const COOLDOWN_MS = 8000
const lastUse = new Map()

const waitReact = (conn, from, mek) => conn.sendMessage(from, { react: { text: '⏳', key: mek.key } }).catch(() => {})

const customCaption = async (getSettings) => { try { return String((await getSettings()).caption || '').trim() } catch (e) { return '' } }

const waitTurn = async (id, conn, from, mek) => {
    const slot = Math.max(Date.now(), (lastUse.get(id) || 0) + COOLDOWN_MS)
    const delay = slot - Date.now()
    if (delay > 300000) return false
    lastUse.set(id, slot)
    if (delay > 0) {
        conn?.sendMessage(from, { react: { text: '⏳', key: mek.key } }).catch(() => {})
        await new Promise(r => setTimeout(r, delay))
    }
    return true
}

function isPrivateIp(ip) {
    if (net.isIPv6(ip)) {
        const v = ip.toLowerCase()
        if (v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true
        const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
        return mapped ? isPrivateIp(mapped[1]) : false
    }
    const [a, b] = ip.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
}

async function assertPublic(u) {
    const url = new URL(u)
    if (!/^https?:$/.test(url.protocol)) throw new Error('BAD_URL')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true })
    if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('BLOCKED_URL')
    return url
}

// extraHeaders lets callers add Referer etc. (some file hosts reject bare requests)
async function fetchSafe(u, hops = 4, extraHeaders = {}) {
    let current = u
    for (let i = 0; i <= hops; i++) {
        await assertPublic(current)
        const res = await axios.get(current, {
            responseType: 'stream', maxRedirects: 0, timeout: 20000,
            validateStatus: s => s < 400,
            headers: { 'User-Agent': 'Mozilla/5.0', ...extraHeaders }
        })
        if (res.status >= 300) {
            res.data.destroy()
            if (res.headers.location) {
                current = new URL(res.headers.location, current).href
                continue
            }
            throw new Error(`HTTP_${res.status}`)
        }
        return { res, url: current }
    }
    throw new Error('TOO_MANY_REDIRECTS')
}

function toBuffer(stream, max = MAX_BYTES) {
    return new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        let done = false
        stream.on('data', c => {
            if (done) return
            size += c.length
            if (size > max) { done = true; stream.destroy(); return reject(new Error('FILE_TOO_LARGE')) }
            chunks.push(c)
        })
        stream.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)) } })
        stream.on('error', e => { if (!done) { done = true; reject(e) } })
    })
}

const SORRY = [
    '_SORRY, ERROR. TRY AGAIN_',
    '_OOPS, SOMETHING WENT WRONG. TRY AGAIN_',
    '_SORRY, COULD NOT DO THAT. PLEASE TRY AGAIN_',
    '_ERROR, PLEASE TRY AGAIN_'
]
const sorry = () => SORRY[Math.floor(Math.random() * SORRY.length)]
const friendly = (e) => {
    const m = String(e?.message || e)
    if (m === 'FILE_TOO_LARGE') return `File is larger than ${MAX_MB} MB.`
    if (m === 'BLOCKED_URL' || m === 'BAD_URL') return 'That link is not allowed.'
    if (m === 'TOO_LONG') return `Video is longer than ${MAX_MINUTES} minutes.`
    if (m === 'NO_RESULT') return 'No results found.'
    if (m === 'NO_MEDIA') return 'Could not find a video or photo in that post.'
    if (m === 'YT_BLOCKED') return 'YouTube is blocking this server right now. Try again later.'
    if (['YTDLP_FAILED', 'NO_YTDL', 'API_FAIL'].includes(m)) return 'Could not download that video right now. Try another link or try again later.'
    return sorry()
}

const YT_RE = /(youtu\.be\/|youtube\.com\/(watch|shorts|live))/i

const YT_ID_RE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s&]*&)*v=|shorts\/|live\/|embed\/))([A-Za-z0-9_-]{11})/i

// backup search: reads the YouTube results page directly (used when yt-search breaks)
async function scrapeSearch(q) {
    const { data } = await axios.get('https://www.youtube.com/results', {
        params: { search_query: q }, timeout: 20000,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1' }
    })
    const json = (String(data).match(/ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) || [])[1]
    if (!json) throw new Error('SEARCH_PARSE_FAIL')
    const out = []
    const walk = (o) => {
        if (!o || typeof o !== 'object') return
        const v = o.videoRenderer
        if (v?.videoId) {
            const timestamp = v.lengthText?.simpleText || ''
            out.push({
                url: `https://youtube.com/watch?v=${v.videoId}`,
                title: v.title?.runs?.map(x => x.text).join('') || 'YouTube video',
                thumbnail: `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
                author: { name: v.ownerText?.runs?.[0]?.text || '' },
                timestamp,
                seconds: toSeconds(timestamp),
                views: Number(String(v.viewCountText?.simpleText || '').replace(/\D/g, '')) || 0
            })
            return
        }
        Object.values(o).forEach(walk)
    }
    walk(JSON.parse(json))
    return out
}

async function searchList(q) {
    try {
        const list = (await yts(q))?.videos || []
        if (list.length) return list
    } catch (e) { console.log('[SEARCH] yt-search failed:', e?.message || e) }
    return scrapeSearch(q)
}

async function resolveVideo(q) {
    let video
    const id = (String(q).match(YT_ID_RE) || [])[1]
    if (id) {
        // if the direct id lookup fails, fall back to a normal search
        try { video = await yts({ videoId: id }) }
        catch (e) { video = null }
        if (!video) video = (await searchList(id)).find(x => x.url.includes(id))
    } else {
        video = (await searchList(q))[0]
    }
    if (!video) throw new Error('NO_RESULT')
    if (video.seconds > MAX_MINUTES * 60) throw new Error('TOO_LONG')
    return video
}

const toSeconds = (d) => String(d || '').split(':').reduce((a, b) => a * 60 + (Number(b) || 0), 0)

const PREFERRED = ['downloadUrl', 'download_url', 'download', 'dl_url', 'dl', 'link', 'audio', 'mp3', 'video', 'mp4', 'url', 'src']
// never treat the YouTube page or a thumbnail as the media file
const NOT_MEDIA = /youtu\.be\/|youtube\.com\/|ytimg\.com\/|\.(jpe?g|png|webp|gif)(\?|$)/i

// find the media link inside any response shape
function findLink(obj) {
    const seen = new Set()
    const walk = (o, depth = 0) => {
        if (o == null || depth > 5) return null
        if (typeof o === 'string') return (/^https?:\/\//i.test(o) && !NOT_MEDIA.test(o)) ? o : null
        if (typeof o !== 'object' || seen.has(o)) return null
        seen.add(o)
        for (const k of PREFERRED) if (k in o) { const r = walk(o[k], depth + 1); if (r) return r }
        for (const [k, v] of Object.entries(o)) {
            if (/thumb|image|avatar|creator|author|channel|owner|developer/i.test(k)) continue
            const r = walk(v, depth + 1); if (r) return r
        }
        return null
    }
    return walk(obj)
}

// ---- ZellRayy API (main)  https://zellrayy.com/docs
const ZELL_BASE = 'https://zellrayy.com'
const ZELL = {
    audio: {
        path: '/download/ytplaymusic/v2',
        param: 'q'
    },
    video: {
        // zellrayy docs il ulla mp4 endpoint path ivide idu, eg: '/download/...'
        path: '',
        param: 'url'
    }
}

async function zellLink(query, kind = 'audio') {
    const { path, param } = ZELL[kind]
    if (!path) throw new Error('API_FAIL')
    try {
        const { data } = await axios.get(ZELL_BASE + path, {
            params: { [param]: query }, timeout: 30000, headers: { 'User-Agent': 'Mozilla/5.0' }
        })
        if (data?.status === false || data?.success === false) {
            console.log('[ZELL] api said no:', JSON.stringify(data).slice(0, 800))
            throw new Error('API_FAIL')
        }
        const link = findLink(data)
        if (!link) {
            console.log('[ZELL] no link in response:', JSON.stringify(data).slice(0, 800))
            throw new Error('API_FAIL')
        }
        // relative links ("/files/x.mp3") are already skipped by findLink
        return link
    } catch (e) {
        if (e.response) console.log('[ZELL] HTTP', e.response.status, JSON.stringify(e.response.data).slice(0, 800))
        throw e
    }
}

// ---- jerrycoder.zone.id (backup)
const BASE = 'https://www.jerrycoder.zone.id'
const PATHS = {
    audio: '/ytmp3dl',
    video: '/ytmp4dl'
}

// kind: 'audio' | 'video'. Returns a direct download link.
async function jerryLink(videoUrl, kind, quality, timeout = 90000) {
    const params = { url: videoUrl }
    if (quality) params.quality = quality
    const { data } = await axios.get(BASE + PATHS[kind], { params, timeout, headers: { 'User-Agent': 'Mozilla/5.0' } })
    if (data?.status === false || data?.success === false) throw new Error('API_FAIL')
    const link = findLink(data)
    if (!link) {
        console.log('[JERRY] no link in response:', JSON.stringify(data).slice(0, 500))
        throw new Error('API_FAIL')
    }
    return link
}

// search with yt-search (no external search API needed)
async function searchSong(q) {
    const v = await resolveVideo(q)
    return {
        url: v.url,
        title: v.title,
        thumbnail: v.thumbnail || v.image || '',
        channel: v.author?.name || '',
        duration: v.timestamp || '',
        views: v.views ? Number(v.views).toLocaleString() : ''
    }
}

// run a step with a hard timeout so one dead API can't stall the whole chain
const withTimeout = (p, ms, name) => {
    let t
    return Promise.race([
        p,
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${name}_TIMEOUT`)), ms) })
    ]).finally(() => clearTimeout(t))
}

// fetch a media link safely (with Referer + retries) and return { buffer, mime }
async function grab(link, expect = 'audio') {
    let last
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const host = new URL(link).origin
            const { res } = await fetchSafe(link, 4, { Referer: host + '/', Accept: '*/*' })
            const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
            console.log(`[GRAB] try ${attempt} status=${res.status} type=${type} len=${res.headers['content-length']}`)
            if (/^text\/|html|json/.test(type)) { res.data.destroy(); throw new Error('API_FAIL') }
            if (expect === 'video' && /^audio\//.test(type)) { res.data.destroy(); throw new Error('API_FAIL') }
            if (Number(res.headers['content-length']) > MAX_BYTES) { res.data.destroy(); throw new Error('FILE_TOO_LARGE') }
            const buffer = await toBuffer(res.data)
            if (buffer.length < 10 * 1024) throw new Error('API_FAIL') // error page / empty file
            return { buffer, mime: type }
        } catch (e) {
            if (e.message === 'FILE_TOO_LARGE' || e.message === 'BLOCKED_URL' || e.message === 'BAD_URL') throw e
            last = e
            console.log(`[GRAB] try ${attempt} failed:`, e.message, e.response?.status || '')
            if (attempt < 3) await new Promise(r => setTimeout(r, 2500)) // file may still be converting
        }
    }
    throw last
}

async function downloadViaZell(query, kind = 'audio') {
    return grab(await withTimeout(zellLink(query, kind), 35000, 'ZELL'), kind)
}

async function downloadViaJerry(videoUrl, kind = 'audio') {
    return grab(await withTimeout(jerryLink(videoUrl, kind, undefined, 60000), 65000, 'JERRY'), kind)
}

// extra fallback APIs: ivide cherkkam, eg: ['https://a/api?url=']
const EXTRA_APIS = []
async function downloadViaExtra(videoUrl) {
    let last
    for (const base of EXTRA_APIS) {
        try {
            const { data } = await axios.get(base + encodeURIComponent(videoUrl), { timeout: 25000, headers: { 'User-Agent': 'Mozilla/5.0' } })
            const link = findLink(data)
            if (link) return await grab(link)
        } catch (e) { last = e; console.log('[EXTRA API] failed:', base, e?.message) }
    }
    throw last || new Error('API_FAIL')
}

async function downloadViaSavetube(videoUrl) {
    const result = await withTimeout(savetubeDownload(videoUrl, 'mp3'), 40000, 'SAVETUBE')
    if (!result?.url) throw new Error('API_FAIL')
    return grab(result.url)
}

async function downloadViaYtdlp(videoUrl, kind = 'audio') {
    const r = await withTimeout(ytdlpDownload(videoUrl, { kind, maxBytes: MAX_BYTES }), kind === 'video' ? 300000 : 120000, 'YTDLP')
    return { buffer: r.buffer, mime: r.mime || (kind === 'video' ? 'video/mp4' : 'audio/mpeg') }
}

async function firstThatWorks(label, steps) {
    let last
    for (const step of steps) {
        try { return await step() }
        catch (e) {
            if (e?.message === 'FILE_TOO_LARGE') throw e
            console.log(`[${label}] ${step.name || 'method'} failed:`, e?.message || e,
                e?.response?.status || '', e?.config?.url || '')
            if (!last || e?.message === 'YT_BLOCKED' || last?.message !== 'YT_BLOCKED') last = e
        }
    }
    // network errors get the same clear message as API_FAIL
    if (!['YT_BLOCKED', 'YTDLP_FAILED', 'NO_YTDL'].includes(last?.message)) throw new Error('API_FAIL')
    throw last
}

// returns { buffer, mime }. title is optional (used for a second ZellRayy search)
const downloadMp3 = (videoUrl, title) => firstThatWorks('YT-AUDIO', [
    function zellByUrl() { return downloadViaZell(videoUrl) },
    function zellByTitle() { if (!title) throw new Error('API_FAIL'); return downloadViaZell(title) },
    function savetubeApi() { return downloadViaSavetube(videoUrl) },
    function jerryApi() { return downloadViaJerry(videoUrl) },
    function extraApis() { return downloadViaExtra(videoUrl) },
    function ytDlp() { return downloadViaYtdlp(videoUrl) }
])

const downloadMp4 = (videoUrl) => firstThatWorks('YT-VIDEO', [
    function zellApi() { return downloadViaZell(videoUrl, 'video') },
    function jerryApi() { return downloadViaJerry(videoUrl, 'video') },
    function ytDlp() { return downloadViaYtdlp(videoUrl, 'video') }
])

const infoCaption = (v, status) => `*࿇${v.title}*\n\n࿇${v.channel || 'Unknown'}\n࿇ ${v.duration || '-'}\n࿇ ${v.views || '-'}\n࿇ ${v.url}\n\n${status}`

// a bad thumbnail must never block the download
async function sendInfo(conn, from, mek, v, status, reply) {
    const caption = infoCaption(v, status)
    try {
        if (v.thumbnail) await conn.sendMessage(from, { image: { url: v.thumbnail }, caption }, { quoted: mek })
        else await reply(caption)
    } catch (e) {
        console.log('[YT] thumbnail failed:', e.message)
        await reply(caption).catch(() => {})
    }
}

cmd({
    pattern: "play",
    alias: ["song", "ytmp3"],
    desc: "Download a song from YouTube. Usage: /play <name or link>",
    category: "download",
    react: "🎧",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, sender, reply }) => {
    let searchError = ''
    try {
        if (!q) return reply(`Usage: ${prefix}play <song name or YouTube link>`)
        if (!(await waitTurn(sender, conn, from, mek))) return

        await waitReact(conn, from, mek)
        let v
        try {
            v = await searchSong(q.trim())
            await sendInfo(conn, from, mek, v, 'Downloading audio…', reply)
        } catch (e) {
            if (e.message === 'TOO_LONG') throw e
            // search is down: ZellRayy can search by name itself
            console.log('[PLAY] search failed:', e?.message || e)
            searchError = e?.message || String(e)
            v = { url: q.trim(), title: q.trim() }
        }

        let audioMsg
        try {
            const { buffer, mime } = await downloadMp3(v.url, v.title)
            audioMsg = {
                audio: buffer,
                mimetype: /mp4|m4a|aac/.test(mime) ? 'audio/mp4' : 'audio/mpeg',
                fileName: `${v.title}.mp3`
            }
        } catch (err) {
            if (['FILE_TOO_LARGE', 'BLOCKED_URL', 'BAD_URL'].includes(err.message)) throw err
            // last resort: let WhatsApp fetch the public URL itself
            console.log('[PLAY] buffer path failed, trying direct url:', err.message)
            let link
            try {
                link = await zellLink(v.url).catch(() => jerryLink(v.url, 'audio', undefined, 30000))
                await assertPublic(link)
            } catch (fallbackErr) {
                console.log('[PLAY] direct url failed:', fallbackErr?.message || fallbackErr)
                throw err
            }
            audioMsg = { audio: { url: link }, mimetype: 'audio/mpeg', fileName: `${v.title}.mp3` }
        }

        await conn.sendMessage(from, audioMsg, { quoted: mek })
        await conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {})
    } catch (e) {
        console.log('[PLAY] error:', e)
        conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {})
        reply(`${friendly(e)}\n\nReason: ${String(e?.message || e).slice(0, 150)}${searchError ? `\nSearch: ${searchError.slice(0, 150)}` : ''}`)
    }
})

cmd({
    pattern: "yt",
    alias: ["video", "ytmp4"],
    desc: "Download a YouTube video. Usage: /yt <name or link>",
    category: "download",
    react: "🎬",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, sender, getSettings, reply }) => {
    try {
        if (!q) return reply(`Usage: ${prefix}yt <video name or YouTube link>`)
        const CUSTOM = await customCaption(getSettings)
        if (!(await waitTurn(sender, conn, from, mek))) return

        await waitReact(conn, from, mek)
        const v = await searchSong(q.trim())
        if (toSeconds(v.duration) > MAX_MINUTES * 60) throw new Error('TOO_LONG')
        await sendInfo(conn, from, mek, v, 'Downloading video…', reply)

        const { buffer } = await downloadMp4(v.url)
        await conn.sendMessage(from, { video: buffer, mimetype: 'video/mp4', caption: CUSTOM || `*${v.title}*` }, { quoted: mek })
        await conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {})
    } catch (e) {
        console.log('[YT] error:', e)
        conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {})
        reply(friendly(e))
    }
})

// ---- yts uses @itsliaaa/starcore (only this command). Starcore re-exports its Baileys
// message builders, so the card is built with them and sent over the bot's own connection.
let _starcore
const loadStarcore = () => {
    if (_starcore !== undefined) return _starcore
    try { _starcore = require('@itsliaaa/starcore') }
    catch (e) { console.log('starcore not available:', e.message); _starcore = null }
    return _starcore
}

cmd({
    pattern: "yts",
    alias: ["ytsearch"],
    desc: "Search YouTube. Usage: /yts <query>",
    category: "download",
    react: "🔎",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, reply }) => {
    try {
        if (!q) return reply(`Usage: ${prefix}yts <search words>`)
        const list = (await searchList(q)).slice(0, 8)
        if (!list.length) return reply('No results found.')

        // 1) Card carousel (starcore): one card per result, each with Copy link + Open buttons
        const sc = loadStarcore()
        if (sc && typeof sc.generateWAMessage === 'function') {
            try {
                const cards = list.filter(v => v.thumbnail || v.image).slice(0, 8).map(v => ({
                    image: { url: v.thumbnail || v.image },
                    caption: `*${String(v.title).slice(0, 90)}*\n⏱ ${v.timestamp || '-'}  •  👤 ${v.author?.name || '-'}\n👁 ${v.views ? v.views.toLocaleString() : '-'} views`,
                    footer: `${prefix}play <link> | ${prefix}yt <link>`,
                    nativeFlow: [
                        { text: '📋 Copy link', copy: v.url },
                        { text: '▶ Open', url: v.url }
                    ]
                }))
                if (cards.length) {
                    const msg = await sc.generateWAMessage(from, {
                        text: `*🔎 YouTube results for:* ${q}`,
                        footer: `${cards.length} results`,
                        cards
                    }, {
                        userJid: conn.user.id,
                        upload: conn.waUploadToServer,
                        quoted: mek,
                        messageId: undefined
                    })
                    const isGroup = from.endsWith('@g.us')
                    const biz = { tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }
                    const additionalNodes = isGroup ? [biz] : [biz, { tag: 'bot', attrs: { biz_bot: '1' } }]
                    await conn.relayMessage(from, msg.message, { messageId: msg.key.id, additionalNodes })
                    return
                }
            } catch (err) {
                console.log('yts starcore card failed, using text:', err.message)
            }
        }

        // 2) Fallback: image + text list
        const text = `*🔎 YouTube results for:* ${q}\n\n` + list.map((v, i) =>
            `*${i + 1}. ${v.title}*\n⏱ ${v.timestamp || '-'}  •  👤 ${v.author?.name || '-'}\n🔗 ${v.url}`).join('\n\n') +
            `\n\n➤ Download audio: *${prefix}play <link>*\n➤ Download video: *${prefix}yt <link>*`
        const thumb = list[0].thumbnail || list[0].image
        if (thumb) {
            try { return await conn.sendMessage(from, { image: { url: thumb }, caption: text }, { quoted: mek }) }
            catch (e) { console.log('yts thumbnail failed:', e.message) }
        }
        await conn.sendMessage(from, { text }, { quoted: mek })
    } catch (e) { console.log(e); reply(friendly(e)) }
})

cmd({
    pattern: "tiktok",
    alias: ["tt"],
    desc: "Download a TikTok video without watermark. Usage: /tiktok <link>",
    category: "download",
    react: "🎵",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, sender, getSettings, reply }) => {
    try {
        const CUSTOM = await customCaption(getSettings)
        if (!/tiktok\.com/i.test(q || '')) return reply(`Usage: ${prefix}tiktok <TikTok link>`)
        if (!(await waitTurn(sender, conn, from, mek))) return
        await waitReact(conn, from, mek)
        const { data } = await axios.post('https://www.tikwm.com/api/', new URLSearchParams({ url: q.trim(), hd: '1' }), { timeout: 20000 })
        const d = data?.data
        const rawLink = d?.hdplay || d?.play
        if (!rawLink) throw new Error('NO_RESULT')
        const link = new URL(rawLink, 'https://www.tikwm.com').href
        const { res } = await fetchSafe(link)
        const size = Number(res.headers['content-length'] || 0)
        if (size > MAX_BYTES) { res.data.destroy(); throw new Error('FILE_TOO_LARGE') }
        const video = await toBuffer(res.data)
        await conn.sendMessage(from, { video, mimetype: 'video/mp4', caption: CUSTOM || `*${d.title || 'TikTok video'}*\n${d.author?.nickname || ''}` }, { quoted: mek })
    } catch (e) { console.log(e); reply(friendly(e)) }
})

const IG_API = 'https://api-aswin-sparky.koyeb.app/api/downloader/igdl?url='
const IG_RE = /https?:\/\/(?:www\.)?instagram\.com\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]+[^\s]*/i
const IG_MAX_ITEMS = 10

cmd({
    pattern: "insta",
    alias: ["ig", "igdl", "instagram", "reel"],
    desc: "Download Instagram reels, videos and photos. Usage: /insta <link>",
    category: "download",
    react: "📥",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, quoted, sender, getSettings, reply }) => {
    try {
        const CUSTOM = await customCaption(getSettings)
        const quotedText = quoted?.msg?.text || quoted?.msg?.caption || quoted?.text || ''
        const match = (q || '').match(IG_RE) || String(quotedText).match(IG_RE)
        if (!match) return reply(`Usage: ${prefix}insta <Instagram reel / post link>`)

        if (!(await waitTurn(sender, conn, from, mek))) return

        const igUrl = match[0].split('?')[0]
        await waitReact(conn, from, mek)

        const { data } = await axios.get(IG_API + encodeURIComponent(igUrl), { timeout: 30000 })
        const items = Array.isArray(data?.data) ? data.data.filter(i => i?.url) : []
        if (!data?.status || !items.length) throw new Error('NO_RESULT')

        const caption = CUSTOM || '𝑳𝜺𝝂𝜾⃮⃯⃔𝜶𝜼𝝄♪🤍'
        let sent = 0, lastErr = null
        for (const item of items.slice(0, IG_MAX_ITEMS)) {
            try {
                const { res } = await fetchSafe(item.url)
                const size = Number(res.headers['content-length'] || 0)
                if (size > MAX_BYTES) { res.data.destroy(); throw new Error('FILE_TOO_LARGE') }
                const buffer = await toBuffer(res.data)
                const msg = item.type === 'video'
                    ? { video: buffer, mimetype: 'video/mp4', caption }
                    : { image: buffer, caption }
                await conn.sendMessage(from, msg, { quoted: mek })
                sent++
            } catch (err) { lastErr = err; console.log('[IGDL] item failed:', err.message) }
        }

        if (!sent) throw lastErr || new Error('NO_RESULT')
        await conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {})
    } catch (e) {
        console.log(e)
        conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {})
        reply(friendly(e))
    }
})

const TW_RE = /https?:\/\/(?:www\.|mobile\.)?(?:twitter|x|fxtwitter|vxtwitter|fixupx)\.com\/(?:[A-Za-z0-9_]+|i(?:\/web)?)\/status(?:es)?\/(\d+)/i
const UA = { 'User-Agent': 'Mozilla/5.0' }
const TW_MAX_ITEMS = 10

async function twitterMedia(id) {
    try {
        const { data } = await axios.get(`https://api.fxtwitter.com/status/${id}`, { timeout: 20000, headers: UA })
        const t = data?.tweet
        const media = t?.media || t?.quote?.media
        const all = media?.all || [...(media?.videos || []), ...(media?.photos || [])]
        const items = all.filter(i => i?.url).map(i => ({ type: i.type === 'photo' ? 'image' : i.type, url: i.url }))
        if (items.length) return { items, text: t?.text || '', author: t?.author?.name || '' }
    } catch (e) { console.log('[TWITTER] fxtwitter failed:', e?.message || e) }

    try {
        const { data } = await axios.get(`https://api.vxtwitter.com/Twitter/status/${id}`, { timeout: 20000, headers: UA })
        const items = (data?.media_extended || []).filter(i => i?.url).map(i => ({ type: i.type, url: i.url }))
        if (items.length) return { items, text: data?.text || '', author: data?.user_name || '' }
    } catch (e) { console.log('[TWITTER] vxtwitter failed:', e?.message || e) }
    return null
}

cmd({
    pattern: "twitter",
    alias: ["tw", "twdl", "xdl", "twitterdl"],
    desc: "Download Twitter / X videos, GIFs and photos. Usage: /twitter <tweet link>",
    category: "download",
    react: "🐦",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, quoted, sender, getSettings, reply }) => {
    try {
        const CUSTOM = await customCaption(getSettings)
        const quotedText = quoted?.msg?.text || quoted?.msg?.caption || quoted?.text || ''
        const match = (q || '').match(TW_RE) || String(quotedText).match(TW_RE)
        if (!match) return reply(`Usage: ${prefix}twitter <tweet link>`)
        if (!(await waitTurn(sender, conn, from, mek))) return
        await waitReact(conn, from, mek)

        const found = await twitterMedia(match[1])
        if (!found) {
            let file
            try { file = await ytdlpDownload(match[0], { kind: 'video', maxBytes: MAX_BYTES }) }
            catch (err) { if (err.message === 'FILE_TOO_LARGE') throw err; console.log('[TWITTER] yt-dlp failed:', err.message); throw new Error('NO_MEDIA') }
            return await conn.sendMessage(from, { video: file.buffer, mimetype: 'video/mp4', caption: CUSTOM || '𝑳𝜺𝝂𝜾⃮⃯⃔𝜶𝜼𝝄♪🤍' }, { quoted: mek })
        }

        const text = found.text.replace(/https?:\/\/t\.co\/\S+/g, '').trim().slice(0, 300)
        const caption = CUSTOM || `${found.author ? `*${found.author}*\n` : ''}${text}`.trim() || '𝑳𝜺𝝂𝜾⃮⃯⃔𝜶𝜼𝝄♪ 🤍'
        let sent = 0, lastErr = null
        for (const item of found.items.slice(0, TW_MAX_ITEMS)) {
            try {
                const { res } = await fetchSafe(item.url)
                const size = Number(res.headers['content-length'] || 0)
                if (size > MAX_BYTES) { res.data.destroy(); throw new Error('FILE_TOO_LARGE') }
                const buffer = await toBuffer(res.data)
                const cap = sent === 0 ? caption : undefined
                let msg
                if (item.type === 'video') msg = { video: buffer, mimetype: 'video/mp4', caption: cap }
                else if (item.type === 'gif') msg = { video: buffer, mimetype: 'video/mp4', gifPlayback: true, caption: cap }
                else msg = { image: buffer, caption: cap }
                await conn.sendMessage(from, msg, { quoted: mek })
                sent++
            } catch (err) { lastErr = err; console.log('[TWITTER] item failed:', err.message) }
        }
        if (!sent) throw lastErr || new Error('NO_MEDIA')
    } catch (e) { console.log(e); reply(friendly(e)) }
})

const FB_RE = /https?:\/\/(?:[a-z0-9-]+\.)?(?:facebook\.com|fb\.watch|fb\.com)\/[^\s]+/i

cmd({
    pattern: "facebook",
    alias: ["fb", "fbdl", "facebookdl"],
    desc: "Download a public Facebook video or reel. Usage: /facebook <link>",
    category: "download",
    react: "📘",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, quoted, sender, getSettings, reply }) => {
    try {
        const CUSTOM = await customCaption(getSettings)
        const quotedText = quoted?.msg?.text || quoted?.msg?.caption || quoted?.text || ''
        const match = (q || '').match(FB_RE) || String(quotedText).match(FB_RE)
        if (!match) return reply(`Usage: ${prefix}facebook <Facebook video / reel link>`)
        if (!(await waitTurn(sender, conn, from, mek))) return
        await waitReact(conn, from, mek)

        const { buffer } = await ytdlpDownload(match[0], { kind: 'video', maxBytes: MAX_BYTES })
        await conn.sendMessage(from, { video: buffer, mimetype: 'video/mp4', caption: CUSTOM || '𝑳𝜺𝝂𝜾⃮⃯⃔𝜶𝜼𝝄♪🤍' }, { quoted: mek })
    } catch (e) { console.log(e); reply(friendly(e)) }
})

cmd({
    pattern: "dl",
    alias: ["download", "getfile"],
    desc: "Download a file from a direct link. Usage: /dl <url>",
    category: "download",
    react: "📥",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, sender, reply }) => {
    try {
        const link = (q || '').trim().split(/\s+/)[0]
        if (!/^https?:\/\//i.test(link)) return reply(`Usage: ${prefix}dl <direct file link>`)
        if (!(await waitTurn(sender, conn, from, mek))) return
        const { res, url } = await fetchSafe(link)
        const size = Number(res.headers['content-length'] || 0)
        if (size > MAX_BYTES) { res.data.destroy(); throw new Error('FILE_TOO_LARGE') }
        await waitReact(conn, from, mek)
        const buffer = await toBuffer(res.data)
        const mime = (res.headers['content-type'] || 'application/octet-stream').split(';')[0].trim()
        const disp = /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(res.headers['content-disposition'] || '')
        const rawName = (disp?.[1] || new URL(url).pathname.split('/').pop() || 'file').trim()
        let name = 'file'
        try { name = decodeURIComponent(rawName) || 'file' } catch { name = rawName || 'file' }
        let msg
        if (mime.startsWith('image/')) msg = { image: buffer, caption: name }
        else if (mime.startsWith('video/')) msg = { video: buffer, mimetype: mime, caption: name }
        else if (mime.startsWith('audio/')) msg = { audio: buffer, mimetype: mime, fileName: name }
        else msg = { document: buffer, mimetype: mime, fileName: name }
        await conn.sendMessage(from, msg, { quoted: mek })
    } catch (e) { console.log(e); reply(friendly(e)) }
})

// NOTE: downloadMp3 resolves to { buffer, mime } (not a raw Buffer).
// Any other plugin that imports it must use `.buffer`.
module.exports = { searchSong, downloadMp3, downloadMp4, toSeconds, YT_RE, MAX_MINUTES, fetchSafe, toBuffer, friendly, MAX_BYTES }
