#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import process from 'node:process'

const USAGE = `用法：node scripts/cleanup-merged-branches.mjs [选项]

列出并清理已经合并进主线的本地分支。默认只预演，不删除任何分支。

选项：
  --apply        实际执行 git branch -d 删除已合并分支
  --base <ref>   指定对比基线，默认 origin/master（不存在时退回 master）
  --fetch        扫描前执行 git fetch --prune origin
  -h, --help     显示帮助
`

function fail(message) {
  console.error(message)
  console.error('')
  console.error(USAGE)
  process.exit(1)
}

function git(args, { allowFailure = false } = {}) {
  const result = spawnSync('git', args, { encoding: 'utf8' })
  if (result.error) throw result.error
  if (!allowFailure && result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new Error(`git ${args.join(' ')} 失败：${detail}`)
  }
  return result
}

function parseArgs(argv) {
  let apply = false
  let fetch = false
  let baseRef = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--apply') apply = true
    else if (arg === '--fetch') fetch = true
    else if (arg === '--base') {
      baseRef = argv[++i]
      if (!baseRef) fail('--base 需要指定一个 ref')
    } else if (arg === '-h' || arg === '--help') {
      console.log(USAGE)
      process.exit(0)
    } else fail(`未知参数：${arg}`)
  }
  return { apply, fetch, baseRef }
}

function refExists(ref) {
  return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { allowFailure: true }).status === 0
}

function resolveBase(baseRef) {
  const candidates = baseRef ? [baseRef] : ['origin/master', 'master']
  const base = candidates.find(refExists)
  if (!base) {
    fail(`找不到对比基线（尝试过：${candidates.join('、')}），可用 --base 指定`)
  }
  return base
}

function getWorktreeBranches() {
  const occupied = new Set()
  const output = git(['worktree', 'list', '--porcelain']).stdout
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith('branch ')) continue
    const ref = line.slice('branch '.length).trim()
    if (ref.startsWith('refs/heads/')) occupied.add(ref.slice('refs/heads/'.length))
  }
  const current = git(['branch', '--show-current'], { allowFailure: true }).stdout.trim()
  if (current) occupied.add(current)
  return occupied
}

function isMerged(branch, base) {
  return git(['merge-base', '--is-ancestor', branch, base], { allowFailure: true }).status === 0
}

function printList(title, branches) {
  if (branches.length === 0) return
  console.log(`${title}（${branches.length}）：`)
  for (const branch of branches) console.log(`  - ${branch}`)
}

function main() {
  const { apply, fetch, baseRef } = parseArgs(process.argv.slice(2))

  if (git(['rev-parse', '--is-inside-work-tree'], { allowFailure: true }).stdout.trim() !== 'true') {
    fail('当前目录不在 Git 仓库中')
  }

  if (fetch) {
    git(['fetch', '--prune', 'origin'])
  }

  const base = resolveBase(baseRef)
  console.log(`对比基线：${base}${fetch ? '（已执行 fetch --prune）' : ''}`)

  const baseLocal = base.startsWith('origin/') ? base.slice('origin/'.length) : base
  const protectedBranches = new Set(['master', 'main', base, baseLocal])
  const occupied = getWorktreeBranches()

  const localBranches = git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
    .stdout.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  const merged = []
  const skippedOccupied = []
  const unmerged = []

  for (const branch of localBranches) {
    if (protectedBranches.has(branch)) continue
    if (occupied.has(branch)) {
      skippedOccupied.push(branch)
      continue
    }
    if (isMerged(branch, base)) merged.push(branch)
    else unmerged.push(branch)
  }

  printList('已合并、可清理', merged)
  printList('未合并，保留', unmerged)
  printList('被 worktree 占用，跳过', skippedOccupied)

  if (merged.length === 0) {
    console.log(`没有已合并进 ${base} 的本地分支需要清理。`)
    return
  }

  if (!apply) {
    console.log('当前为预演模式，未删除任何分支。确认后执行：npm run branches:clean:apply')
    return
  }

  const deleted = []
  const failed = []
  for (const branch of merged) {
    const result = git(['branch', '-d', branch], { allowFailure: true })
    if (result.status === 0) deleted.push(branch)
    else {
      failed.push({ branch, message: (result.stderr || result.stdout || '').trim() })
    }
  }

  console.log(`已删除本地分支（${deleted.length}）：`)
  for (const branch of deleted) console.log(`  - ${branch}`)

  if (failed.length > 0) {
    console.error(`删除失败（${failed.length}）：`)
    for (const item of failed) console.error(`  - ${item.branch}：${item.message}`)
    process.exit(1)
  }
}

main()
