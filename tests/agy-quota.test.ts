import { expect, test } from 'claude-code/testing'

import { AGY_EPOCH_CUTOFF_MS, AGY_POLL_MS, AGY_TIMEOUT_MS, mergeAgy, parseAgyUsage, readAgyQuota } from '../hooks/lib/agy-quota'
import type { AgyIo } from '../hooks/lib/agy-quota'
import { AGY_USAGE_SAMPLE } from './fixtures/agy-usage-sample'

type AgyQuota = Parameters<typeof mergeAgy>[1]

// ---- the sample, and variants of it built without touching it
const GEMINI = AGY_USAGE_SAMPLE.command.data.groups[0]
const OTHER = AGY_USAGE_SAMPLE.command.data.groups[1]
const [WEEKLY, FIVE] = GEMINI.buckets

const report = (groups: readonly unknown[]) => ({
  ...AGY_USAGE_SAMPLE,
  command: { ...AGY_USAGE_SAMPLE.command, data: { ...AGY_USAGE_SAMPLE.command.data, groups } },
})
const geminiWith = (buckets: readonly unknown[]) => ({ ...GEMINI, buckets })
const only = (...buckets: readonly unknown[]) => report([geminiWith(buckets), OTHER])
const omit = (source: object, key: string): Record<string, unknown> => Object.fromEntries(Object.entries(source).filter(([name]) => name !== key))
const parse = (value: unknown): AgyQuota => parseAgyUsage(JSON.stringify(value))

const USED_5H = 2.0200014114379883 // (1 - 0.9797999858856201) * 100
const USED_WEEKLY = 19.73591446876526 // (1 - 0.8026408553123474) * 100
const RESET_5H = 1796239902000 // 2026-12-02T19:31:42Z
const RESET_WEEKLY = 1796712070000 // 2026-12-08T06:41:10Z

// Equal to a precision no rounding to whole or tenth percents could pass.
const near = (actual: number | undefined, expected: number): void => {
  expect(Math.abs((actual ?? Number.NaN) - expected)).toBeLessThan(1e-9)
}

// A note is shown in the pane: text, one line, no control or direction-changing characters.
const isDisplaySafe = (note: unknown): boolean =>
  typeof note === 'string' && note.trim().length > 0 && !/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(note)

const expectNoteOnly = (quota: AgyQuota): void => {
  expect(isDisplaySafe(quota.note)).toBe(true)
  expect(quota.fiveHour).toBeUndefined()
  expect(quota.weekly).toBeUndefined()
}

// ---- constants the rest of the plugin leans on
test('the poll, process timeout and epoch cutoff are 5 minutes, 20 seconds and one day', async () => {
  expect(AGY_POLL_MS).toBe(300_000)
  expect(AGY_TIMEOUT_MS).toBe(20_000)
  expect(AGY_EPOCH_CUTOFF_MS).toBe(86_400_000)
})

// ---- parseAgyUsage: which numbers
test('the sample gives the Gemini 5h and weekly windows as used percent, precision kept, with their reset times', async () => {
  const quota = parse(AGY_USAGE_SAMPLE)

  near(quota.fiveHour?.usedPercent, USED_5H)
  near(quota.weekly?.usedPercent, USED_WEEKLY)
  expect(quota.fiveHour?.resetsAtMs).toBe(RESET_5H)
  expect(quota.weekly?.resetsAtMs).toBe(RESET_WEEKLY)
  expect(quota.note).toBeUndefined()
})

test('only the Gemini group counts, whichever order the groups and buckets come in and whatever the other group holds', async () => {
  const swapped = parse(report([{ ...OTHER, buckets: [...OTHER.buckets].reverse() }, geminiWith([FIVE, WEEKLY])]))

  near(swapped.fiveHour?.usedPercent, USED_5H)
  near(swapped.weekly?.usedPercent, USED_WEEKLY)
  expect(swapped.fiveHour?.resetsAtMs).toBe(RESET_5H)
  expect(swapped.weekly?.resetsAtMs).toBe(RESET_WEEKLY)
})

test('a window the Gemini group lacks is absent, not borrowed from the Claude and GPT group', async () => {
  const fiveOnly = parse(only(FIVE))
  near(fiveOnly.fiveHour?.usedPercent, USED_5H)
  expect(fiveOnly.weekly).toBeUndefined()

  // the lone bucket is the weekly one, though it is first: nothing is chosen by position
  const weeklyOnly = parse(only(WEEKLY))
  near(weeklyOnly.weekly?.usedPercent, USED_WEEKLY)
  expect(weeklyOnly.fiveHour).toBeUndefined()
})

