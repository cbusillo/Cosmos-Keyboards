import type { Language } from '$lib/geometry/layouts'
import type { FullGeometry } from '$lib/worker/config'
import { describe, expect, test } from 'bun:test'
import { generateConfigH, generateRulesMK, keycode as qmkKeycode, type QMKOptions, unmappableKeys as qmkUnmappable } from './qmk'

const english: Language = { name: 'English', qmk: '', zmk: '', tag: 'en' }
const swedish: Language = { name: 'Swedish', qmk: 'swedish', zmk: 'se', tag: 'sv' }

describe('QMK Keycode', () => {
  test('locale substitution', () => {
    // Basic letters and digits route through the locale table (non-US layouts remap them).
    expect(qmkKeycode('a', swedish)).toBe('SE_A')
    // Accented characters the locale defines.
    expect(qmkKeycode('ä', swedish)).toBe('SE_ADIA')
    // Special keys aren't in the locale table — they fall through to the generic mapping.
    expect(qmkKeycode('enter', swedish)).toBe('KC_ENTER')
  })

  test('No locale maps correctly', () => {
    expect(qmkKeycode('a')).toBe('KC_A')
    expect(qmkKeycode('a', english)).toBe('KC_A')
    // Raw codes pass through untouched.
    expect(qmkKeycode('KC_VOLU')).toBe('KC_VOLU')
    // A character that can't be represented without a locale falls back to a blank key.
    expect(qmkKeycode('ä', english)).toBe('KC_SPACE')
  })
})

/** Minimal geometry with three matrix keys on the right half. */
function geoWith(...letters: string[]): FullGeometry {
  const keys = letters.map((letter) => ({
    type: 'mx-better',
    cluster: 'fingers',
    position: { history: [] },
    aspect: 1,
    keycap: { profile: 'xda', row: 1, letter },
  }))
  return { right: { c: { keys } } } as unknown as FullGeometry
}

describe('Unmappable keys', () => {
  test('Flags characters with no representation', () => {
    const geo = geoWith('a', 'ä', 'enter')
    expect(qmkUnmappable(geo, english)).toEqual(['ä'])
    expect(qmkUnmappable(geo, swedish)).toEqual([])
  })

  test('Returns distinct letters', () => {
    const geo = geoWith('ä', 'ä', 'a')
    expect(qmkUnmappable(geo, english)).toEqual(['ä'])
  })
})

/** Geometry whose named halves each hold one Skree Split-Ball with the given sensor. */
function splitBallOn(sides: ('left' | 'right')[], sensor = 'QMK'): FullGeometry {
  const half = () => ({ c: { keys: [{ type: 'trackball-splitball', variant: { sensor }, cluster: 'thumbs', position: { history: [] }, aspect: 1 }] } })
  return Object.fromEntries((['left', 'right'] as const).map(s => [s, sides.includes(s) ? half() : { c: { keys: [] } }])) as unknown as FullGeometry
}

const options = { folderName: 'test' } as QMKOptions

describe('Split-Ball firmware', () => {
  test('A QMK Split-Ball turns on the PMW3389 and reads it on its own half', () => {
    const geo = splitBallOn(['right'])
    const rules = generateRulesMK(geo).split('\n')
    expect(rules).toContain('POINTING_DEVICE_ENABLE = yes')
    expect(rules).toContain('POINTING_DEVICE_DRIVER = pmw3389')
    const config = generateConfigH(geo, options).split('\n')
    expect(config).toContain('#define SPLIT_POINTING_ENABLE')
    expect(config).toContain('#define POINTING_DEVICE_RIGHT')
  })

  test('Balls on both halves combine into one pointer', () => {
    const config = generateConfigH(splitBallOn(['left', 'right']), options).split('\n')
    expect(config).toContain('#define POINTING_DEVICE_COMBINED')
  })

  test('A Split-Ball built for other firmware gets no QMK driver', () => {
    expect(generateRulesMK(splitBallOn(['right'], 'ZMK'))).not.toContain('POINTING_DEVICE')
  })
})
