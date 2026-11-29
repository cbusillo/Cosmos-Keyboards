import type { SolvedHand } from '$lib/hand'
import { ballCenterUnderThumb, spreadAngles, type ThumbKeyReach, thumbKeyReach, type ThumbRest, thumbRest, type ThumbRestOptions } from '$lib/thumbfit'
import type { Cuttleform, CuttleKey } from '$lib/worker/config'
import { type CosmosCluster, type CosmosKey, type CosmosKeyboard, cosmosKeyPosition, mirrorCluster, nthKey, nthPartType, sortClusters, toPosRotation } from '$lib/worker/config.cosmos'
import Trsf from '$lib/worker/modeling/transformation'
import { partBottom } from '$lib/geometry/socketsParts'
import { keyPosition, keyPositionTop } from '$lib/worker/modeling/transformation-ext'
import { Matrix4, Vector3 } from 'three'
import { type HandSide, transformationCenter } from './viewer3dHelpers'

/** Trackball parts, and how far each part's origin sits above its ball's center (see simpleparts.ts). */
const BALL_CENTER_BELOW_ORIGIN: Record<string, number> = { 'trackball': 4, 'trackball-splitball': 0 }
const isTrackballType = (type: string | undefined) => !!type && type in BALL_CENTER_BELOW_ORIGIN

export interface ThumbFit {
  rest: ThumbRest
  /** Where the ball's center should go, in world coordinates. */
  target: Vector3
  /**
   * How far the ball's housing at the target reaches below the finger keys' lowest part, in mm (0 if it
   * doesn't). The case floor sits under the lowest part, so this is roughly how much taller the ball
   * makes the case. The target stays where the thumb rests; this is for the person to weigh.
   */
  addsHeight: number
  /** Where the ball's center is now, in world coordinates. */
  current: Vector3
  diameter: number
  /** Each thumb key, ordered around the ball. */
  keys: ThumbKey[]
}

export interface ThumbKey extends ThumbKeyReach {
  /** Center of the keycap's top, in world coordinates. */
  top: Vector3
  /** The key's origin (where its switch sits), in world coordinates. */
  origin: Vector3
  /**
   * Sideways gap from the ball's widest point to the keycap's nearest edge, in mm, measured across the
   * direction the thumb presses (roughly; caps are treated as round).
   */
  gapToBall: number
}

/** Half the width of a 1u keycap, in mm. */
const HALF_KEYCAP = 9
/** Width of a key's footprint, the larger of its keycap and switch socket with margin, in mm. */
const KEY_FOOTPRINT = 19
/** Space between neighboring thumb keys' footprints, in mm. */
const KEY_CLEARANCE = 1

const isTrackball = (k: CuttleKey) => isTrackballType(k.type)

/** Center of a trackball key, in the config's frame (a split's left half is mirrored into the right's). */
function ballCenter(c: Cuttleform, k: CuttleKey) {
  return keyPosition(c, k, false).pretranslated(0, 0, -BALL_CENTER_BELOW_ORIGIN[k.type]).origin()
}

/** Lowest point of a key's part (switch and socket, or the trackball's housing), in the config's frame. */
function lowestPoint(c: Cuttleform, k: CuttleKey) {
  const t = keyPosition(c, k, false)
  return Math.min(...partBottom(k).flat().map((p) => t.pretranslated(p).origin().z))
}

/** Set the pose of the n^th key (or its column or cluster) from a matrix in the config's frame. */
export function setPose(proto: CosmosKeyboard, n: number, mode: 'key' | 'column' | 'cluster', obj: Matrix4) {
  const oldPosition = transformationCenter(n, proto, mode, true)
  obj.premultiply(oldPosition.evaluate({ flat: false }, new Trsf()).Matrix4().invert())
  const { position, rotation } = toPosRotation(obj)
  const { key, column, cluster } = nthKey(proto, n)
  const update = (k: CosmosKey | CosmosCluster) => {
    k.position = position
    k.rotation = rotation
  }
  if (mode == 'key') update(key)
  if (mode == 'column') update(column)
  if (mode == 'cluster') update(cluster)
}

const mirror = (v: Vector3, side: HandSide, isUnibody: boolean) => side == 'left' && !isUnibody ? v.setX(-v.x) : v

/**
 * Pose a hand's thumb at rest and find where that side's trackball should go.
 * Returns undefined if the side has no trackball, or more than one.
 */
/** Where a side's one trackball and its cluster's keys are, in world coordinates; undefined unless there is exactly one ball. */
export function thumbGeometry(conf: Cuttleform, side: HandSide, isUnibody: boolean) {
  const balls = conf.keys.filter(isTrackball)
  if (balls.length != 1) return undefined
  const ball = balls[0]
  // The Split-Ball only takes a 34 mm ball; the plain trackball names its size.
  const diameter = parseFloat((ball as any).variant?.size) || 34
  const current = mirror(ballCenter(conf, ball), side, isUnibody)
  const keys = conf.keys
    .filter((k) => k.cluster == ball.cluster && 'keycap' in k && !isTrackball(k))
    .map((k) => {
      const trsf = keyPositionTop(conf, k, false)
      const top = mirror(trsf.origin(), side, isUnibody)
      const up = mirror(trsf.pretranslated(0, 0, 1).origin(), side, isUnibody).sub(top).normalize()
      const origin = mirror(keyPosition(conf, k, false).origin(), side, isUnibody)
      return { top, up, origin }
    })
  return { ball, diameter, current, keys }
}