test('a Gemini group with no valid window answers without one, and still does not throw', async () => {
  const quota = parse(only())

  expect(quota.fiveHour).toBeUndefined()
  expect(quota.weekly).toBeUndefined()
})

// ---- parseAgyUsage: telling the buckets apart
test('a bucket is told by its window, and a window that is stated beats the id', async () => {
  const quota = parse(only({ ...WEEKLY, window: '5h' }, { ...FIVE, window: 'weekly' }))

  // each bucket is classified once: the first (remaining 0.80) is the 5h one, the second (0.98) the weekly
  near(quota.fiveHour?.usedPercent, USED_WEEKLY)
  near(quota.weekly?.usedPercent, USED_5H)
})

test('a bucket with an id of its own but a known window is still classified by that window', async () => {
  const quota = parse(only({ ...FIVE, id: 'something-else' }, { ...WEEKLY, id: 'another' }))

  near(quota.fiveHour?.usedPercent, USED_5H)
  near(quota.weekly?.usedPercent, USED_WEEKLY)
})

test('without a window the ids gemini-5h and gemini-weekly say which it is, and any other bucket is left out', async () => {
  const quota = parse(only(omit(WEEKLY, 'window'), omit(FIVE, 'window'), { id: 'gemini-monthly', remaining_fraction: 0.1, reset_time: '2026-12-31T00:00:00Z' }))

  near(quota.fiveHour?.usedPercent, USED_5H)
  near(quota.weekly?.usedPercent, USED_WEEKLY)

  const unknown = parse(only({ id: 'gemini-monthly', remaining_fraction: 0.1 }))
  expect(unknown.fiveHour).toBeUndefined()
  expect(unknown.weekly).toBeUndefined()
})

// ---- parseAgyUsage: used percent
test('used percent is 100 minus the remaining percent: a full 5h bar is 0 and an empty one is 100', async () => {
  const quota = parse(only({ ...FIVE, remaining_fraction: 1 }, { ...WEEKLY, remaining_fraction: 0 }))

  expect(quota.fiveHour?.usedPercent).toBe(0)
  expect(quota.weekly?.usedPercent).toBe(100)
})

test('a remaining fraction outside 0..1 is clamped to 0..100', async () => {
  const over = parse(only({ ...FIVE, remaining_fraction: 1.5 }, { ...WEEKLY, remaining_fraction: -0.25 }))

  expect(over.fiveHour?.usedPercent).toBe(0)
  expect(over.weekly?.usedPercent).toBe(100)
})

test('a remaining fraction that is missing, not a number or not finite leaves that window out, never shown as 0%', async () => {
  const bads: unknown[] = [undefined, null, '0.5', true, [], {}]
  for (const bad of bads) {
    const bucket = bad === undefined ? omit(FIVE, 'remaining_fraction') : { ...FIVE, remaining_fraction: bad }
    const quota = parse(only(bucket, WEEKLY))

    expect(quota.fiveHour).toBeUndefined()
    near(quota.weekly?.usedPercent, USED_WEEKLY)
  }
})

test('a number JSON reads as infinity leaves that window out', async () => {
  for (const infinite of ['1e999', '-1e999']) {
    const text = JSON.stringify(only({ ...FIVE, remaining_fraction: '__INFINITE__' }, WEEKLY)).replace('"__INFINITE__"', infinite)
    const quota = parseAgyUsage(text)

    expect(quota.fiveHour).toBeUndefined()
    near(quota.weekly?.usedPercent, USED_WEEKLY)
  }
})

// ---- parseAgyUsage: reset time
test('a reset time in ISO form becomes milliseconds, the same whatever offset it is written in', async () => {
  const quota = parse(only({ ...FIVE, reset_time: '2026-12-02T21:31:42+02:00' }, { ...WEEKLY, reset_time: '2026-12-08T06:41:10.000Z' }))

  expect(quota.fiveHour?.resetsAtMs).toBe(RESET_5H)
  expect(quota.weekly?.resetsAtMs).toBe(RESET_WEEKLY)
})

