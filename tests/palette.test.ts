import { expect, test } from 'claude-code/testing'

import { PALETTES } from '../hooks/core'

// Codex is blue: the theme's IDE blue, not plan mode's green; the agents keep the suggestion colour.

test('Codex is blue in both palettes, apart from the agents', () => {
  expect(PALETTES.theme.codex).toBe('ide')
  expect(PALETTES.pastel.codex).toBe('#60a5fa')
  expect([PALETTES.theme.codex === PALETTES.theme.agent, PALETTES.pastel.codex === PALETTES.pastel.agent]).toEqual([false, false])
})

// AGY is pink, the theme's bash border, and no other box shares its colour.

test('AGY is pink in both palettes, apart from every other colour', () => {
  expect(PALETTES.theme.agy).toBe('bashBorder')
  expect(PALETTES.pastel.agy).toBe('#f9a8d4')
  for (const palette of [PALETTES.theme, PALETTES.pastel]) {
    const others = Object.entries(palette).filter(([key]) => key !== 'agy')
    expect(others.some(([, colour]) => colour === palette.agy)).toBe(false)
  }
})
