//Monjan Nick
// Send HTML as a WhatsApp "rich response" card (experimental).
// Based on the gist by souravkl11: https://gist.github.com/souravkl11/91687ba063de1438b910f33e96080562
// Usage: reply to HTML text or an .html file with  html  or  html <number | jid>
const { randomUUID } = require('node:crypto')
const { proto, generateMessageIDV2, downloadContentFromMessage } = require('@whiskeysockets/baileys')
const { cmd } = require('../command')

const MAX_BYTES = 200 * 1024

// Baileys 6.7.24 does not know three fields this message needs, and silently drops them.
// These wrappers write them, only for objects that carry the __lev* markers.
//   Message.botForwardedMessage = 104, AIRichResponseMessage.contextInfo = 4,
//   BotMetadata.botResponseId = 26
function patchEncoder(type, extra) {
    const original = type.encode
    type.encode = function (message, writer) {
        const w = original.call(this, message, writer)
        extra(message, w)
        return w
    }
}

const tag = (field, wire) => (field << 3) | wire

let patched = false
function patchProto() {
    if (patched) return
    patched = true
    patchEncoder(proto.Message, (msg, w) => {
        if (!msg.__levForwarded) return
        w.uint32(tag(104, 2)).fork()                 // botForwardedMessage (FutureProofMessage)
        w.uint32(tag(1, 2)).fork()                   //   .message
        proto.Message.encode(msg.__levForwarded, w)
        w.ldelim().ldelim()
    })
    patchEncoder(proto.AIRichResponseMessage, (msg, w) => {
        if (!msg.__levForwardInfo) return
        w.uint32(tag(4, 2)).fork()                   // contextInfo
        w.uint32(tag(22, 0)).bool(true)              //   .isForwarded
        w.uint32(tag(67, 0)).uint32(4)               //   .forwardOrigin
        w.ldelim()
    })
    patchEncoder(proto.BotMetadata, (msg, w) => {
        if (msg.__levResponseId) w.uint32(tag(26, 2)).string(msg.__levResponseId)
    })
}

function buildMessage(html) {
    const responseId = randomUUID()
    const response = {
        __typename: 'GenAIUnifiedResponse',
        response_id: responseId,
        sections: [{
            __typename: 'GenAIUnifiedResponseSection',
            view_model: {
                __typename: 'GenAISingleLayoutViewModel',
                primitive: { __typename: 'FOAHtmlPrimitiveDemoDONOTUSE', trusted_sources: [], payload: html }
            }
        }]
    }
    return {
        messageContextInfo: { botMetadata: { __levResponseId: responseId } },
        __levForwarded: {
            richResponseMessage: {
                messageType: 1,
                submessages: [{ messageType: 2, messageText: 'HTML rich response — open on a compatible WhatsApp client.' }],
                unifiedResponse: { data: Buffer.from(JSON.stringify(response), 'utf8') },
                __levForwardInfo: true
            }
        }
    }
}

async function sendHtml(conn, jid, html) {
    patchProto()
    const message = buildMessage(html)
    const key = { remoteJid: jid, fromMe: true, id: generateMessageIDV2(conn.user.id) }
    await conn.relayMessage(jid, message, { messageId: key.id })

    // some clients show a "Download" prompt until the message has been edited once
    const edit = {
        __levForwarded: {
            protocolMessage: { key, type: 14, timestampMs: Date.now(), editedMessage: message }
        }
    }
    await conn.relayMessage(jid, edit, { messageId: generateMessageIDV2(conn.user.id) })
}

// full JID or bare phone number
function toJid(input) {
    const target = String(input || '').trim()
    if (/^[\d-]+@(s\.whatsapp\.net|g\.us|lid)$/.test(target)) return target
    const digits = target.replace(/[\s+()-]/g, '')
    return /^\d{7,15}$/.test(digits) ? `${digits}@s.whatsapp.net` : null
}

// HTML from the replied message: plain text or an .html document
async function quotedHtml(quoted) {
    if (!quoted) return ''
    const doc = quoted.documentMessage || quoted.documentWithCaptionMessage?.message?.documentMessage
    if (doc) {
        if (!/\.html?$/i.test(doc.fileName || '') && !/html/i.test(doc.mimetype || '')) return ''
        if (Number(doc.fileLength || 0) > MAX_BYTES) throw new Error('TOO_LARGE')
        const chunks = []
        let size = 0
        for await (const chunk of await downloadContentFromMessage(doc, 'document')) {
            size += chunk.length
            if (size > MAX_BYTES) throw new Error('TOO_LARGE')
            chunks.push(chunk)
        }
        return Buffer.concat(chunks).toString('utf8').trim()
    }
    const text = String(quoted.conversation || quoted.extendedTextMessage?.text || '').trim()
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('TOO_LARGE')
    return text
}

cmd({
    pattern: "html",
    alias: ["sendhtml"],
    desc: "Send replied HTML as a rich card. Usage: reply with /html [number or jid]",
    category: "tools",
    react: "🌐",
    filename: __filename
},
async (conn, mek, m, { from, q, prefix, isOwner, reply }) => {
    try {
        if (!isOwner) return reply('Only the bot owner can use this command.')
        const html = await quotedHtml(m.quoted)
        if (!html) return reply(`Reply to HTML text or an .html file with *${prefix}html* or *${prefix}html <number>*`)
        const jid = q.trim() ? toJid(q) : from
        if (!jid) return reply('Invalid number or JID.')
        await sendHtml(conn, jid, html)
        if (jid !== from) reply(`HTML sent to ${jid.split('@')[0]}`)
    } catch (e) {
        console.log('[HTML]', e)
        reply(e.message === 'TOO_LARGE' ? `HTML is too large (max ${MAX_BYTES / 1024} KB).` : `Could not send HTML: ${e.message}`)
    }
})
