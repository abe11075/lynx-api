import Fastify from 'fastify'
import cors from '@fastify/cors'
import db from './db.js'

const app = Fastify({ logger: true })

await app.register(cors, { origin: '*' })

const SCRIPT_SECRET = process.env.LYNX_SCRIPT_SECRET

function unauthorized(reply) {
    return reply.status(401).send({ error: 'Unauthorized' })
}

function badRequest(reply, msg) {
    return reply.status(400).send({ error: msg })
}

function validateUid(uid) {
    return uid && !isNaN(Number(uid)) && Number(uid) > 0
}

app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/health') return
    const secret = request.headers['x-lynx-secret']
    if (secret !== SCRIPT_SECRET) return unauthorized(reply)
})

app.get('/config', async (request, reply) => {
    const { uid } = request.query
    if (!validateUid(uid)) return badRequest(reply, 'Invalid uid')

    const result = await db.query(
        'SELECT config, version FROM lynx_configs WHERE roblox_user_id = $1',
        [uid]
    )

    const config  = result.rows[0]?.config ?? {}
    const version = result.rows[0]?.version ?? 0

    return reply.send({ config, version })
})

app.get('/config/import', async (request, reply) => {
    const { username } = request.query
    if (!username || typeof username !== 'string') {
        return badRequest(reply, 'Invalid username')
    }

    const userResult = await db.query(
        'SELECT roblox_user_id FROM lynx_roblox_accounts WHERE roblox_username = $1',
        [username]
    )

    if (userResult.rows.length === 0) {
        return reply.status(404).send({ error: 'Username not found' })
    }

    const robloxId = userResult.rows[0].roblox_user_id

    const configResult = await db.query(
        'SELECT config, version FROM lynx_configs WHERE roblox_user_id = $1',
        [robloxId]
    )

    const config  = configResult.rows[0]?.config ?? {}
    const version = configResult.rows[0]?.version ?? 0

    return reply.send({ config, version })
})

app.post('/config', async (request, reply) => {
    const { uid } = request.query
    if (!validateUid(uid)) return badRequest(reply, 'Invalid uid')

    const body = request.body
    if (!body || typeof body.config !== 'object') {
        return badRequest(reply, 'Invalid config')
    }

    const { config, discord_id, roblox_username } = body
    const robloxId = Number(uid)

    try {
        const result = await db.query(
            `INSERT INTO lynx_configs (roblox_user_id, config, version)
             VALUES ($1, $2, 1)
             ON CONFLICT (roblox_user_id) DO UPDATE
             SET config = EXCLUDED.config,
                 version = lynx_configs.version + 1,
                 updated_at = NOW()
             RETURNING version`,
            [robloxId, JSON.stringify(config)]
        )
        return reply.send({ ok: true, version: result.rows[0].version })
    } catch (err) {
        if (err.code === '23503') {
            if (discord_id && typeof discord_id === 'string' && discord_id !== '') {
                await db.query(
                    `INSERT INTO lynx_users (discord_id, discord_username)
                     VALUES ($1, $2)
                     ON CONFLICT (discord_id) DO UPDATE SET discord_username = EXCLUDED.discord_username, updated_at = NOW()`,
                    [discord_id, roblox_username ?? 'unknown']
                )
                await db.query(
                    `INSERT INTO lynx_roblox_accounts (roblox_user_id, discord_id, roblox_username)
                     VALUES ($1, $2, $3)
                     ON CONFLICT (roblox_user_id) DO UPDATE SET roblox_username = EXCLUDED.roblox_username`,
                    [robloxId, discord_id, roblox_username ?? 'unknown']
                )
            } else {
                const placeholder = `auto_${robloxId}`
                await db.query(
                    `INSERT INTO lynx_users (discord_id) VALUES ($1) ON CONFLICT DO NOTHING`,
                    [placeholder]
                )
                await db.query(
                    `INSERT INTO lynx_roblox_accounts (roblox_user_id, discord_id, roblox_username)
                     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
                    [robloxId, placeholder, roblox_username ?? 'unknown']
                )
            }
            const result = await db.query(
                `INSERT INTO lynx_configs (roblox_user_id, config, version)
                 VALUES ($1, $2, 1)
                 ON CONFLICT (roblox_user_id) DO UPDATE
                 SET config = EXCLUDED.config,
                     version = lynx_configs.version + 1,
                     updated_at = NOW()
                 RETURNING version`,
                [robloxId, JSON.stringify(config)]
            )
            return reply.send({ ok: true, version: result.rows[0].version })
        } else {
            request.log.error(err)
            return reply.status(500).send({ error: 'Internal Server Error' })
        }
    }
})

app.delete('/config', async (request, reply) => {
    const { uid } = request.query
    if (!validateUid(uid)) return badRequest(reply, 'Invalid uid')

    await db.query(
        'DELETE FROM lynx_roblox_accounts WHERE roblox_user_id = $1',
        [Number(uid)]
    )

    return reply.send({ ok: true })
})

app.get('/health', async (request, reply) => {
    return reply.send({ ok: true })
})

const port = Number(process.env.PORT ?? 3000)

try {
    await app.listen({ port, host: '0.0.0.0' })
    console.log('Lynx API running on port', port)
} catch (err) {
    app.log.error(err)
    process.exit(1)
}
