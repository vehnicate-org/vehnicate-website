// The doors you can open and close: every shop front (a rolling shutter), the front door of every
// house facing a street (a hinged door), your home's door and your garage's shutter.
//
// Each is an opening cut in its building's wall (StructureLayer leaves the hole), a small lit room
// behind it you can see into, and the shutter or door itself, animated (Doors3D). Where a door
// is, is worked out from the building alone, so the 3D layers and the game always agree.
//
// Wall space: u along the wall's window row (from win.ax, along win.ux/uz), y up from win.y0,
// out along the wall's normal (win.uz, -win.ux).

// the shop front's opening under its signboard (as StructureLayer.addShops lays it out)
export function shopOpening(win, unit) {
  const big = unit.size || 0
  const top = big ? Math.min(win.floorH, 4.2) : Math.min(win.floorH, 3.4)
  const boardH = big === 2 ? 1.25 : big === 1 ? 0.95 : 0.75
  return { u0: unit.u0 + 0.05, u1: unit.u1 - 0.05, y0: 0, y1: top - boardH - 0.2 }
}

// does this wall face a street (as StructureLayer.addDetails decides it)
export function wallOnStreet(win, world) {
  const nx = win.uz
  const nz = -win.ux
  const mx = win.ax + win.ux * win.len / 2
  const mz = win.az + win.uz * win.len / 2
  return Boolean(world.isOnRoad(mx + nx * 6, mz + nz * 6, 1.5) || world.isOnRoad(mx + nx * 12, mz + nz * 12, 1.5))
}

// the front door of a house (a wall onto a street, no shops in it, six floors or fewer), in
// its middle bay: { uc, hw, h } or null
export function houseDoor(win, street) {
  if (win.shop || !street || win.floors > 6 || win.y0 > 0.5) return null
  const bays = Math.max(1, Math.floor((win.len - 1.2) / 3))
  const spacing = win.len / bays
  return { uc: (Math.floor(bays / 2) + 0.5) * spacing, hw: 0.55, h: Math.min(2.15, win.floorH - 0.5) }
}

// Is (door) - your home's or garage's, from World.doorOf - on this wall? -> its u along it
function doorOnWall(win, door) {
  if (!door || Math.abs(win.ux * door.ux + win.uz * door.uz) < 0.99) return null
  const nx = win.uz
  const nz = -win.ux
  if (Math.abs((door.x - win.ax) * nx + (door.z - win.az) * nz) > 0.3) return null
  const u = (door.x - win.ax) * win.ux + (door.z - win.az) * win.uz
  return u > 0 && u < win.len ? u : null
}

// Every door of a building: [{ id, fi, kind: 'shop' | 'house' | 'home' | 'garage', u0, u1, y0, y1,
// win, unit? }]. Cached on the building; your home and garage change it (world.doorRev).
export function buildingDoors(b, world) {
  const rev = world.doorRev || 0
  if (b.doors && b.doorsRev === rev) return b.doors
  const out = []
  const home = world.homeItem?.building === b.id ? world.homeItem : null
  const garage = world.garageItem?.building === b.id ? world.garageItem : null
  b.faces.forEach((face, fi) => {
    const win = face.win
    if (!win || win.y0 > 0.5) return
    if (win.shop) {
      win.shop.units.forEach((unit, k) => {
        if (unit.u1 - unit.u0 < 1.2) return
        const o = shopOpening(win, unit)
        out.push({ id: `${b.id}:${fi}:${k}`, fi, kind: 'shop', ...o, win, unit, startOpen: unit.open })
      })
      return
    }
    const gu = doorOnWall(win, garage)
    if (gu !== null) {
      out.push({ id: `${b.id}:${fi}:garage`, fi, kind: 'garage', u0: gu - 1.4, u1: gu + 1.4, y0: 0, y1: 2.55, win })
      return
    }
    const hu = doorOnWall(win, home)
    if (hu !== null) {
      out.push({ id: `${b.id}:${fi}:home`, fi, kind: 'home', u0: hu - 0.55, u1: hu + 0.55, y0: 0, y1: 2.15, win })
      return
    }
    if (home || garage) return // (one door per house: the one that is yours)
    const d = houseDoor(win, b.height < 40 && wallOnStreet(win, world))
    if (d) out.push({ id: `${b.id}:${fi}:door`, fi, kind: 'house', u0: d.uc - d.hw, u1: d.uc + d.hw, y0: 0.15, y1: d.h, win })
  })
  // the opening's middle and its frame of reference, for the 3D layer and the game
  out.forEach((d) => {
    const w = d.win
    const um = (d.u0 + d.u1) / 2
    d.nx = w.uz
    d.nz = -w.ux
    d.ux = w.ux
    d.uz = w.uz
    d.x = w.ax + w.ux * um
    d.z = w.az + w.uz * um
    d.y = w.y0
    d.building = b
  })
  b.doors = out
  b.doorsRev = rev
  return out
}

// open (0 shut .. 1 open) and where it is heading, per door id
export function doorState(world, door) {
  world.doorStates ||= new Map()
  let s = world.doorStates.get(door.id)
  if (!s) {
    // shops that are trading stand open; everything else is shut until you open it
    const open = door.kind === 'shop' && door.startOpen ? 1 : 0
    s = { open, want: open }
    world.doorStates.set(door.id, s)
  }
  return s
}

// The door in front of someone standing at (x, z): within reach of the opening and on its
// outside. -> the door or null
export function doorNear(world, x, z, reach = 2.4) {
  let best = null
  let bestD = reach
  world.grid.building.query(x, z, 30).forEach((b) => {
    if (b.dead || !b.faces) return
    buildingDoors(b, world).forEach((d) => {
      const along = (x - d.win.ax) * d.ux + (z - d.win.az) * d.uz
      const out = (x - d.win.ax) * d.nx + (z - d.win.az) * d.nz
      if (along < d.u0 - 0.5 || along > d.u1 + 0.5 || out < -0.2 || out > reach) return
      const dist = Math.max(0, out) + Math.max(0, d.u0 - along, along - d.u1) * 0.5
      if (dist < bestD) { bestD = dist; best = d }
    })
  })
  return best
}

// moves every door that is opening or closing on; -> list of doors that just started moving
export function stepDoors(world, dt) {
  world.doorStates?.forEach((s) => {
    if (s.open === s.want) return
    const rate = s.rate || 1.2
    s.open = s.want > s.open ? Math.min(s.want, s.open + rate * dt) : Math.max(s.want, s.open - rate * dt)
  })
}

export function toggleDoor(world, door) {
  const s = doorState(world, door)
  s.want = s.want > 0.5 ? 0 : 1
  s.rate = door.kind === 'house' || door.kind === 'home' ? 1.6 : 0.8 // a door swings; a shutter rolls
  return s.want > 0.5
}

// how deep the building is behind the door (along -n from the opening's middle)
export function doorDepth(door, want) {
  const ring = door.building.ring
  if (!ring?.length) return want
  const ox = door.x
  const oz = door.z
  const dx = -door.nx
  const dz = -door.nz
  let best = want
  for (let i = 0; i < ring.length; i += 1) {
    const p = ring[i]
    const q = ring[(i + 1) % ring.length]
    const ex = q.x - p.x
    const ez = q.z - p.z
    const den = dx * ez - dz * ex
    if (Math.abs(den) < 1e-9) continue
    const t = ((p.x - ox) * ez - (p.z - oz) * ex) / den
    const s = ((p.x - ox) * dz - (p.z - oz) * dx) / den
    if (t > 0.3 && s >= 0 && s <= 1) best = Math.min(best, t)
  }
  return Math.max(1.2, best - 0.25)
}
