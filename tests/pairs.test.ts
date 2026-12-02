import { expect, test } from 'claude-code/testing'

import type { Panel } from '../hooks/core'
import { cells, narrowEffort, pairRows, pairWidths, parseConfig, withCtx, wrapRows } from '../hooks/core'

// Side-by-side panels: in a single-column pane at least 70 columns wide, main|Codex and branch|gate
// share a row. These are the pure pieces; tests/pairs-pane.test.ts draws them.

test('a pair of panels splits the pane around a one-cell gap, the left taking the odd cell; under 70 columns there is no pair', () => {
  expect([pairWidths(69), pairWidths(40)]).toEqual([null, null])
  expect(pairWidths(70)).toEqual([35, 34])
  expect(pairWidths(78)).toEqual([39, 38])
  expect(pairWidths(94)).toEqual([47, 46])
  for (const w of [70, 71, 78, 109]) {
    const [l, r] = pairWidths(w) ?? [0, 0]
    expect(l + 1 + r).toBe(w)
  }
})

const ALL: Panel[] = ['main', 'codex', 'git', 'architect', 'gate', 'agents', 'loops', 'receipt', 'log']

test('main|codex pair where main sits and branch|gate where the branch sits, the gate rising over the architect', () => {
  expect(pairRows(ALL)).toEqual([['main', 'codex'], ['git', 'gate'], 'architect', 'agents', 'loops', 'receipt', 'log'])
})

test('a panel whose partner is absent keeps its row to itself', () => {
  expect(pairRows(ALL.filter(p => p !== 'codex'))).toEqual(['main', ['git', 'gate'], 'architect', 'agents', 'loops', 'receipt', 'log'])
  expect(pairRows(ALL.filter(p => p !== 'gate'))).toEqual([['main', 'codex'], 'git', 'architect', 'agents', 'loops', 'receipt', 'log'])
  expect(pairRows(['main', 'architect', 'agents', 'log'])).toEqual(['main', 'architect', 'agents', 'log'])
})

test('only panels the person listed side by side pair: others between them keep the stack, either order pairs', () => {
  expect(pairRows(['main', 'log', 'codex'])).toEqual(['main', 'log', 'codex'])
  expect(pairRows(['git', 'agents', 'gate'])).toEqual(['git', 'agents', 'gate'])
  expect(pairRows(['gate', 'architect', 'git'])).toEqual(['gate', 'architect', 'git'])
  expect(pairRows(['git', 'gate', 'architect'])).toEqual([['git', 'gate'], 'architect'])
  expect(pairRows(['codex', 'main', 'log'])).toEqual([['main', 'codex'], 'log'])
  expect(pairRows(['log', 'main', 'codex', 'receipt'])).toEqual(['log', ['main', 'codex'], 'receipt'])
})

test('the narrow effort line is the bar, the effort, the mode and the count on one dotted line, the mode cut to fit', () => {
  expect(narrowEffort('high', 'auto', 12, 31)).toEqual({ effort: 'high', tail: ' · auto · 12 req' })
  expect(narrowEffort('', '', 0, 31)).toEqual({ effort: '—', tail: ' · 0 req' })
  // The bar and its space take 5 cells; whatever the effort, mode and count, the line stays within the box.
  for (const effort of ['', 'low', 'medium', 'xhigh', 'max']) {
    for (const mode of ['', 'auto', 'acceptEdits', 'bypassPermissions', 'a-very-long-mode-name-indeed']) {
      for (const steps of [0, 7, 123, 12_345]) {
        for (const inner of [26, 31, 35, 46]) {
          const { effort: label, tail } = narrowEffort(effort, mode, steps, inner)
          expect(5 + cells(label) + cells(tail)).toBeLessThanOrEqual(inner)
          expect(tail.endsWith(` · ${steps} req`)).toBe(true)
        }
      }
    }
  }
  expect(narrowEffort('xhigh', 'bypassPermissions', 123, 31).tail).toBe(' · bypassP… · 123 req')
})

