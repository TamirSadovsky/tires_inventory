export function priorForOurId(scans, ourId) {
  const id = String(ourId || "").trim()
  if (!id) return []
  return (scans || []).filter((item) => String(item.ourId || "").trim() === id)
}

export function priorQuantity(scans) {
  return (scans || []).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)
}

export function groupSavedScans(scans) {
  const groups = []
  const index = new Map()
  for (const scan of scans || []) {
    const ourId = String(scan.ourId || "").trim()
    const key = ourId || `manual:${scan.manufacturerName || ""}|${scan.size || ""}|${scan.degem || ""}`
    const existing = index.get(key)
    if (existing) {
      existing.quantity += Number(scan.quantity) || 0
      existing.times += 1
      continue
    }
    const group = {
      key,
      ourId,
      manufacturerName: scan.manufacturerName || "",
      degem: scan.degem || "",
      size: scan.size || "",
      description: scanDescription(scan),
      quantity: Number(scan.quantity) || 0,
      times: 1,
      createdAt: scan.createdAt,
    }
    index.set(key, group)
    groups.push(group)
  }
  return groups
}

export function savedScanMatches(group, query) {
  const needle = String(query || "").trim().toLowerCase()
  if (!needle) return true
  return [group.manufacturerName, group.size, group.degem, group.description, group.ourId]
    .join(" ")
    .toLowerCase()
    .includes(needle)
}

export function scanDescription(scan) {
  const description = String(scan?.description || "").trim()
  if (description) return description
  return [scan?.size, scan?.degem].filter(Boolean).join(" ")
}

export function sortSavedScans(groups, sortBy) {
  const copy = [...(groups || [])]
  if (sortBy === "manufacturer") {
    copy.sort((a, b) =>
      String(a.manufacturerName || "").localeCompare(String(b.manufacturerName || ""), "he")
      || scanDescription(a).localeCompare(scanDescription(b), "he"),
    )
  } else if (sortBy === "description") {
    copy.sort((a, b) => scanDescription(a).localeCompare(scanDescription(b), "he"))
  }
  return copy
}
