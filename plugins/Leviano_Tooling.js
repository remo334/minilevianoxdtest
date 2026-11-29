//Monjan Nick
// uptime, runtime, alive
const mongoose = require('mongoose')
const { cmd } = require('../command')
const { getModel } = require('../lib/db')
const { serverOf } = require('../lib/servers')
const { runtime } = require('../lib/functions')
const { getSettings } = require('../lib/settings')

const DEFAULT_ALIVE = '*Hi {user}!*\n\n{bot} is alive.\nUptime: {uptime}'
const MAX_ALIVE = 1000
// direct image / video links inside the alive message
const MEDIA_RE = /https?:\/\/\S+?\.(?:jpe?g|png|webp|mp4)(?:\?\S*)?(?=\s|$)/gi

const aliveSchema = new mongoose.Schema({
    sessionId: { type: String, unique: true, index: true },
    message: String
})
const aliveModel = (sessionId) => getModel(serverOf(sessionId), 'AliveMessage', aliveSchema)

const uptimeText = () => runtime(process.uptime()) || '0 seconds'

// edit own message, otherwise reply
async function respond(conn, mek, from, text, reply) {
    if (mek.key.fromMe) return conn.sendMessage(from, { text, edit: mek.key })
    return reply(text)
}

cmd({
    pattern: "uptime",
    desc: "Get the running time of the bot. Usage: /uptime",
    category: "main",
    react: "⏱",
    filename: __filename
},
async (conn, mek, m, { from, isOwner, reply }) => {
    try {
        if (!isOwner) return reply('Only the bot owner can use this command.')
        await respond(conn, mek, from, `_*Uptime: ${uptimeText()}*_`, reply)
    } catch (e) { console.log(e); reply('Could not get the uptime.') }
})

cmd({
    pattern: "runtime",
    desc: "Get the time since this bot was paired. Usage: /runtime",
    category: "main",
    react: "📅",
    filename: __filename
},
async (conn, mek, m, { from, isOwner, sessionId, reply }) => {
    try {
        if (!isOwner) return reply('Only the bot owner can use this command.')
        // the 'Session' model is registered by pair.js; its _id holds the first saved time
        const Session = getModel(serverOf(sessionId), 'Session')
        const doc = await Session.findOne({ sessionId }, { _id: 1 }).lean()
        if (!doc) return reply('Deploy time not found for this session.')
        const seconds = (Date.now() - doc._id.getTimestamp().getTime()) / 1000
        await respond(conn, mek, from, `_*Runtime: ${runtime(seconds) || '0 seconds'}*_`, reply)
    } catch (e) { console.log(e); reply('Could not get the runtime.') }
})

cmd({
    pattern: "alive",
    desc: "Check if the bot is alive. Owner: /alive get, /alive <text>, /alive reset",
    category: "main",
    react: "👋",
    filename: __filename
},
async (conn, mek, m, { from, body, prefix, isOwner, pushname, sessionId, reply }) => {
    try {
        const input = body.slice(prefix.length).trim().replace(/^\S+\s*/, '')
        const action = input.toLowerCase()

        if (input && isOwner && action !== 'get') {
            if (input.length > MAX_ALIVE) return reply(`Message is too long (max ${MAX_ALIVE} characters).`)
            const message = action === 'reset' ? '' : input
            await aliveModel(sessionId).findOneAndUpdate({ sessionId }, { $set: { message } }, { upsert: true })
            return reply('_Alive Message Updated_')
        }

        let saved = null
        try { saved = await aliveModel(sessionId).findOne({ sessionId }).lean() } catch (e) { console.log(e) }
        const template = saved?.message || DEFAULT_ALIVE
        if (action === 'get' && isOwner) return reply(template)

        const { botName } = await getSettings(sessionId)
        const values = { user: pushname, bot: botName, uptime: uptimeText() }
        // with several links, one is picked at random
        const links = template.match(MEDIA_RE) || []
        const url = links[Math.floor(Math.random() * links.length)]
        const text = template.replace(MEDIA_RE, '').trim()
            .replace(/\{(user|bot|uptime)\}/g, (_, key) => values[key])

        if (!url) return reply(text)
        const type = /\.mp4(\?|$)/i.test(url) ? 'video' : 'image'
        try {
            await conn.sendMessage(from, { [type]: { url }, caption: text }, { quoted: mek })
        } catch (e) {
            console.log(e)
            await reply(text || 'Could not load the alive media. Check the link.')
        }
    } catch (e) { console.log(e); reply('Could not run the alive command.') }
})
