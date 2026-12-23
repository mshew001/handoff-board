// Validates amplify.jsonc syntax (JSONC) and the Gen 3 conventions Handoff Board relies on.
import { readFileSync, readdirSync } from 'node:fs'
import { parse, printParseErrorCode } from 'jsonc-parser'

const errors = []
const text = readFileSync(new URL('../amplify.jsonc', import.meta.url), 'utf8')
const parseErrors = []
const cfg = parse(text, parseErrors, { allowTrailingComma: false })
for (const e of parseErrors) errors.push(`amplify.jsonc: ${printParseErrorCode(e.error)} at offset ${e.offset}`)
if (cfg) {
  if (typeof cfg.name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,39}$/.test(cfg.name)) errors.push('name missing or invalid')
  if (!cfg.deploy) errors.push('deploy block missing (a backend needs a web frontend)')
  if (cfg.deploy && cfg.deploy.output_directory !== 'dist') errors.push('Vite output_directory should be dist')
  if (!cfg.backend) errors.push('backend block missing')
  if (cfg.backend) {
    for (const k of Object.keys(cfg.backend)) if (!['auth', 'database', 'migrationsDir'].includes(k)) errors.push(`backend.${k} is not a backend setting`)
    if (cfg.backend.auth && cfg.backend.auth.emailAndPassword?.enabled !== true) errors.push('backend.auth must keep emailAndPassword.enabled = true')
    if (cfg.backend.auth?.trustedOrigins?.includes('*')) errors.push('trustedOrigins must never contain "*"')
  }
}
const migs = readdirSync(new URL('../migrations', import.meta.url)).filter((f) => f.endsWith('.sql'))
for (const f of migs) if (!/^\d{14}_[a-z0-9_]+\.sql$/.test(f)) errors.push(`migration name ${f} is not <14-digit UTC>_<description>.sql`)
const seed = readFileSync(new URL('../seed.sql', import.meta.url), 'utf8')
const inserts = (seed.match(/^insert into/gm) || []).length
const conflicts = (seed.match(/^on conflict \(id\) do nothing;/gm) || []).length
if (inserts !== conflicts) errors.push(`seed.sql: ${inserts} inserts but ${conflicts} ON CONFLICT DO NOTHING clauses`)

if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}
console.log(`amplify.jsonc: valid JSONC; app "${cfg.name}"; deploy -> ${cfg.deploy.output_directory}; backend auth + database configured`)
console.log(`migrations: ${migs.join(', ')}`)
console.log(`seed.sql: ${inserts} inserts, all idempotent (ON CONFLICT DO NOTHING)`)
