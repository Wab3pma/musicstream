import { buildApp } from './app.js'
const app = await buildApp({ logger: true })
await app.listen({ port: Number(process.env.PORT || 4174), host: process.env.HOST || '127.0.0.1' })
console.log(`MusicStream API + UI: http://${process.env.HOST || '127.0.0.1'}:${process.env.PORT || 4174}/`)
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0) })
