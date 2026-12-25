//Monjan Nick
// Auto downloader: when a supported link is sent, runs the bot's own download command for it
const mongoose = require('mongoose')
const { cmd, commands } = require('../command')
const { isConnected, getModel } = require('../lib/db')
const { serverOf } = require('../lib/servers')

// ---- on/off setting (saved per session, default off)
const schema = new mongoose.Schema({
    sessionId: { type: String, unique: true, index: true },
    enabled: Boolean
})
const modelFor = (sessionId) => getModel(serverOf(sessionId), 'AutoDl', schema)
const cache = {}

async function isEnabled(sessionId) {
    if (sessionId in cache) return cache[sessionId]
    try {
        const doc = await modelFor(sessionId).findOne({ sessionId }).lean()
        return (cache[sessionId] = !!doc?.enabled)
    } catch (e) {
        console.log('[AUTODL] read error:', e.message)
        return false
    }
}

async function setEnabled(sessionId, enabled) {
    if (!isConnected(serverOf(sessionId))) throw new Error('Database is offline right now, try again in a moment.')
    await modelFor(sessionId).findOneAndUpdate({ sessionId }, { $set: { enabled } }, { upsert: true })
    cache[sessionId] = enabled
}

// ---- supported links -> command(s) to run (the next one is tried if the first fails)
const PLATFORMS = [
    { name: 'YouTube', run: ['ytv'], re: /^https?:\/\/(?:(?:www|m|music)\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|shorts\/|live\/))[A-Za-z0-9_-]{11}/i },
    { name: 'Instagram', run: ['insta'], re: /^https?:\/\/(?:www\.)?instagram\.com\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]+/i },
    { name: 'TikTok', run: ['tiktok'], re: /^https?:\/\/(?:(?:vm|vt)\.tiktok\.com\/[A-Za-z0-9]+|(?:(?:www|m)\.)?tiktok\.com\/(?:@[^\/\s]+\/(?:video|photo)\/\d+|t\/[A-Za-z0-9]+))/i },
    { name: 'Twitter', run: ['twitter'], re: /^https?:\/\/(?:(?:www|mobile)\.)?(?:twitter|x|fxtwitter|vxtwitter|fixupx)\.com\/(?:[A-Za-z0-9_]+|i\/web)\/status\/\d+/i },
    { name: 'Facebook', run: ['facebook'], re: /^https?:\/\/(?:fb\.watch\/[^\s]+|(?:(?:www|m|web)\.)?(?:facebook|fb)\.com\/(?:watch\/?\?v=|reel\/|share\/[vr]\/|[^\/\s]+\/videos\/|video\.php)[^\s]*)/i },
    { name: 'Pinterest', run: ['pinvideo', 'pin'], re: /^https?:\/\/(?:pin\.it\/[A-Za-z0-9]+|(?:[a-z]{2,3}\.|www\.)?pinterest\.[a-z.]+\/pin\/[A-Za-z0-9_-]+)/i }
]

function detect(text, onlyLink) {
    const words = String(text || '').trim().split(/\s+/)
    if (onlyLink && words.length !== 1) return null
    for (const url of words) {
        const platform = PLATFORMS.find(p => p.re.test(url))
        if (platform) return { platform, url }
    }
    return null
}

const MAX_AGE_SECONDS = 60
const seen = new Set()

cmd({
    pattern: "autodl",
    alias: ["autodownload"],
    desc: "Turn auto download on or off. Usage: /autodl on | /autodl off",
    category: "download",
    react: "📥",
    filename: __filename
},
async (conn, mek, m, { q, prefix, isOwner, sessionId, reply }) => {
    try {
        if (!isOwner) return reply('Only the bot owner can use this command.')
        const choice = (q || '').trim().toLowerCase()
        if (!['on', 'off'].includes(choice)) {
            const now = (await isEnabled(sessionId)) ? 'on' : 'off'
            return reply(`*Auto download:* ${now}\n\n${prefix}autodl on\n${prefix}autodl off\n\n_Supported: ${PLATFORMS.map(p => p.name).join(', ')}_`)
        }
        await setEnabled(sessionId, choice === 'on')
        reply(`Auto download turned *${choice.toUpperCase()}*`)
    } catch (e) {
        console.log('[AUTODL]', e)
        reply(`${e.message || e}`)
    }
})

cmd({ on: 'body', dontAddCommandList: true, filename: __filename },
async (conn, mek, m, ctx) => {
    try {
        const { body, isCmd, isOwner, isSudo, sessionId, getSettings } = ctx
        if (isCmd) return
        // typed messages only, so media captions sent by the bot never trigger it
        if (!['conversation', 'extendedTextMessage'].includes(m.type)) return
        // skip old messages delivered again after a reconnect
        const age = Date.now() / 1000 - Number(mek.messageTimestamp || 0)
        if (age > MAX_AGE_SECONDS) return

        // own number: only a message that is just a link (avoids reacting to the bot's own replies)
        const found = detect(body, !!mek.key.fromMe)
        if (!found) return
        if (!(await isEnabled(sessionId))) return
        if (!isOwner && !isSudo && (await getSettings()).mode === 'private') return

        const id = `${sessionId}:${mek.key.id}`
        if (seen.has(id)) return
        seen.add(id)
        setTimeout(() => seen.delete(id), 10 * 60 * 1000).unref()

        const { platform, url } = found
        for (let i = 0; i < platform.run.length; i++) {
            const command = commands.find(c => c.pattern === platform.run[i])
            if (!command) { console.log('[AUTODL] command not found:', platform.run[i]); continue }
            const isLast = i === platform.run.length - 1
            let failed = false
            // keep the error quiet while there is still another command to try
            const reply = isLast ? ctx.reply : async () => { failed = true }
            if (command.react) conn.sendMessage(ctx.from, { react: { text: command.react, key: mek.key } }).catch(() => {})
            await command.function(conn, mek, m, { ...ctx, q: url, args: [url], quoted: [], reply })
            if (!failed) break
        }
    } catch (e) {
        console.log('[AUTODL]', e?.message || e)
    }
})
