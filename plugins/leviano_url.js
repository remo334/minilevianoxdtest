//Leviano Xd
// .url  -> reply to any photo / video / audio / sticker / file with .url and get its link
//          (a photo or video sent with the caption .url works too)
//
// This file loads after Leviano_Main.js, so its `url` replaces the old one.
// Aliases: tourl, upload
const { getContentType, downloadContentFromMessage } = require('@whiskeysockets/baileys')
const { cmd, commands } = require('../command')

// drop the older .url from Leviano_Main.js (this one does the same job and more)
for (let i = commands.length - 1; i >= 0; i--) {
    if (commands[i].pattern === 'url' && !String(commands[i].filename).endsWith('url.js')) commands.splice(i, 1)
}

const MAX_BYTES = 100 * 1024 * 1024
const COOLDOWN_MS = 5000
const lastUse = new Map()
const cooldown = (id) => {
    const wait = (lastUse.get(id) || 0) + COOLDOWN_MS - Date.now()
    if (wait > 0) return Math.ceil(wait / 1000)
    lastUse.set(id, Date.now())
    return 0
}

// ---- find the media ------------------------------------------------------------------

const MEDIA_TYPES = ['videoMessage', 'imageMessage', 'audioMessage', 'stickerMessage', 'documentMessage']
function unwrap(msg) {
    for (let i = 0; i < 4 && msg; i++) {
        const inner = msg.viewOnceMessage?.message || msg.viewOnceMessageV2?.message ||
            msg.viewOnceMessageV2Extension?.message || msg.ephemeralMessage?.message ||
            msg.documentWithCaptionMessage?.message
        if (!inner) break
        msg = inner
    }
    return msg
}
function pick(msg) {
    msg = unwrap(msg)
    if (!msg || typeof msg !== 'object') return null
    const type = MEDIA_TYPES.find(t => msg[t])
    return type ? { type, node: msg[type] } : null
}
// the replied message first, then the message itself (photo / video sent with the .url caption)
function selectMedia(mek, quoted) {
    const msg = unwrap(mek.message) || {}
    const ctxQuoted = msg[getContentType(msg)]?.contextInfo?.quotedMessage
    return pick(quoted) || pick(ctxQuoted) || pick(msg)
}

async function download(sel) {
    const chunks = []
    let size = 0
    for await (const c of await downloadContentFromMessage(sel.node, sel.type.replace('Message', ''))) {
        size += c.length
        if (size > MAX_BYTES) throw new Error('FILE_TOO_LARGE')
        chunks.push(c)
    }
    return Buffer.concat(chunks)
}

// ---- upload hosts (tried one after another until a link comes back) -------------------

const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/3gpp': '3gp',
    'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'application/pdf': 'pdf' }
const DEFAULT_EXT = { imageMessage: 'jpg', videoMessage: 'mp4', audioMessage: 'ogg', stickerMessage: 'webp', documentMessage: 'bin' }
const firstUrl = (text) => (String(text).replace(/\\\//g, '/').match(/https?:\/\/[^\s"'<>\\]+/) || [])[0] || null

async function postForm(url, build, headers) {
    const form = new FormData()
    build(form)
    const r = await fetch(url, { method: 'POST', body: form, headers, signal: AbortSignal.timeout(90000) })
    const text = await r.text()
    if (!r.ok) throw new Error('HTTP ' + r.status)
    return text
}
const blobOf = (buffer, type) => new Blob([buffer], { type })

const HOSTS = [
    { name: 'catbox.moe', keeps: 'permanent',
      send: (b, f, t) => postForm('https://catbox.moe/user/api.php', form => { form.append('reqtype', 'fileupload'); form.append('fileToUpload', blobOf(b, t), f) }) },
    { name: 'uguu.se', keeps: 'about 3 hours',
      send: (b, f, t) => postForm('https://uguu.se/upload', form => form.append('files[]', blobOf(b, t), f)) },
    { name: 'litterbox', keeps: '3 days',
      send: (b, f, t) => postForm('https://litterbox.catbox.moe/resources/internals/api.php', form => { form.append('reqtype', 'fileupload'); form.append('time', '72h'); form.append('fileToUpload', blobOf(b, t), f) }) },
    { name: '0x0.st', keeps: '30 days or more, depends on size',
      send: (b, f, t) => postForm('https://0x0.st', form => form.append('file', blobOf(b, t), f), { 'User-Agent': 'leviano-bot/1.0' }) },
    { name: 'tmpfiles.org', keeps: 'about 1 hour',
      send: async (b, f, t) => {
          const text = await postForm('https://tmpfiles.org/api/v1/upload', form => form.append('file', blobOf(b, t), f))
          return String(text).replace(/\\\//g, '/').replace(/(https?:\/\/tmpfiles\.org)\/(?!dl\/)/, '$1/dl/')
      } }
]

async function upload(buffer, filename, mimetype) {
    let last
    for (const host of HOSTS) {
        try {
            const link = firstUrl(await host.send(buffer, filename, mimetype))
            if (link) return { link, host }
            throw new Error('no link in reply')
        } catch (e) { last = e; console.log(`[URL] ${host.name} failed:`, e?.message || e) }
    }
    throw last || new Error('UPLOAD_FAILED')
}

// ---- command ---------------------------------------------------------------------------

const usage = (prefix) => `Reply to a photo, video, audio, sticker or file with *${prefix}url* to get its link.`

cmd({
    pattern: 'url',
    alias: ['tourl', 'upload'],
    desc: 'Upload a replied photo, video, audio, sticker or file and get its link. Usage: reply with /url',
    category: 'convert',
    react: '🔗',
    filename: __filename
},
async (conn, mek, m, { from, quoted, prefix, sender, reply }) => {
    try {
        const sel = selectMedia(mek, quoted)
        if (!sel) return reply(usage(prefix))

        const wait = cooldown(sender)
        if (wait) return reply(`Please wait ${wait}s before the next upload.`)
        conn.sendMessage(from, { react: { text: '⏳', key: mek.key } }).catch(() => {})

        const buffer = await download(sel)
        const mimetype = sel.node.mimetype || 'application/octet-stream'
        const ext = MIME_EXT[mimetype] || MIME_EXT[mimetype.split(';')[0]] || DEFAULT_EXT[sel.type] || 'bin'
        const filename = (sel.type === 'documentMessage' && sel.node.fileName)
            ? String(sel.node.fileName).replace(/[^\w.\- ]/g, '_')
            : `leviano-${Date.now()}.${ext}`

        const { link, host } = await upload(buffer, filename, mimetype)
        const size = buffer.length > 1048576 ? (buffer.length / 1048576).toFixed(1) + ' MB' : (buffer.length / 1024).toFixed(1) + ' KB'
        await reply(`*🔗 Link ready*\n\n${link}\n\n_Host: ${host.name} | kept: ${host.keeps} | size: ${size}_`)
        conn.sendMessage(from, { react: { text: '✅', key: mek.key } }).catch(() => {})
    } catch (e) {
        console.log('[URL]', e)
        conn.sendMessage(from, { react: { text: '❌', key: mek.key } }).catch(() => {})
        reply(String(e?.message) === 'FILE_TOO_LARGE' ? 'That file is too large (100 MB max).' : 'Upload failed. Please try again in a moment.')
    }
})
