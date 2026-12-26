//Leviano Xer
// .creel : send an Instagram reel / post to a WhatsApp channel

const axios = require('axios')
const { cmd } = require('../command')
const { fetchSafe, toBuffer, friendly, MAX_BYTES } = require('./leviano_download')

const IG_API = 'https://api-aswin-sparky.koyeb.app/api/downloader/igdl?url='
const IG_RE = /https?:\/\/(?:www\.)?instagram\.com\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]+[^\s,]*/i
const CHANNEL_LINK_RE = /whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i
const NEWSLETTER_JID_RE = /\d+@newsletter/i
const DEFAULT_CAPTION = '『 ʟ ᴇ ᴠ ɪ ᴀ ɴ ᴏ 』'
const MAX_ITEMS = 10

async function resolveChannel(conn, text) {
    const jid = text.match(NEWSLETTER_JID_RE)
    if (jid) return { jid: jid[0].toLowerCase(), name: null }
    const link = text.match(CHANNEL_LINK_RE)
    if (!link) return null
    const meta = await conn.newsletterMetadata('invite', link[1])
    if (!meta?.id) throw new Error('CHANNEL_NOT_FOUND')
    return { jid: meta.id, name: meta.name ?? meta.thread_metadata?.name?.text ?? null }
}

function errorText(e) {
    if (e?.message === 'CHANNEL_NOT_FOUND') return 'Channel not found. Check the link.'
    if (e?.message === 'NO_RESULT') return 'Could not get that reel. Check that the link is public.'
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
        const channel = await resolveChannel(conn, input)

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
        const { data } = await axios.get(IG_API + encodeURIComponent(igUrl), { timeout: 30000 })
        const items = Array.isArray(data?.data) ? data.data.filter(i => i?.url) : []
        if (!data?.status || !items.length) throw new Error('NO_RESULT')

        let caption = DEFAULT_CAPTION
        try { caption = String((await getSettings()).caption || '').trim() || DEFAULT_CAPTION } catch {}

        let sent = 0, lastErr = null
        for (const item of items.slice(0, MAX_ITEMS)) {
            try {
                const { res } = await fetchSafe(item.url)
                if (Number(res.headers['content-length'] || 0) > MAX_BYTES) {
                    res.data.destroy()
                    throw new Error('FILE_TOO_LARGE')
                }
                const buffer = await toBuffer(res.data)
                await conn.sendMessage(channel.jid, item.type === 'video'
                    ? { video: buffer, mimetype: 'video/mp4', caption }
                    : { image: buffer, caption })
                sent++
            } catch (err) {
                lastErr = err
                console.log('[CREEL] item failed:', err.message)
            }
        }
        if (!sent) throw lastErr || new Error('NO_RESULT')

        await reply(`Sent to ${name} ✅`)
    } catch (e) {
        console.log('[CREEL]', e)
        reply(errorText(e))
    }
})
