import type { AgyQuota, UsageWindow } from '../../types'

// The Gemini quota of Google's Antigravity CLI (`agy`), read from `agy usage --json`. That answer is the
// CLI's own report of the signed-in account; this module never looks for, reads or sends any login
// of agy's, and never touches `$`: the caller hands in the reads (see AgyIo).
//   {"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
//     {"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.97,
//       "reset_time":"2026-12-02T19:31:42Z"}, ...]}, {"name":"Claude and GPT models",...}]}}}
// Only the Gemini group is read; its buckets are told apart by `window` (or, without one, by id), never by position.

/** The reads `readAgyQuota` needs; the caller hands them in so this stays free of `$`. */
export type AgyIo = {
  stat: (path: string) => Promise<{ kind: string }>
  run: (argv: readonly string[], init: { timeoutMs: number; cwd: string }) => Promise<{ exitCode: number; stdout: string; isStdoutTruncated?: boolean }>
  now: () => Promise<number>
}

export const AGY_POLL_MS = 300_000
export const AGY_TIMEOUT_MS = 20_000
// A reset time at or within a day of the epoch is how agy says "no window is open" (it sends 1970-01-01).
export const AGY_EPOCH_CUTOFF_MS = 86_400_000

const GEMINI_GROUP = 'Gemini Models'
const BIN_DIR = 'agy/bin'
const EXE = 'agy.exe'
// Only a Windows drive path is trusted as the base: an empty or relative value would point somewhere else.
const DRIVE_PATH = /^[A-Za-z]:[\\/]/

// Fixed texts: what the answer said never reaches the pane.
const NOTE_UNREADABLE = 'agy usage unreadable'
const NOTE_FAILED = 'agy usage unavailable'

type Slot = 'fiveHour' | 'weekly'
type Windows = Partial<Record<Slot, UsageWindow>>

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const slotOf = (bucket: Record<string, unknown>): Slot | undefined => {
  if (bucket.window === '5h') return 'fiveHour'
  if (bucket.window === 'weekly') return 'weekly'
  if (bucket.window !== undefined) return undefined

  return bucket.id === 'gemini-5h' ? 'fiveHour' : bucket.id === 'gemini-weekly' ? 'weekly' : undefined
}

const resetOf = (value: unknown): number | undefined => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN

  return Number.isFinite(ms) && ms > AGY_EPOCH_CUTOFF_MS ? ms : undefined
}

// Used percent, precision kept; a remaining fraction that is no finite number says nothing.
const windowOf = (bucket: Record<string, unknown>): UsageWindow | undefined => {
  const remaining = bucket.remaining_fraction
  if (typeof remaining !== 'number' || !Number.isFinite(remaining)) return undefined

  const usedPercent = Math.min(100, Math.max(0, (1 - remaining) * 100))
  const resetsAtMs = resetOf(bucket.reset_time)

  return resetsAtMs === undefined ? { usedPercent } : { usedPercent, resetsAtMs }
}

const geminiBuckets = (text: string): readonly unknown[] | undefined => {
  let root: unknown
  try {
    root = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isRecord(root) || root.status !== 'SUCCESS' || !isRecord(root.command) || root.command.name !== 'usage') return undefined

  const data = root.command.data
  const groups = isRecord(data) ? data.groups : undefined
  if (!Array.isArray(groups)) return undefined

  const gemini = groups.find(group => isRecord(group) && group.name === GEMINI_GROUP)

  return isRecord(gemini) && Array.isArray(gemini.buckets) ? gemini.buckets : undefined
}

/** The Gemini 5-hour and weekly windows in `agy usage --json` output; an answer that is not one gives a fixed note. Never throws. */
export const parseAgyUsage = (text: string): AgyQuota => {
  const buckets = geminiBuckets(text)
  if (buckets === undefined) return { note: NOTE_UNREADABLE }

  const found: Windows = {}
  for (const bucket of buckets) {
    const slot = isRecord(bucket) ? slotOf(bucket) : undefined
    const window = isRecord(bucket) ? windowOf(bucket) : undefined
    if (slot !== undefined && window !== undefined && found[slot] === undefined) found[slot] = window
  }

  return found
}

/**
 * Runs `<localAppData>/agy/bin/agy.exe usage --json` through `io`, from that folder. Null when there is no
 * such file, or LOCALAPPDATA is not set to an absolute drive path: nothing is run and the panel stays hidden. A run that fails, is cut short or times out
 * is a note, never a throw; a good one is dated by the clock.
 */
export const readAgyQuota = async (localAppData: string | undefined, io: AgyIo): Promise<AgyQuota | null> => {
  if (localAppData === undefined || !DRIVE_PATH.test(localAppData)) return null

  const dir = `${localAppData}/${BIN_DIR}`
  const exe = `${dir}/${EXE}`
  const isFile = await io.stat(exe).then(
    info => info.kind === 'file',
    () => false,
  )
  if (!isFile) return null

  try {
    const result = await io.run([exe, 'usage', '--json'], { timeoutMs: AGY_TIMEOUT_MS, cwd: dir })
    if (result.exitCode !== 0 || result.isStdoutTruncated === true) return { note: NOTE_FAILED }

    const quota = parseAgyUsage(result.stdout)

    return quota.note === undefined ? { ...quota, readAtMs: await io.now() } : quota
  } catch {
    return { note: NOTE_FAILED }
  }
}

/**
 * The panel's figures after a new reading. A failed one (a note, no windows) keeps the old windows and
 * the time they were read, and shows the new note; a good one replaces everything, so a window it lacks
 * is not carried over and the old note is gone.
 */
export const mergeAgy = (old: AgyQuota | null, fresh: AgyQuota): AgyQuota => {
  const failed = fresh.note !== undefined && fresh.fiveHour === undefined && fresh.weekly === undefined
  if (!failed || old === null) return fresh

  const { note: _note, ...kept } = old

  return { ...kept, note: fresh.note }
}
