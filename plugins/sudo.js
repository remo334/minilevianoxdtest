// Sudo users: numbers that may use the bot even in PRIVATE mode.
// Sudo is NOT owner: owner-only commands (settings, mode, eval...) stay locked.
const mongoose = require('mongoose')
const { cmd } = require('../command')
const { isConnected, getModel } = require('../lib/db')
const { serverOf } = require('../lib/servers')

const OWNER_ONLY = 'Only the bot owner can use this command.'

const schema = new mongoose.Schema({
    sessionId: { type: String, unique: true, index: true },
    users: [{ _id: false, ids: [String] }]   // one entry per person: phone number and/or LID
})
const modelFor = (sessionId) => getModel(serverOf(sessionId), 'SudoUsers', schema)

const cache = new Map()   // sessionId -> [{ ids: [] }]

const numOf = (jid) => String(jid || '').split('@')[0].split(':')[0]

async function getUsers(sessionId) {
    if (cache.has(sessionId)) return cache.get(sessionId)
    try {
        const doc = await modelFor(sessionId).findOne({ sessionId }).lean()
        const users = (doc?.users || []).map(u => ({ ids: [...u.ids] }))
        cache.set(sessionId, users)
        return users
    } catch (e) {
        console.error('Sudo read error:', e.message)
        return []   // not cached, so it is read again next time
    }
}

async function saveUsers(sessionId, users) {
    if (!isConnected(serverOf(sessionId))) throw new Error('Database is offline right now, try again in a moment.')
    await modelFor(sessionId).findOneAndUpdate({ sessionId }, { $set: { users } }, { upsert: true })
    cache.set(sessionId, users)
}

// WhatsApp can identify one person by phone number or by LID, so collect both.
function withAliases(ids, participants = []) {
    const out = new Set(ids.map(numOf).filter(Boolean))
    for (const p of participants) {
        const all = [p.id, p.jid, p.lid, p.phoneNumber].map(numOf).filter(Boolean)
        if (all.some(n => out.has(n))) all.forEach(n => out.add(n))
    }
    return [...out]
}

// used by pair.js for every incoming message
async function isSudoUser(sessionId, mek, participants) {
    if (mek.key.fromMe) return false
    const users = await getUsers(sessionId)
    if (!users.length) return false
    const k = mek.key
    // in a group only the participant is the sender (remoteJid is the group)
    const from = k.remoteJid?.endsWith('@g.us')
        ? [k.participant, k.participantPn, k.participantLid, k.participantAlt]
        : [k.remoteJid, k.senderPn, k.senderLid, k.remoteJidAlt]
    const mine = withAliases(from, participants)
    return users.some(u => u.ids.some(n => mine.includes(n)))
}

// target = replied user, tagged user, or typed number (with country code)
function targetOf(mek, q) {
    const msg = mek.message || {}
    const ctx = msg.extendedTextMessage?.contextInfo || msg.imageMessage?.contextInfo || msg.videoMessage?.contextInfo
    if (ctx?.mentionedJid?.length) return { num: numOf(ctx.mentionedJid[0]) }
    const typed = String(q || '').replace(/[\s()+\-]/g, '')
    if (typed) {
        if (/^[789]\d{9}$/.test(typed)) return { error: `Add the country code. Example: 91${typed}` }
        if (!/^\d{8,15}$/.test(typed)) return { error: 'Invalid number. Example: 919876543210' }
        return { num: typed }
    }
    if (ctx?.participant) return { num: numOf(ctx.participant) }
    return {}
}

cmd({
    pattern: 'setsudo',
    alias: ['addsudo', 'sudo'],
    desc: 'Owner: give a number sudo access. Reply, tag or type the number.',
    category: 'settings',
    react: '👑',
    filename: __filename
},
async (conn, mek, m, { q, prefix, isOwner, sessionId, participants, botNumber, reply }) => {
    try {
        if (!isOwner) return reply(OWNER_ONLY)
        const t = targetOf(mek, q)
        if (t.error) return reply(t.error)
        if (!t.num) return reply(`Usage:\n${prefix}setsudo 919876543210\nor reply to / tag a user with ${prefix}setsudo`)

        const ids = withAliases([t.num], participants)
        if (ids.includes(botNumber)) return reply('That is the bot number, it already has full access.')
        const users = await getUsers(sessionId)
        if (users.some(u => u.ids.some(n => ids.includes(n)))) return reply('Already a sudo user.')

        await saveUsers(sessionId, [...users, { ids }])
        reply(`✅ *${t.num}* is now a sudo user.`)
    } catch (e) {
        console.log(e)
        reply(`${e}`)
    }
})

cmd({
    pattern: 'delsudo',
    alias: ['removesudo'],
    desc: 'Owner: remove sudo access. Reply, tag or type the number. "all" clears the list.',
    category: 'settings',
    react: '🗑️',
    filename: __filename
},
async (conn, mek, m, { q, prefix, isOwner, sessionId, participants, reply }) => {
    try {
        if (!isOwner) return reply(OWNER_ONLY)
        if ((q || '').trim().toLowerCase() === 'all') {
            await saveUsers(sessionId, [])
            return reply('All sudo users removed.')
        }
        const t = targetOf(mek, q)
        if (t.error) return reply(t.error)
        if (!t.num) return reply(`Usage:\n${prefix}delsudo 919876543210\nor reply to / tag a user with ${prefix}delsudo\n${prefix}delsudo all`)

        const ids = withAliases([t.num], participants)
        const users = await getUsers(sessionId)
        const left = users.filter(u => !u.ids.some(n => ids.includes(n)))
        if (left.length === users.length) return reply('That number is not a sudo user.')

        await saveUsers(sessionId, left)
        reply(`✅ *${t.num}* removed from sudo.`)
    } catch (e) {
        console.log(e)
        reply(`${e}`)
    }
})

cmd({
    pattern: 'getsudo',
    alias: ['listsudo', 'sudolist'],
    desc: 'Owner: show all sudo users.',
    category: 'settings',
    react: '📋',
    filename: __filename
},
async (conn, mek, m, { prefix, isOwner, sessionId, reply }) => {
    try {
        if (!isOwner) return reply(OWNER_ONLY)
        const users = await getUsers(sessionId)
        if (!users.length) return reply(`No sudo users.\nAdd one: ${prefix}setsudo 919876543210`)
        reply(`*Sudo users (${users.length})*\n\n` + users.map((u, i) => `${i + 1}. ${u.ids[0]}`).join('\n'))
    } catch (e) {
        console.log(e)
        reply(`${e}`)
    }
})

module.exports = { isSudoUser }