export function fitThumb(hand: SolvedHand, conf: Cuttleform, side: HandSide, isUnibody: boolean, opts: ThumbRestOptions): ThumbFit | undefined {
  const rest = thumbRest(hand, opts)
  const geo = thumbGeometry(conf, side, isUnibody)
  if (!geo) return undefined
  const { ball, diameter, current } = geo
  const keys = geo.keys.map(({ top, up, origin }) => {
    const reach = thumbKeyReach(hand, opts, top, up)
    const fromAxis = new Vector3().subVectors(top, current)
    fromAxis.addScaledVector(rest.press, -fromAxis.dot(rest.press))
    return { ...reach, top, origin, gapToBall: fromAxis.length() - diameter / 2 - HALF_KEYCAP }
  })
  const around = (v: Vector3) => Math.atan2(v.y - current.y, (v.x - current.x) * (side == 'left' ? -1 : 1))
  keys.sort((a, b) => around(a.top) - around(b.top))
  const target = ballCenterUnderThumb(rest, diameter)
  const lowestFinger = Math.min(...conf.keys.filter((k) => k.cluster != ball.cluster).map((k) => lowestPoint(conf, k)))
  const ballLowestAtTarget = lowestPoint(conf, ball) + target.z - current.z
  const addsHeight = Math.max(0, lowestFinger - ballLowestAtTarget)
  return { rest: thumbRest(hand, opts), target, addsHeight, current, diameter, keys }
}

/**
 * Give the left half its own thumb cluster, copied from the right, if it only mirrors the right.
 * Each hand's thumb rests in its own place, so the two balls can't share one cluster.
 */
export function separateLeftThumbs(proto: CosmosKeyboard) {
  if (proto.unibody || proto.clusters.some((c) => c.side == 'left' && c.name == 'thumbs')) return
  const right = proto.clusters.find((c) => c.side == 'right' && c.name == 'thumbs')
  if (!right) return
  proto.clusters.push(mirrorCluster(right, proto))
  sortClusters(proto.clusters)
}

/** Index (as nthKey counts) of the one trackball on a side of the config, if there is exactly one. */
export function trackballIndex(proto: CosmosKeyboard, side: HandSide): number | undefined {
  const found: number[] = []
  let i = 0
  for (const cluster of proto.clusters) {
    for (const column of cluster.clusters) {
      for (const _ of column.keys) {
        if (cluster.side == side && isTrackballType(nthPartType(proto, i, 'key'))) found.push(i)
        i++
      }
    }
  }
  return found.length == 1 ? found[0] : undefined
}

/** The pose of the cluster holding the n^th key, shifted by `delta`, as the viewer's move tool reports it. */
export function shiftedClusterMatrix(proto: CosmosKeyboard, index: number, delta: Vector3) {
  const m = transformationCenter(index, proto, 'cluster').evaluate({ flat: false }).Matrix4()
  return new Matrix4().makeTranslation(delta.x, delta.y, delta.z).multiply(m)
}

/**
 * The move from the current ball center to the target, in the frame cosmosKeyPosition uses.
 * That frame matches the hands' world frame on both halves: unlike the Cuttleform keys read in
 * fitThumb, the left half's Cosmos clusters are not mirrored.
 */
export function configDelta(fit: ThumbFit) {
  return new Vector3().subVectors(fit.target, fit.current)
}

export interface ArrangeOptions {
  /** Gap from the ball's widest point to each keycap's nearest edge, measured level, in mm. */
  gap: number
  /** Key tops sit this far below the top of the ball, in mm. */
  drop: number
  /** Each key leans toward the ball by this much, in degrees. */
  tilt: number
  /** Turns the whole group of buttons around the ball, in degrees. */
  turn: number
  /**
   * Where each button goes around the ball, in degrees measured level: 0 points toward the pinky side, 90 away
   * from the wrist (toward the fingers). Mirrored on the left half. Buttons keep their order around the ball.
   * Leave out to keep each button's current direction.
   */
  directions?: number[]
}

/**
 * The ball's cup is about 4 mm wider than the ball (see socketsParts.ts) and sits level with the key
 * sockets, so a 6 mm gap leaves the sockets clear of it.
 */
export const DEFAULT_ARRANGE: ArrangeOptions = { gap: 6, drop: 2, tilt: 25, turn: 0 }

/** World position of the n^th proto key's origin, as cosmosKeyPosition places it. */
function protoKeyMatrix(proto: CosmosKeyboard, n: number) {
  const { key, column, cluster } = nthKey(proto, n)
  return cosmosKeyPosition(key, column, cluster, proto).evaluate({ flat: false }).Matrix4()
}

