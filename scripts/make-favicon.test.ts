import { readFileSync } from 'node:fs'
import { packIco } from './make-favicon.mjs'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

it('packs PNGs into an ICO directory with correct sizes and offsets', () => {
  const a = Buffer.concat([PNG, Buffer.from([1, 2])])
  const b = Buffer.concat([PNG, Buffer.from([3])])
  const ico = packIco([
    { size: 16, png: a },
    { size: 32, png: b },
  ])
  expect(ico.readUInt16LE(2)).toBe(1)
  expect(ico.readUInt16LE(4)).toBe(2)
  expect(ico.readUInt8(6)).toBe(16)
  expect(ico.readUInt32LE(6 + 8)).toBe(a.length)
  expect(ico.readUInt32LE(6 + 12)).toBe(6 + 32)
  expect(ico.readUInt8(22)).toBe(32)
  expect(ico.readUInt32LE(22 + 12)).toBe(6 + 32 + a.length)
  expect(ico.subarray(6 + 32 + a.length)).toEqual(b)
})

it('the committed app/favicon.ico holds 16, 32 and 48 px PNG frames', () => {
  const ico = readFileSync(new URL('../app/favicon.ico', import.meta.url))
  expect(ico.readUInt16LE(2)).toBe(1)
  const count = ico.readUInt16LE(4)
  const sizes = Array.from({ length: count }, (_, i) =>
    ico.readUInt8(6 + 16 * i),
  )
  expect(sizes).toEqual([16, 32, 48])
  for (let i = 0; i < count; i++) {
    const offset = ico.readUInt32LE(6 + 16 * i + 12)
    expect(ico.subarray(offset, offset + 8)).toEqual(PNG)
  }
})
