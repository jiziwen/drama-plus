import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const appRoot = path.resolve(import.meta.dirname, '../app')

function walkVueFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkVueFiles(full))
    else if (entry.isFile() && entry.name.endsWith('.vue')) out.push(full)
  }
  return out
}

test('no modal dialog or overlay closes on backdrop click', () => {
  const violations = []
  for (const file of walkVueFiles(appRoot)) {
    const rel = path.relative(appRoot, file)
    const source = fs.readFileSync(file, 'utf8')
    const templateMatch = source.match(/<template>([\s\S]*?)<\/template>/u)
    if (!templateMatch) continue
    const template = templateMatch[1]

    for (const match of template.matchAll(/<dialog\b[^>]*>/gu)) {
      if (/@click\b/.test(match[0])) violations.push(`${rel}: <dialog> binds @click -> ${match[0].slice(0, 120)}`)
    }
    for (const match of template.matchAll(/<[^>]+@click\.self\b[^>]*>/gu)) {
      violations.push(`${rel}: element binds @click.self -> ${match[0].slice(0, 120)}`)
    }
  }
  assert.deepEqual(violations, [])
})
