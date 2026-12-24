#!/usr/bin/env node
/**
 * 任务 worktree 复用主工作区已安装的 node_modules，避免每次运行都执行 npm ci。
 *
 * 行为：
 * - 当前是主工作区（非 linked worktree）：node_modules 已存在则直接成功，否则失败，
 *   由调用方（npm run deps:ensure 的 `|| npm ci`）执行安装。
 * - 当前是任务 worktree：若主工作区已安装依赖、package-lock.json 一致且安装未过期，
 *   则直接复用主工作区的 node_modules：
 *   1. 优先把 node_modules 条目以目录联接（Windows junction / POSIX symlink）接进来
 *      （workspace 包重新指向当前 worktree 的源码目录）；
 *   2. 若运行环境不允许链接到工作区外（受限沙箱会拒绝 junction），则回退为快速复制
 *      已安装的 node_modules 目录树（Windows 用多线程 robocopy，/XJ 不跟随链接），
 *      workspace 包仍重新指向当前 worktree。
 * - 任何前置条件不满足（主工作区缺依赖、lockfile 不一致或过期、复制失败等）时返回非零，
 *   由 `|| npm ci` 回退到本 worktree 独立安装，保证正确性优先。
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const IS_WIN = process.platform === 'win32'
const MARKER = '.multica-worktree-deps.json'
const CACHE_ENTRIES = new Set(['.vite', '.vite-temp', '.cache', '.eslintcache'])

function normalize(p) {
  const resolved = path.resolve(p)
  return IS_WIN ? resolved.toLowerCase() : resolved
}

function isInside(root, child) {
  const rel = path.relative(normalize(root), normalize(child))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function sha256(file) {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

function getMainWorktree() {
  // 直接读取 .git 元数据，避免在受限沙箱里 spawn git（子进程管道可能被拒绝）。
  const dotGit = path.join(repoRoot, '.git')
  let stat
  try {
    stat = fs.lstatSync(dotGit)
  } catch {
    return repoRoot
  }
  if (!stat.isFile()) return repoRoot
  let content
  try {
    content = fs.readFileSync(dotGit, 'utf8')
  } catch {
    return repoRoot
  }
  const match = /^gitdir:\s*(.+)$/m.exec(content)
  if (!match) return repoRoot
  const gitDir = path.resolve(repoRoot, match[1].trim())
  // linked worktree: <main>/.git/worktrees/<name>
  const parent = path.dirname(gitDir)
  if (path.basename(parent) === 'worktrees' && path.basename(path.dirname(parent)) === '.git') {
    const mainRoot = path.dirname(path.dirname(parent))
    if (fs.existsSync(mainRoot)) return mainRoot
  }
  return repoRoot
}

function listWorkspaces(root) {
  const pkg = readJson(path.join(root, 'package.json'))
  const patterns = Array.isArray(pkg?.workspaces) ? pkg.workspaces : []
  const dirs = []
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue
    if (pattern.endsWith('/*')) {
      const base = path.join(root, pattern.slice(0, -2))
      let entries = []
      try {
        entries = fs.readdirSync(base, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const dir = path.join(base, entry.name)
        if (fs.existsSync(path.join(dir, 'package.json'))) dirs.push(dir)
      }
    } else {
      const dir = path.join(root, pattern)
      if (fs.existsSync(path.join(dir, 'package.json'))) dirs.push(dir)
    }
  }
  return dirs
}

function listWorkspacePackages(root) {
  const packages = []
  for (const ws of listWorkspaces(root)) {
    const pkg = readJson(path.join(ws, 'package.json'))
    if (!pkg?.name) continue
    packages.push({ name: pkg.name, dir: ws })
  }
  return packages
}

function hasInstalledTree(root) {
  const nm = path.join(root, 'node_modules')
  if (!fs.existsSync(nm)) return false
  if (!fs.existsSync(path.join(nm, '.package-lock.json'))) return false
  if (!fs.existsSync(path.join(nm, '.bin'))) return false
  // workspace links must resolve inside this checkout (not another worktree)
  for (const pkg of listWorkspacePackages(root)) {
    const link = path.join(nm, ...pkg.name.split('/'))
    try {
      const real = fs.realpathSync(link)
      if (!isInside(pkg.dir, real) && !isInside(root, real)) return false
    } catch {
      return false
    }
  }
  return true
}

function resolveLinkTarget(mainEntry, mainRoot) {
  let target = mainEntry
  try {
    target = fs.realpathSync(mainEntry)
  } catch {
    return mainEntry
  }
  if (isInside(mainRoot, target)) {
    const mapped = path.join(repoRoot, path.relative(mainRoot, target))
    if (fs.existsSync(mapped)) return mapped
  }
  return target
}

function createDirLink(target, dest) {
  if (IS_WIN) {
    fs.symlinkSync(path.resolve(target), dest, 'junction')
  } else {
    fs.symlinkSync(target, dest, 'dir')
  }
}

function copyBinDir(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name)
    const dest = path.join(destDir, entry.name)
    if (entry.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(src), dest)
    } else if (entry.isDirectory()) {
      fs.cpSync(src, dest, { recursive: true, dereference: false, verbatimSymlinks: true })
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dest)
    }
  }
}

function linkEntry(mainEntry, dest, mainRoot) {
  const stat = fs.lstatSync(mainEntry)
  if (stat.isSymbolicLink()) {
    createDirLink(resolveLinkTarget(mainEntry, mainRoot), dest)
    return
  }
  if (stat.isDirectory()) {
    // scope dir: only rebuild it if it holds workspace links pointing into mainRoot
    if (path.basename(mainEntry).startsWith('@')) {
      const children = fs.readdirSync(mainEntry, { withFileTypes: true })
      const containsWorkspaceLink = children.some((child) => {
        if (!child.isSymbolicLink()) return false
        try {
          return isInside(mainRoot, fs.realpathSync(path.join(mainEntry, child.name)))
        } catch {
          return false
        }
      })
      if (containsWorkspaceLink) {
        fs.mkdirSync(dest, { recursive: true })
        for (const child of children) {
          linkEntry(path.join(mainEntry, child.name), path.join(dest, child.name), mainRoot)
        }
        return
      }
    }
    createDirLink(mainEntry, dest)
    return
  }
  fs.copyFileSync(mainEntry, dest)
}

function linkNodeModulesDir(mainNm, destNm, mainRoot) {
  fs.mkdirSync(destNm, { recursive: true })
  for (const entry of fs.readdirSync(mainNm, { withFileTypes: true })) {
    if (CACHE_ENTRIES.has(entry.name)) continue
    const src = path.join(mainNm, entry.name)
    const dest = path.join(destNm, entry.name)
    if (entry.name === '.bin') {
      copyBinDir(src, dest)
    } else if (entry.name === '.package-lock.json') {
      if (entry.isFile()) fs.copyFileSync(src, dest)
    } else {
      linkEntry(src, dest, mainRoot)
    }
  }
}

function tryLinkFromMain(mainRoot) {
  try {
    const mainNm = path.join(mainRoot, 'node_modules')
    const worktreeNm = path.join(repoRoot, 'node_modules')
    fs.mkdirSync(worktreeNm, { recursive: true })
    linkNodeModulesDir(mainNm, worktreeNm, mainRoot)
    for (const ws of listWorkspaces(repoRoot)) {
      const rel = path.relative(repoRoot, ws)
      const mainWsNm = path.join(mainRoot, rel, 'node_modules')
      if (!fs.existsSync(mainWsNm)) continue
      linkNodeModulesDir(mainWsNm, path.join(ws, 'node_modules'), mainRoot)
    }
    return true
  } catch (error) {
    if (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'ENOSYS') {
      return false
    }
    throw error
  }
}

function runRobocopy(src, dest, excludedDirs) {
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'robocopy.exe')
  const args = [src, dest, '/E', '/MT:16', '/XJ', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1']
  if (excludedDirs.length > 0) args.push('/XD', ...excludedDirs)
  // stdio: 'ignore' avoids pipe handles, which restricted sandboxes may reject
  const result = spawnSync(exe, args, { stdio: 'ignore' })
  return !result.error && typeof result.status === 'number' && result.status < 8
}

function copyFromMain(mainRoot) {
  if (!IS_WIN) return false
  const mainNm = path.join(mainRoot, 'node_modules')
  const worktreeNm = path.join(repoRoot, 'node_modules')
  const rootCaches = [...CACHE_ENTRIES].map((name) => path.join(mainNm, name))
  if (!runRobocopy(mainNm, worktreeNm, rootCaches)) return false

  for (const ws of listWorkspaces(repoRoot)) {
    const rel = path.relative(repoRoot, ws)
    const mainWsNm = path.join(mainRoot, rel, 'node_modules')
    if (!fs.existsSync(mainWsNm)) continue
    const destWsNm = path.join(ws, 'node_modules')
    const caches = [...CACHE_ENTRIES].map((name) => path.join(mainWsNm, name))
    if (!runRobocopy(mainWsNm, destWsNm, caches)) return false
  }

  try {
    // robocopy /XJ skipped the workspace junctions; recreate them pointing at this worktree
    for (const pkg of listWorkspacePackages(repoRoot)) {
      const link = path.join(worktreeNm, ...pkg.name.split('/'))
      fs.mkdirSync(path.dirname(link), { recursive: true })
      if (fs.existsSync(link)) continue
      createDirLink(pkg.dir, link)
    }
  } catch {
    return false
  }
  return true
}

function removeGeneratedTrees(root) {
  // remove only directories/links we created; never follow junctions
  const targets = [
    path.join(root, 'node_modules'),
    ...listWorkspaces(root).map((ws) => path.join(ws, 'node_modules')),
  ]
  for (const target of targets) {
    if (!fs.existsSync(target)) continue
    let stat
    try {
      stat = fs.lstatSync(target)
    } catch {
      continue
    }
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(target)
      continue
    }
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      const p = path.join(target, entry.name)
      try {
        const lst = fs.lstatSync(p)
        if (lst.isSymbolicLink()) {
          fs.unlinkSync(p)
        } else if (lst.isDirectory()) {
          fs.rmSync(p, { recursive: true, force: true })
        } else {
          fs.unlinkSync(p)
        }
      } catch {
        // ignore broken links
      }
    }
    try {
      fs.rmSync(target, { recursive: true, force: true })
    } catch {
      // ignore
    }
  }
}

function main() {
  const mainRoot = path.resolve(getMainWorktree())
  const isLinkedWorktree = normalize(mainRoot) !== normalize(repoRoot)

  if (!isLinkedWorktree) {
    if (hasInstalledTree(repoRoot)) return 0
    console.error('[worktree-deps] 主工作区尚未安装依赖，执行 npm ci。')
    return 1
  }

  const mainNm = path.join(mainRoot, 'node_modules')
  const mainLock = path.join(mainRoot, 'package-lock.json')
  const currentLock = path.join(repoRoot, 'package-lock.json')
  const mainHiddenLock = path.join(mainNm, '.package-lock.json')

  if (!fs.existsSync(mainNm) || !fs.existsSync(mainHiddenLock) || !hasInstalledTree(mainRoot)) {
    console.error(`[worktree-deps] 主工作区 ${mainRoot} 没有可用依赖，执行 npm ci。`)
    return 1
  }
  const mainLockHash = sha256(mainLock)
  const currentLockHash = sha256(currentLock)
  if (!mainLockHash || !currentLockHash || mainLockHash !== currentLockHash) {
    console.error('[worktree-deps] 当前 worktree 与主工作区的 package-lock.json 不一致，执行 npm ci。')
    return 1
  }
  try {
    const lockMtime = fs.statSync(mainLock).mtimeMs
    const hiddenMtime = fs.statSync(mainHiddenLock).mtimeMs
    if (lockMtime > hiddenMtime + 2000) {
      console.error('[worktree-deps] 主工作区的 package-lock.json 比已安装依赖更新，执行 npm ci。')
      return 1
    }
  } catch {
    return 1
  }

  const worktreeNm = path.join(repoRoot, 'node_modules')
  const markerFile = path.join(worktreeNm, MARKER)
  if (fs.existsSync(worktreeNm)) {
    const marker = readJson(markerFile)
    if (
      marker &&
      normalize(marker.source) === normalize(mainRoot) &&
      marker.lockHash === currentLockHash &&
      fs.existsSync(path.join(worktreeNm, '.bin'))
    ) {
      return 0
    }
    if (!marker) {
      // an existing real install (e.g. result of npm ci in this worktree) is kept as-is
      if (hasInstalledTree(repoRoot)) return 0
      // unknown partial state: let npm ci rebuild cleanly
      console.error('[worktree-deps] worktree 内已有未知状态的 node_modules，执行 npm ci。')
      return 1
    }
    removeGeneratedTrees(repoRoot)
  }

  let mode = 'link'
  if (!tryLinkFromMain(mainRoot)) {
    removeGeneratedTrees(repoRoot)
    mode = 'copy'
    if (!copyFromMain(mainRoot)) {
      removeGeneratedTrees(repoRoot)
      console.error('[worktree-deps] 复用主工作区依赖失败，执行 npm ci。')
      return 1
    }
  }

  fs.writeFileSync(
    markerFile,
    `${JSON.stringify(
      {
        source: mainRoot,
        lockHash: currentLockHash,
        mode,
        generator: 'scripts/worktree-deps.mjs',
      },
      null,
      2,
    )}\n`,
  )
  console.error(
    `[worktree-deps] 已${mode === 'link' ? '链接' : '复制'}复用主工作区依赖（${mainRoot}），无需 npm ci。`,
  )
  return 0
}

process.exitCode = main()