test('items that wrap onto rows are counted by how many fit a row with the gap between them', () => {
  expect(wrapRows([], 30, 2)).toBe(0)
  expect(wrapRows([12, 14, 10], 40, 2)).toBe(1) // 12 + 2 + 14 + 2 + 10 = 40
  expect(wrapRows([12, 14, 10], 39, 2)).toBe(2)
  expect(wrapRows([12, 14, 10], 28, 2)).toBe(2) // 12 + 2 + 14, then 10
  expect(wrapRows([20, 20, 20], 30, 2)).toBe(3)
  expect(wrapRows([50], 30, 2)).toBe(1) // one too wide for a row still takes one
})

test('the branch marker 🔀 takes two cells; the narrow symbols the rows use stay at one', () => {
  expect([cells('🔀'), cells('⟲'), cells('⏱'), cells('✓')]).toEqual([2, 1, 1, 1])
  expect(cells('🔀 main')).toBe(7)
})

test('the context line follows the main box, or the Codex box under it; without the main box there is none', () => {
  expect(withCtx(pairRows(ALL))).toEqual([['main', 'codex'], 'ctx', ['git', 'gate'], 'architect', 'agents', 'loops', 'receipt', 'log'])
  expect(withCtx(ALL)).toEqual(['main', 'codex', 'ctx', 'git', 'architect', 'gate', 'agents', 'loops', 'receipt', 'log'])
  expect(withCtx(['main', 'git', 'log'])).toEqual(['main', 'ctx', 'git', 'log'])
  expect(withCtx(['main', 'log', 'codex'])).toEqual(['main', 'ctx', 'log', 'codex']) // Codex is not next to it
  expect(withCtx(['codex', 'main', 'log'])).toEqual(['codex', 'main', 'ctx', 'log'])
  expect(withCtx(['codex', 'git', 'log'])).toEqual(['codex', 'git', 'log'])
  expect(withCtx([])).toEqual([])
})

// ---------------------------------------------------------------- the AGY box

const WITH_AGY: Panel[] = ['main', 'codex', 'agy', 'git', 'architect', 'gate', 'agents', 'loops', 'receipt', 'log']

test('the default panels list AGY right after Codex, and a saved list without it hides it', () => {
  expect(parseConfig({}).panels).toEqual(WITH_AGY)
  expect(parseConfig({ panels: 'main,codex,git,gate' }).panels).toEqual(['main', 'codex', 'git', 'gate'])
  expect(parseConfig({ panels: 'main,agy' }).panels).toEqual(['main', 'agy'])
})

test('AGY is a row of its own right after main|Codex, whether or not Codex is there', () => {
  expect(pairRows(WITH_AGY)).toEqual([['main', 'codex'], 'agy', ['git', 'gate'], 'architect', 'agents', 'loops', 'receipt', 'log'])
  expect(pairRows(WITH_AGY.filter(p => p !== 'codex'))).toEqual(['main', 'agy', ['git', 'gate'], 'architect', 'agents', 'loops', 'receipt', 'log'])
})

test('the context line comes after the Codex box and then the AGY box that follow the main box', () => {
  expect(withCtx(pairRows(WITH_AGY))).toEqual([['main', 'codex'], 'agy', 'ctx', ['git', 'gate'], 'architect', 'agents', 'loops', 'receipt', 'log'])
  expect(withCtx(WITH_AGY)).toEqual(['main', 'codex', 'agy', 'ctx', 'git', 'architect', 'gate', 'agents', 'loops', 'receipt', 'log'])
  expect(withCtx(['main', 'agy', 'git'])).toEqual(['main', 'agy', 'ctx', 'git'])
  expect(withCtx(['main', 'codex', 'git'])).toEqual(['main', 'codex', 'ctx', 'git'])
})

test('an AGY box that is not next to the main box (or its Codex box) stays where the person put it', () => {
  expect(withCtx(['main', 'git', 'agy'])).toEqual(['main', 'ctx', 'git', 'agy'])
  expect(withCtx(['main', 'agy', 'codex'])).toEqual(['main', 'agy', 'ctx', 'codex'])
  expect(withCtx(['agy', 'main', 'log'])).toEqual(['agy', 'main', 'ctx', 'log'])
  expect(withCtx(['agy', 'git'])).toEqual(['agy', 'git'])
})
