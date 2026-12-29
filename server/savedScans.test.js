import assert from "node:assert/strict"
import test from "node:test"
import { groupSavedScans, priorForOurId, priorQuantity, savedScanMatches, sortSavedScans } from "../shared/savedScans.js"
import { saveInventory } from "./count.js"
import { createSqliteStore } from "./db.js"
import { createGateway } from "./gateway.js"

test("a repeated our id is found in the saved scan list", () => {
  const scans = [
    { ourId: "612746", quantity: 4 },
    { ourId: "1803060", quantity: 2 },
    { ourId: "612746", quantity: 1 },
  ]
  const prior = priorForOurId(scans, "612746")
  assert.equal(prior.length, 2)
  assert.equal(priorQuantity(prior), 5)
  assert.deepEqual(priorForOurId(scans, ""), [])
})

test("fifty tire types stay one row per type and can be searched", () => {
  const scans = Array.from({ length: 50 }, (_, index) => ({
    ourId: String(1000 + index),
    manufacturerName: index === 7 ? "DUNLOP" : "CONTINENTAL",
    size: index === 7 ? "225/45ZR17" : "205/55R16",
    degem: index === 7 ? "SPORT MAXX RT2" : "EcoContact 6",
    quantity: 2,
    createdAt: "2026-12-29T12:00:00.000Z",
  }))
  scans.unshift({
    ourId: "1007",
    manufacturerName: "DUNLOP",
    size: "225/45ZR17",
    degem: "SPORT MAXX RT2",
    quantity: 3,
    createdAt: "2026-12-29T12:05:00.000Z",
  })
  const groups = groupSavedScans(scans)
  assert.equal(groups.length, 50)
  assert.equal(groups[0].quantity, 5)
  assert.equal(groups[0].times, 2)
  assert.equal(groups.filter((item) => savedScanMatches(item, "dunlop")).length, 1)
  assert.equal(sortSavedScans(groups, "manufacturer")[0].manufacturerName, "CONTINENTAL")
  assert.equal(sortSavedScans(groups, "description")[0].description, "205/55R16 EcoContact 6")
})

test("saving a count records the scan and a new count clears only that list", async () => {
  delete process.env.SQL_SERVER
  const store = createSqliteStore(":memory:")
  const gateway = createGateway(store)
  const created = await gateway.addManufacturer("DUNLOP")
  const manual = {
    manufacturerId: created.id,
    manufacturerName: created.name,
    size: "225/45ZR17",
    model: "SPORT MAXX RT2",
    loadCode: "94Y",
    loadVersion: "XL",
    ourId: "612746",
  }

  const saved = await saveInventory({
    kind: "count",
    manual,
    warehouseId: 1,
    quantity: 4,
    clientId: 7,
    gateway,
  })
  assert.equal(saved.savedScan.ourId, "612746")
  assert.equal(saved.savedScan.quantity, 4)

  await saveInventory({
    kind: "in",
    manual,
    warehouseId: 1,
    quantity: 2,
    clientId: 7,
    gateway,
  })

  const counted = gateway.listSavedScans({ clientId: 7, kind: "count", warehouseId: 1 })
  assert.equal(counted.length, 1)
  assert.equal(counted[0].manufacturerName, "DUNLOP")
  assert.equal(counted[0].size, "225/45ZR17")
  assert.equal(counted[0].description, "225/45ZR17 94Y SPORT MAXX RT2 XL")

  gateway.clearSavedScans({ clientId: 7, kind: "count" })
  assert.equal(gateway.listSavedScans({ clientId: 7, kind: "count", warehouseId: 1 }).length, 0)
  assert.equal(gateway.listSavedScans({ clientId: 7, kind: "in", warehouseId: 1 }).length, 1)
})