test('a reset time at the epoch, or within a day of it, means no open window: the figure stays, the reset goes', async () => {
  const stamps = ['1970-01-01T00:00:00Z', new Date(1_000).toISOString(), new Date(AGY_EPOCH_CUTOFF_MS).toISOString()]
  for (const stamp of stamps) {
    const quota = parse(only({ ...FIVE, reset_time: stamp }, WEEKLY))

    near(quota.fiveHour?.usedPercent, USED_5H)
    expect(quota.fiveHour?.resetsAtMs).toBeUndefined()
    expect(quota.weekly?.resetsAtMs).toBe(RESET_WEEKLY)
  }
})

test('a reset time just past the cutoff is a real one', async () => {
  const quota = parse(only({ ...FIVE, reset_time: new Date(AGY_EPOCH_CUTOFF_MS + 1).toISOString() }, WEEKLY))

  expect(quota.fiveHour?.resetsAtMs).toBe(AGY_EPOCH_CUTOFF_MS + 1)
})

test('a reset time that is invalid or missing leaves the window with its figure and no reset', async () => {
  const variants: Record<string, unknown>[] = [
    { ...FIVE, reset_time: 'not a date' },
    { ...FIVE, reset_time: '' },
    { ...FIVE, reset_time: null },
    { ...FIVE, reset_time: 1796239902000 },
    omit(FIVE, 'reset_time'),
  ]
  for (const bucket of variants) {
    const quota = parse(only(bucket, WEEKLY))

    near(quota.fiveHour?.usedPercent, USED_5H)
    expect(quota.fiveHour?.resetsAtMs).toBeUndefined()
  }
})

// ---- parseAgyUsage: answers that are not a usage reading
test('text that is not a usage reading gives a fixed note and no windows, and never throws', async () => {
  const unusable = [
    '',
    '   ',
    'not json at all',
    '{"status":"SUCCESS"',
    'null',
    '[]',
    '42',
    '"SUCCESS"',
    '{}',
    '{"status":"SUCCESS"}',
    '{"status":"SUCCESS","command":null}',
    '{"status":"SUCCESS","command":{"name":"usage"}}',
    '{"status":"SUCCESS","command":{"name":"usage","data":null}}',
    '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":"Gemini Models"}}}',
    '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":{}}}}',
    '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}',
    '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[null,1,"x",[]]}}}',
    '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models"}]}}}',
    '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":"none"}]}}}',
  ]
  for (const text of unusable) expectNoteOnly(parseAgyUsage(text))
})

test('a status that is not SUCCESS, such as a CLI that is not signed in, gives a note and no windows', async () => {
  for (const status of ['ERROR', 'UNAUTHENTICATED', '', null, 1]) expectNoteOnly(parse({ ...AGY_USAGE_SAMPLE, status }))
  expectNoteOnly(parse(omit(AGY_USAGE_SAMPLE, 'status')))
})

test('a command that is not usage gives a note and no windows, even with a Gemini group in it', async () => {
  expectNoteOnly(parse({ ...AGY_USAGE_SAMPLE, command: { ...AGY_USAGE_SAMPLE.command, name: 'status' } }))
  expectNoteOnly(parse({ ...AGY_USAGE_SAMPLE, command: omit(AGY_USAGE_SAMPLE.command, 'name') }))
})

test('an answer with no Gemini group, only the Claude and GPT one, gives a note and no windows', async () => {
  expectNoteOnly(parse(report([OTHER])))
  expectNoteOnly(parse(report([{ ...OTHER, name: 'Gemini Models Plus' }])))
})

test('a malformed bucket or group beside a good one costs only itself', async () => {
  const quota = parse(report([null, 7, { ...OTHER, buckets: [null, 'x'] }, geminiWith([null, 3, FIVE, [], WEEKLY])]))

  near(quota.fiveHour?.usedPercent, USED_5H)
  near(quota.weekly?.usedPercent, USED_WEEKLY)
})

test('a note shows nothing of the answer it came from', async () => {
  const hostile = '\u001b]0;pwned\u0007 SECRET-TOKEN-123 \u202e'
  const notes = [
    parseAgyUsage(`{"status":"${hostile.replace(/[\u0000-\u001f]/g, ' ')}","oops`),
    parse({ ...AGY_USAGE_SAMPLE, status: hostile }),
    parse({ ...AGY_USAGE_SAMPLE, command: { name: hostile } }),
    parseAgyUsage(`${hostile} not json`),
  ]
  for (const quota of notes) {
    expectNoteOnly(quota)
    expect(quota.note).not.toContain('SECRET')
    expect(quota.note).not.toContain('pwned')
  }
})

