// Offline aggregate identity audit. Inputs are complete, anonymous snapshots
// containing opaque digests only; outputs are counts and never merge proposals.
const systems = [
  { name: 'hq', field: 'hqMemberKey' },
  { name: 'shopify', field: 'shopifyCustomerKey' },
  { name: 'line', field: 'lineSubjectKey' },
  { name: 'refill', field: 'refillMemberKey' },
];
const systemNames = new Set(systems.map(system => system.name));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
const rowFields = new Set(['source', 'recordKey', ...systems.map(system => system.field)]);

function validSnapshot(snapshot) {
  if (!snapshot || snapshot.complete !== true || snapshot.errorFree !== true ||
      snapshot.anonymous !== true || !natural(snapshot.asOf) ||
      !snapshot.sourceRevisions || !Array.isArray(snapshot.records)) return false;
  return systems.every(system => text(snapshot.sourceRevisions[system.name]));
}

function validRecord(record) {
  if (!record || !systemNames.has(record.source) || !digest(record.recordKey) ||
      Object.keys(record).some(key => !rowFields.has(key))) return false;
  return systems.every(system =>
    Object.hasOwn(record, system.field) &&
    (record[system.field] === null || digest(record[system.field])));
}

function sourceStats(records, system) {
  const rows = records.filter(record => record.source === system.name);
  const counts = new Map();
  for (const record of rows) {
    const key = record[system.field];
    if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let uniqueRows = 0, duplicateRows = 0, duplicateGroups = 0;
  for (const count of counts.values()) {
    if (count === 1) uniqueRows++;
    else {
      duplicateRows += count;
      duplicateGroups++;
    }
  }
  const present = rows.filter(record => record[system.field] !== null).length;
  return {
    records: rows.length,
    present,
    missing: rows.length - present,
    uniqueRows,
    duplicateRows,
    duplicateGroups,
  };
}

function linkStats(records, from, to) {
  const groups = new Map();
  let evidenceRows = 0;
  for (const record of records) {
    const sourceKey = record[from.field], targetKey = record[to.field];
    if (sourceKey === null || targetKey === null) continue;
    evidenceRows++;
    if (!groups.has(sourceKey)) groups.set(sourceKey, { targets: new Set(), rows: 0 });
    const group = groups.get(sourceKey);
    group.targets.add(targetKey);
    group.rows++;
  }
  let consistentGroups = 0, conflictGroups = 0, conflictRows = 0;
  for (const group of groups.values()) {
    if (group.targets.size === 1) consistentGroups++;
    else {
      conflictGroups++;
      conflictRows += group.rows;
    }
  }
  return { evidenceRows, consistentGroups, conflictGroups, conflictRows };
}

function linkName(from, to) {
  return from.name + 'To' + to.name[0].toUpperCase() + to.name.slice(1);
}

export function auditIdentitySnapshot(snapshot) {
  if (!validSnapshot(snapshot)) return null;
  const seenRecords = new Set();
  for (const record of snapshot.records) {
    if (!validRecord(record)) return null;
    const scopedKey = record.source + ':' + record.recordKey;
    if (seenRecords.has(scopedKey)) return null;
    seenRecords.add(scopedKey);
  }

  const result = {
    complete: true,
    anonymous: true,
    asOf: snapshot.asOf,
    records: snapshot.records.length,
    systems: {},
    links: {},
    totalConflictGroups: 0,
  };
  for (const system of systems)
    result.systems[system.name] = sourceStats(snapshot.records, system);
  for (const from of systems) for (const to of systems) {
    if (from === to) continue;
    const stats = linkStats(snapshot.records, from, to);
    result.links[linkName(from, to)] = stats;
    result.totalConflictGroups += stats.conflictGroups;
  }
  return result;
}

