import test from 'node:test'
import assert from 'node:assert/strict'
import { buildNetwork, freeRects, layoutScene, SCENES } from '../src/components/welcomeAnimation.js'

test('the network has nodes inside the screen and connections between them', () => {
  const { nodes, edges } = buildNetwork(1440, 800)
  assert.ok(nodes.length >= 40)
  assert.ok(nodes.every(n => n.bx > 0 && n.bx < 1440 && n.by > 0 && n.by < 800))
  assert.ok(edges.length >= nodes.length && edges.every(([a, b]) => a !== b && nodes[a] && nodes[b]))
})

test('free rectangles: the sides of the card on a wide screen, above and below it on a phone, none when nothing fits', () => {
  const wide = freeRects(1845, 890, { left: 703, right: 1142, top: 268, bottom: 621 })
  assert.deepEqual(wide.map(r => r.name), ['left', 'right'])
  const phone = freeRects(390, 800, { left: 16, right: 374, top: 233, bottom: 567 })
  assert.deepEqual(phone.map(r => r.name).sort(), ['bottom', 'top'])
  assert.deepEqual(freeRects(500, 400, { left: 20, right: 480, top: 20, bottom: 380 }), [])
})

test('a scene fits in its rectangle and the cards do not overlap', () => {
  const rect = { x: 20, y: 20, w: 400, h: 600 }
  for (const def of SCENES) {
    const cards = layoutScene(def, rect)
    assert.equal(cards.length, def.length)
    for (const c of cards) {
      assert.ok(c.x - c.w / 2 >= rect.x - 1 && c.x + c.w / 2 <= rect.x + rect.w + 1, `card ${c.value} inside in x`)
      assert.ok(c.y - c.h / 2 >= rect.y - 1 && c.y + c.h / 2 <= rect.y + rect.h + 1, `card ${c.value} inside in y`)
    }
    for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
      const a = cards[i], b = cards[j]
      assert.ok(Math.abs(a.x - b.x) >= a.w || Math.abs(a.y - b.y) >= a.h, `${a.value} and ${b.value} do not overlap`)
    }
    assert.ok(cards.every(c => c.parent < c.i), 'a parent comes before its children')
  }
})