// ---- readAgyQuota
const LOCAL = 'C:/Users/Someone Else/AppData/Local'
const EXE = `${LOCAL}/agy/bin/agy.exe`
const NOW = 1_796_240_000_000

type Behaviour = {
  stat?: () => Promise<{ kind: string }>
  run?: () => Promise<{ exitCode: number; stdout: string; isStdoutTruncated?: boolean }>
}
type Spy = { statted: string[]; ran: { argv: readonly string[]; timeoutMs: number; cwd: string }[] }

// An io over made-up answers, standing for `$.fs.stat`, `$.process.run` and `$.clock.now`; the spy records what was asked.
const agyIo = (behaviour: Behaviour = {}): { io: AgyIo; spy: Spy } => {
  const spy: Spy = { statted: [], ran: [] }
  const io: AgyIo = {
    stat: async path => {
      spy.statted.push(path)

      return behaviour.stat === undefined ? { kind: 'file' } : behaviour.stat()
    },
    run: async (argv, init) => {
      spy.ran.push({ argv: [...argv], timeoutMs: init.timeoutMs, cwd: init.cwd })

      return behaviour.run === undefined ? { exitCode: 0, stdout: JSON.stringify(AGY_USAGE_SAMPLE) } : behaviour.run()
    },
    now: async () => NOW,
  }

  return { io, spy }
}

test('readAgyQuota runs the agy under LOCALAPPDATA with usage --json and the process timeout, and dates the reading by the clock', async () => {
  const { io, spy } = agyIo()

  const quota = await readAgyQuota(LOCAL, io)

  expect(spy.statted).toEqual([EXE])
  // the path has a space in it and stays one argument
  expect(spy.ran).toEqual([{ argv: [EXE, 'usage', '--json'], timeoutMs: AGY_TIMEOUT_MS, cwd: `${LOCAL}/agy/bin` }])
  near(quota?.fiveHour?.usedPercent, USED_5H)
  near(quota?.weekly?.usedPercent, USED_WEEKLY)
  expect(quota?.fiveHour?.resetsAtMs).toBe(RESET_5H)
  expect(quota?.note).toBeUndefined()
  expect(quota?.readAtMs).toBe(NOW)
})

test('without LOCALAPPDATA there is no reading and nothing is run', async () => {
  const { io, spy } = agyIo()

  expect(await readAgyQuota(undefined, io)).toBeNull()
  expect(spy.ran).toEqual([])
})

test('a LOCALAPPDATA that is empty or not an absolute drive path is no reading: nothing is stat-ed or run', async () => {
  for (const base of ['', 'agy-local', '/agy-local', 'C:agy']) {
    const { io, spy } = agyIo()

    expect(await readAgyQuota(base, io)).toBeNull()
    expect([spy.statted, spy.ran]).toEqual([[], []])
  }
})

test('a LOCALAPPDATA with backslashes, as Windows sets it, is accepted', async () => {
  const { io, spy } = agyIo()

  await readAgyQuota(String.raw`C:\Users\Someone\AppData\Local`, io)

  expect(spy.ran.length).toBe(1)
})

test('a binary that cannot be stat-ed, or is not a file, is no reading and nothing is run', async () => {
  const missing = agyIo({
    stat: async () => {
      throw new Error('ENOENT')
    },
  })
  expect(await readAgyQuota(LOCAL, missing.io)).toBeNull()
  expect(missing.spy.ran).toEqual([])

  for (const kind of ['dir', 'other']) {
    const odd = agyIo({ stat: async () => ({ kind }) })
    expect(await readAgyQuota(LOCAL, odd.io)).toBeNull()
    expect(odd.spy.ran).toEqual([])
  }
})

test('a run that fails shows a note and no windows: non-zero exit, even with good output on it', async () => {
  const { io } = agyIo({ run: async () => ({ exitCode: 1, stdout: JSON.stringify(AGY_USAGE_SAMPLE) }) })

  const quota = await readAgyQuota(LOCAL, io)

  expect(quota).not.toBeNull()
  expectNoteOnly(quota ?? {})
  expect(quota?.readAtMs).toBeUndefined()
})

