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
  // into screen axes, so portrait and landscape both work
  const sx = gx * Math.cos(angle) + gy * Math.sin(angle)
  const sy = -gx * Math.sin(angle) + gy * Math.cos(angle)
  // roll: positive when the left edge of the screen dips (wheel turned left)
  const roll = Math.atan2(sx, Math.hypot(sy, gz)) * (180 / Math.PI)
  const dead = 3
  const full = 30
  if (Math.abs(roll) < dead) return 0
  return clamp((Math.abs(roll) - dead) / (full - dead), 0, 1) * Math.sign(roll)
}