/**
 * New poses for one side's thumb keys: each keeps its direction around the ball, moves in to
 * `gap` from the ball, sits level `drop` below the ball's top, and leans `tilt` toward the ball,
 * so the thumb rolls off the ball down onto a key. Heights are measured straight up from the desk.
 * Returns proto key indices with matrices for setPose(…, 'key', …).
 */
export function arrangeThumbKeys(proto: CosmosKeyboard, side: HandSide, fit: ThumbFit, opts: ArrangeOptions) {
  const ballIndex = trackballIndex(proto, side)
  if (ballIndex === undefined) return []
  // cosmosKeyPosition and the hands share axes but may differ by a translation; the ball's center anchors it.
  const ballType = nthPartType(proto, ballIndex, 'key')
  const ballCenterProto = new Vector3(0, 0, -BALL_CENTER_BELOW_ORIGIN[ballType]).applyMatrix4(protoKeyMatrix(proto, ballIndex))
  const toProto = new Vector3().subVectors(ballCenterProto, fit.current)
  const indices: number[] = []
  let i = 0
  for (const cluster of proto.clusters) {
    for (const column of cluster.clusters) {
      for (const _ of column.keys) {
        if (cluster.side == side && cluster.name == 'thumbs' && i != ballIndex && !isTrackballType(nthPartType(proto, i, 'key'))) indices.push(i)
        i++
      }
    }
  }
  const up = new Vector3(0, 0, 1)
  const radius = fit.diameter / 2 + opts.gap + HALF_KEYCAP
  const height = fit.current.z + fit.diameter / 2 - opts.drop

  // Directions around the ball, measured level. Chosen directions use fixed axes, mirrored on the left.
  const level = (p: Vector3) => new Vector3(p.x - fit.current.x, p.y - fit.current.y, 0)
  const u = opts.directions ? new Vector3(side == 'left' ? -1 : 1, 0, 0) : level(fit.keys[0]?.top ?? fit.rest.pad)
  if (u.lengthSq() < 1e-6) u.set(1, 0, 0)
  u.normalize()
  const v = opts.directions ? new Vector3(0, 1, 0) : new Vector3().crossVectors(up, u)
  const angleOf = (p: Vector3) => {
    const d = level(p)
    return Math.atan2(d.dot(v), d.dot(u))
  }

  const keys = indices.flatMap((index) => {
    const m = protoKeyMatrix(proto, index)
    // Match the proto key with the analyzed key at the same place, in world space.
    const origin = new Vector3().setFromMatrixPosition(m).sub(toProto)
    const key = fit.keys.reduce((best, k) => (k.origin.distanceTo(origin) < best.origin.distanceTo(origin) ? k : best), fit.keys[0])
    return key ? [{ index, m, key, angle: angleOf(key.top) }] : []
  })
  if (opts.directions) {
    if (opts.directions.length != keys.length) throw new Error(`Need ${keys.length} button directions, got ${opts.directions.length}`)
    // Keep the buttons' order around the ball: the k-th button by current angle takes the k-th chosen direction.
    const wanted = [...opts.directions].sort((a, b) => a - b).map((d) => (d * Math.PI) / 180)
    keys.sort((a, b) => a.angle - b.angle).forEach((k, i) => (k.angle = wanted[i]))
  } else {
    // Neighbors fan out from the ball, so their inner corners are closest: space them for that edge.
    const innerRadius = radius - KEY_FOOTPRINT / 2
    spreadAngles(keys, 2 * Math.asin(Math.min(1, (KEY_FOOTPRINT + KEY_CLEARANCE) / (2 * innerRadius))))
  }

  const tilt = (opts.tilt * Math.PI) / 180
  return keys.map(({ index, m, key, angle: spread }) => {
    // The left hand is a mirror image, so the same turn goes the other way around its ball.
    const angle = spread + ((side == 'left' && !opts.directions ? -1 : 1) * opts.turn * Math.PI) / 180
    const out = u.clone().multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle))
    const targetTop = fit.current.clone().addScaledVector(out, radius).setZ(height)

    // Lean the key's top toward the ball, with its rows running out from the ball so neighbors meet edge to edge.
    const current = new Matrix4().extractRotation(m)
    const z = up.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(out, -Math.sin(tilt))
    const y = out.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(up, Math.sin(tilt))
    const x = new Vector3().crossVectors(y, z)
    if (current.determinant() < 0) x.negate()
    const turn = new Matrix4().makeBasis(x, y, z).multiply(current.clone().transpose())

    const topProto = key.top.clone().add(toProto)
    const targetProto = targetTop.clone().add(toProto)
    const move = new Matrix4().makeTranslation(targetProto.x, targetProto.y, targetProto.z)
      .multiply(turn)
      .multiply(new Matrix4().makeTranslation(-topProto.x, -topProto.y, -topProto.z))
    return { index, matrix: move.multiply(m) }
  })
}