test('output that was cut short shows a note and no windows, even if what is left reads', async () => {
  const { io } = agyIo({ run: async () => ({ exitCode: 0, stdout: JSON.stringify(AGY_USAGE_SAMPLE), isStdoutTruncated: true }) })

  const quota = await readAgyQuota(LOCAL, io)

  expectNoteOnly(quota ?? {})
  expect(quota?.readAtMs).toBeUndefined()
})

test('a run that rejects or times out shows a note that does not repeat the error', async () => {
  for (const message of ['process timed out after 20000 ms', 'spawn failed for C:/Users/secret-person/agy.exe']) {
    const { io } = agyIo({
      run: async () => {
        throw new Error(message)
      },
    })

    const quota = await readAgyQuota(LOCAL, io)

    expectNoteOnly(quota ?? {})
    expect(quota?.readAtMs).toBeUndefined()
    expect(quota?.note).not.toContain('secret-person')
  }
})

test('a signed-out answer, or output that is not JSON, shows a note and no windows', async () => {
  const outputs = [JSON.stringify({ ...AGY_USAGE_SAMPLE, status: 'UNAUTHENTICATED' }), 'Please sign in with agy login', '']
  for (const stdout of outputs) {
    const { io } = agyIo({ run: async () => ({ exitCode: 0, stdout }) })

    const quota = await readAgyQuota(LOCAL, io)

    expectNoteOnly(quota ?? {})
    expect(quota?.readAtMs).toBeUndefined()
  }
})

// ---- mergeAgy
const WINDOWS: AgyQuota = {
  fiveHour: { usedPercent: 2, resetsAtMs: 1796239902000 },
  weekly: { usedPercent: 20, resetsAtMs: 1796712070000 },
  readAtMs: 1_796_000_000_000,
}
const FAILED: AgyQuota = { note: 'could not read agy usage' }

test('a first reading that fails is a quota with just its note', async () => {
  expect(mergeAgy(null, FAILED)).toEqual({ note: 'could not read agy usage' })
})

test('a first reading that succeeds is that reading', async () => {
  const fresh: AgyQuota = { fiveHour: { usedPercent: 5 }, readAtMs: NOW }

  expect(mergeAgy(null, fresh)).toEqual(fresh)
})

test('a failed reading keeps the old windows and the time they were read, and shows the new note', async () => {
  const merged = mergeAgy(WINDOWS, FAILED)

  expect(merged).toEqual({ ...WINDOWS, note: 'could not read agy usage' })
})

test('a failed reading replaces an earlier note and does not pile them up', async () => {
  const merged = mergeAgy({ ...WINDOWS, note: 'old trouble' }, { note: 'new trouble' })

  expect(merged.note).toBe('new trouble')
  expect(merged.fiveHour).toEqual(WINDOWS.fiveHour)
  expect(merged.weekly).toEqual(WINDOWS.weekly)
  expect(merged.readAtMs).toBe(WINDOWS.readAtMs)
})

test('a failure after a failure stays a note with no windows or time', async () => {
  const merged = mergeAgy({ note: 'old trouble' }, { note: 'new trouble' })

  expect(merged).toEqual({ note: 'new trouble' })
})

test('a successful reading replaces the windows whole: a window it lacks is not carried over, and the note is gone', async () => {
  const fresh: AgyQuota = { fiveHour: { usedPercent: 7 }, readAtMs: NOW }

  const merged = mergeAgy({ ...WINDOWS, note: 'old trouble' }, fresh)

  expect(merged.fiveHour).toEqual({ usedPercent: 7 })
  expect(merged.weekly).toBeUndefined()
  expect(merged.note).toBeUndefined()
  expect(merged.readAtMs).toBe(NOW)
})

test('a successful reading after a note-only quota is that reading', async () => {
  const fresh: AgyQuota = { fiveHour: { usedPercent: 7 }, weekly: { usedPercent: 9 }, readAtMs: NOW }

  expect(mergeAgy({ note: 'old trouble' }, fresh)).toEqual(fresh)
})

test('merging leaves both of its inputs as they were', async () => {
  const old: AgyQuota = { ...WINDOWS }
  const fresh: AgyQuota = { note: 'trouble' }
  const before = JSON.stringify([old, fresh])

  mergeAgy(old, fresh)
  mergeAgy(old, { fiveHour: { usedPercent: 1 }, readAtMs: NOW })

  expect(JSON.stringify([old, fresh])).toBe(before)
})
