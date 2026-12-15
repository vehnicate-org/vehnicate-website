const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

// Phone held like a steering wheel: how far it is turned, from the gravity reading of the motion
// sensor (device axes), the screen orientation (degrees) and the platform. Returns -1 (full right)
// .. +1 (full left) with a small dead zone; 30 degrees of turn is full lock.
export function tiltSteering(x, y, z, orientationDeg, ios) {
  const angle = (orientationDeg * Math.PI) / 180
  // Android reports the push-back from the ground (+g up); iOS reports gravity itself (-g)
  const sign = ios ? -1 : 1
  const gx = x * sign
  const gy = y * sign
  const gz = z * sign
  // into screen axes, so portrait and landscape both work (the screen is the device turned
  // anticlockwise by the orientation angle: 90 = top of the phone to the left)
  const sx = gx * Math.cos(angle) - gy * Math.sin(angle)
  const sy = gx * Math.sin(angle) + gy * Math.cos(angle)
  // roll: positive when the left edge of the screen dips (wheel turned left)
  const roll = Math.atan2(sx, Math.hypot(sy, gz)) * (180 / Math.PI)
  const dead = 3
  const full = 30
  if (Math.abs(roll) < dead) return 0
  return clamp((Math.abs(roll) - dead) / (full - dead), 0, 1) * Math.sign(roll)
}

// The phone turned like a head turning (about the up direction, whatever angle it is held at):
// degrees per second, positive turning you left: the right edge of the phone going away from you and
// the left edge coming towards you turns you left, the opposite turns you right (checked on a phone). From the gyroscope's rotation rate (alpha about the
// screen's normal, beta about its x axis, gamma about its y axis) and the gravity reading, which
// says where up is. Below a few degrees a second it's the hand's drift, not a turn.
export function headTurnRate(rate, x, y, z, ios) {
  if (!rate) return 0
  const sign = ios ? -1 : 1
  const ux = x * sign
  const uy = y * sign
  const uz = z * sign
  const n = Math.hypot(ux, uy, uz)
  if (n < 4) return 0 // (being shaken about, not held)
  const turn = ((rate.beta || 0) * ux + (rate.gamma || 0) * uy + (rate.alpha || 0) * uz) / n
  return Math.abs(turn) < 8 ? 0 : -turn
}
