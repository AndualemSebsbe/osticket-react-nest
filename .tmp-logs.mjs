import { PrismaClient } from '@prisma/client'
const p = new PrismaClient()
const logs = await p.syslog.findMany({ orderBy: { created: 'desc' }, take: 15 })
const staff = await p.staff.findMany({ select: { staff_id: true, email: true, username: true, isadmin: true, issuperadmin: true, dept_id: true } })
console.log(JSON.stringify({ logs: logs.map((l) => ({ id: String(l.log_id), type: l.log_type, title: l.title, logger: l.logger, log: l.log.slice(0, 300) })), staff }, null, 2))
await p.$disconnect()
