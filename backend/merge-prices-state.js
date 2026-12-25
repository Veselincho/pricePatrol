// Semantic 3-way merge for data/prices.json, used by the workflow when a
// rebase conflicts (e.g. the extension saved a product while a price-check
// run was in progress). Snapshots and targets are unioned by id; deletions
// relative to the common ancestor are respected; when both sides changed
// the same record, the one with the later updatedAt/capturedAt wins.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

function indexById(items) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.id) map.set(item.id, item);
  }
  return map;
}

function mergeRecords(baseItems, remoteItems, localItems, timeField) {
  const base = indexById(baseItems);
  const remote = indexById(remoteItems);
  const local = indexById(localItems);
  const ids = new Set([...remote.keys(), ...local.keys()]);
  const merged = new Map();

  for (const id of ids) {
    const inBase = base.has(id);
    // Deleted on one side relative to the ancestor -> respect the deletion.
    if (inBase && (!remote.has(id) || !local.has(id))) continue;
    const remoteItem = remote.get(id);
    const localItem = local.get(id);
    if (!remoteItem) { merged.set(id, localItem); continue; }
    if (!localItem) { merged.set(id, remoteItem); continue; }
    merged.set(
      id,
      String(localItem[timeField] ?? "") >= String(remoteItem[timeField] ?? "") ? localItem : remoteItem,
    );
  }
  return merged;
}

export function mergePriceStates(baseState, remoteState, localState) {
  const baseTargets = indexById(baseState?.watchTargets);
  const remoteTargets = indexById(remoteState?.watchTargets);
  const localTargets = indexById(localState?.watchTargets);

  const watchTargets = mergeRecords(
    baseState?.watchTargets,
    remoteState?.watchTargets,
    localState?.watchTargets,
    "updatedAt",
  );

  // Targets deleted on either side: also drop snapshots created by the
  // other side for them during this run (they are not in the ancestor yet).
  const deletedTargetIds = new Set();
  const deletedTargetUrls = new Set();
  for (const [id, baseTarget] of baseTargets) {
    if (!remoteTargets.has(id)) { deletedTargetIds.add(id); deletedTargetUrls.add(baseTarget.productUrl); }
    if (!localTargets.has(id)) { deletedTargetIds.add(id); deletedTargetUrls.add(baseTarget.productUrl); }
  }

  const baseSnapshots = indexById(baseState?.snapshots);
  const mergedSnapshots = mergeRecords(
    baseState?.snapshots,
    remoteState?.snapshots,
    localState?.snapshots,
    "capturedAt",
  );
  for (const [id, snapshot] of mergedSnapshots) {
    if (baseSnapshots.has(id)) continue;
    if (deletedTargetIds.has(snapshot.watchTargetId) || deletedTargetUrls.has(snapshot.productUrl)) {
      mergedSnapshots.delete(id);
    }
  }

  return {
    watchTargets: [...watchTargets.values()],
    snapshots: [...mergedSnapshots.values()].sort((a, b) =>
      String(a.capturedAt ?? "").localeCompare(String(b.capturedAt ?? "")) || String(a.id).localeCompare(String(b.id))),
  };
}

function readStage(stage) {
  try {
    const raw = execFileSync("git", ["show", `:${stage}:data/prices.json`], { encoding: "utf8" });
    return JSON.parse(raw);
  } catch {
    return { watchTargets: [], snapshots: [] };
  }
}

if (process.argv.includes("--from-git-stages")) {
  // During a rebase conflict: :1 = ancestor, :2 = remote (new base),
  // :3 = the local commit being applied.
  const merged = mergePriceStates(readStage(1), readStage(2), readStage(3));
  fs.writeFileSync("data/prices.json", JSON.stringify(merged, null, 2) + "\n");
  console.log(`Merged prices.json: ${merged.watchTargets.length} targets, ${merged.snapshots.length} snapshots`);
}
