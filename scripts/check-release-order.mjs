#!/usr/bin/env node
// Static check of the release order (#3): each step of release.yml must
// depend on the one before it, nothing may run after a failure, and the
// credential-free dry run (release-dry-run.yml) must mirror the same graph.
// Reads the Prettier-formatted workflow files line by line (no YAML
// dependency): job ids sit at 2 spaces under `jobs:`, keys at 4.
import { readFileSync } from 'node:fs'

const ORDER = [
  'fresh',
  'tests',
  'migrate-staging',
  'smoke-staging',
  'migrate-production',
  'deploy-production',
]

function jobsOf(file) {
  const lines = readFileSync(file, 'utf8').split('\n')
  const jobs = new Map()
  let inJobs = false
  let current = null
  for (const line of lines) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true
      continue
    }
    if (!inJobs) continue
    if (/^\S/.test(line)) break
    const job = /^ {2}([\w-]+):\s*$/.exec(line)
    if (job) {
      current = { needs: [], ifs: [], continueOnError: false }
      jobs.set(job[1], current)
      continue
    }
    if (!current) continue
    const needs = /^ {4}needs:\s*(.+)$/.exec(line)
    if (needs) {
      current.needs = needs[1]
        .replace(/[[\]]/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    }
    const cond = /^\s+if:\s*(.+)$/.exec(line)
    if (cond) current.ifs.push(cond[1])
    if (/^\s+continue-on-error:\s*true/.test(line)) {
      current.continueOnError = true
    }
  }
  return jobs
}

function check(file, errors) {
  const jobs = jobsOf(file)
  const ids = [...jobs.keys()]
  if (ids.join() !== ORDER.join()) {
    errors.push(`${file}: jobs are [${ids}], expected [${ORDER}]`)
    return
  }
  ORDER.forEach((id, i) => {
    const job = jobs.get(id)
    const expected = i === 0 ? [] : [ORDER[i - 1]]
    if (job.needs.join() !== expected.join()) {
      errors.push(`${file}: ${id} needs [${job.needs}], expected [${expected}]`)
    }
    if (job.ifs.some((c) => /always\(\)|failure\(\)|cancelled\(\)/.test(c))) {
      errors.push(`${file}: ${id} can run after a failure (${job.ifs})`)
    }
    if (job.continueOnError) {
      errors.push(`${file}: ${id} uses continue-on-error`)
    }
  })
}

const errors = []
check('.github/workflows/release.yml', errors)
check('.github/workflows/release-dry-run.yml', errors)
if (errors.length) {
  console.error(errors.map((e) => `release order: ${e}`).join('\n'))
  process.exit(1)
}
console.log(`release order: OK (${ORDER.join(' -> ')})`)
