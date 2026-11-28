// Fails if any server-side secret value appears in the built client bundle.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..', '..', '..')
const envPath = join(root, '.env')
const secrets = []
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^(AI_API_KEY|SESSION_SECRET|[A-Z_]*SECRET[A-Z_]*|[A-Z_]*KEY)=(.+)$/)
    if (m && m[2].trim().length >= 8) secrets.push([m[1], m[2].trim()])
  }
}
const dist = resolve(import.meta.dirname, '..', 'dist')
const files = []
const walk = (d) => readdirSync(d).forEach((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : files.push(join(d, f))))
walk(dist)
let bad = 0
for (const f of files.filter((f) => /\.(js|html|css|map|json)$/.test(f))) {
  const txt = readFileSync(f, 'utf8')
  for (const [name, val] of secrets) if (txt.includes(val)) { console.error(`SECRET ${name} found in ${f}`); bad++ }
  if (/AI_API_KEY|Bearer\s+sk-/.test(txt)) { console.error(`suspicious secret reference in ${f}`); bad++ }
}
console.log(`checked ${files.length} files against ${secrets.length} secret values: ${bad ? 'FAIL' : 'OK'}`)
process.exit(bad ? 1 : 0)
