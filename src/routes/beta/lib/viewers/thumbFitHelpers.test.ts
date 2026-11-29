import { setPreset } from '$lib/geometry/presets'
import { DEFAULT_CM } from '../serialize'
import { fromCosmosConfig } from '$lib/worker/config.cosmos'
import { decodeConfigIdk } from '$lib/worker/config.serialize'
import { expect, mock, test } from 'bun:test'
import { syntheticHand } from '$lib/thumbfit.test'
import { ballCenterUnderThumb, DEFAULT_THUMB_REST } from '$lib/thumbfit'
import { partBottom } from '$lib/geometry/socketsParts'
import { keyPosition } from '$lib/worker/modeling/transformation-ext'
import { Matrix4, Vector3 } from 'three'
import type { ThumbFit } from './thumbFitHelpers'

// The viewer helpers reach the app's stores, which need SvelteKit's environment.
mock.module('$app/environment', () => ({ browser: false, dev: false }))
const { arrangeThumbKeys, DEFAULT_ARRANGE, fitThumb, setPose, thumbGeometry, trackballIndex } = await import('./thumbFitHelpers')

/** A right half with Cosmos's Orbyl thumb cluster: a trackball ringed by thumb keys. */
function showcaseWithBall() {
  const proto = setPreset(decodeConfigIdk(DEFAULT_CM), 'thumbs', 'orbyl', 'right')
  if (trackballIndex(proto, 'right') === undefined) throw new Error('The Orbyl preset has no trackball')
  return proto
}

/** A thumb fit whose pad presses down and 30° sideways, as a thumb beside the home row does. */
function tiltedFit(proto: ReturnType<typeof showcaseWithBall>): ThumbFit {
  const geo = thumbGeometry(fromCosmosConfig(proto).right!, 'right', false)!
  const press = new Vector3(Math.sin(Math.PI / 6), 0, -Math.cos(Math.PI / 6))
  const pad = geo.current.clone().addScaledVector(press, -geo.diameter / 2)
  const keys = geo.keys.map(({ top, origin }) => ({ top, origin, travel: 0, depth: 0, pressAngle: 0, stretch: 0, gapToBall: 0 }))
  return { rest: { joints: [], pad, press }, target: geo.current, addsHeight: 0, current: geo.current, diameter: geo.diameter, keys }
}

test('arranged thumb keys sit level just below the ball top, even when the thumb presses at an angle', () => {
  const proto = showcaseWithBall()
  const fit = tiltedFit(proto)
  const moves = arrangeThumbKeys(proto, 'right', fit, DEFAULT_ARRANGE)
  expect(moves.length).toBeGreaterThan(1)
  for (const { index, matrix } of moves) setPose(proto, index, 'key', matrix)

  const after = thumbGeometry(fromCosmosConfig(proto).right!, 'right', false)!
  const ballTop = after.current.z + after.diameter / 2
  for (const { top, up } of after.keys) {
    expect(top.z).toBeCloseTo(ballTop - DEFAULT_ARRANGE.drop, 0)
    // Each key leans toward the ball: its top faces partly back toward the ball's axis.
    const toBall = new Vector3(after.current.x - top.x, after.current.y - top.y, 0).normalize()
    expect(up.dot(toBall)).toBeCloseTo(Math.sin((DEFAULT_ARRANGE.tilt * Math.PI) / 180), 1)
  }
})

test('the ball goes where the thumb rests, and the report says how much taller its housing makes the case', () => {
  const conf = fromCosmosConfig(showcaseWithBall()).right!
  // A hand 150 mm below the keyboard puts its resting thumb pad far under the case floor.
  const fit = fitThumb(syntheticHand(new Matrix4().makeTranslation(0, 0, -150)), conf, 'right', false, DEFAULT_THUMB_REST)!
  const lowest = (k: (typeof conf.keys)[number]) => {
    const t = keyPosition(conf, k, false)
    return Math.min(...partBottom(k).flat().map((p) => t.pretranslated(p).origin().z))
  }
  const ball = conf.keys.find((k) => k.type.startsWith('trackball'))!
  const fingersLowest = Math.min(...conf.keys.filter((k) => k.cluster != ball.cluster).map(lowest))
  const ballLowestAfterMove = lowest(ball) + fit.target.z - fit.current.z
  expect(fit.target.distanceTo(ballCenterUnderThumb(fit.rest, fit.diameter))).toBeLessThan(1e-6)
  expect(fit.addsHeight).toBeCloseTo(fingersLowest - ballLowestAfterMove, 6)
})

test('chosen directions put each button there, mirrored on the left', () => {
  const directions = [20, 80, 160, 220]
  for (const side of ['right', 'left'] as const) {
    const proto = showcaseWithBall()
    if (side == 'left') {
      proto.clusters = proto.clusters.filter((c) => !(c.side == 'left' && c.name == 'thumbs'))
      const right = proto.clusters.find((c) => c.side == 'right' && c.name == 'thumbs')!
      proto.clusters.push({ ...structuredClone(right), side: 'left' })
    }
    const conf = (fromCosmosConfig(proto) as any)[side]
    const geo = thumbGeometry(conf, side, false)
    if (!geo) continue
    const fit = { ...tiltedFit(proto), current: geo.current, keys: geo.keys.map(({ top, origin }) => ({ top, origin, travel: 0, depth: 0, pressAngle: 0, stretch: 0, gapToBall: 0 })) }
    for (const { index, matrix } of arrangeThumbKeys(proto, side, fit, { ...DEFAULT_ARRANGE, directions })) setPose(proto, index, 'key', matrix)
    const after = thumbGeometry((fromCosmosConfig(proto) as any)[side], side, false)!
    const got = after.keys
      .map(({ top }) => (((Math.atan2(top.y - after.current.y, (top.x - after.current.x) * (side == 'left' ? -1 : 1)) * 180) / Math.PI + 360) % 360))
      .sort((a, b) => a - b)
    got.forEach((g, i) => expect(g).toBeCloseTo(directions[i], 0))
  }
})
