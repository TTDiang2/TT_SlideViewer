/**
 * Helpers for the stable slide key (`slide.key`) and migrating data stored
 * under legacy path-based IDs.
 */

export function stripExtension(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dot = path.lastIndexOf(".");
  return dot > slash + 1 ? path.slice(0, dot) : path;
}

/**
 * Legacy keys that may hold data for this slide. The old MIRAX backend keyed
 * annotations/views by the slide folder path (`.../slide`), while newer
 * builds used the full file path (`.../slide.mrxs`).
 */
export function legacyIdsForSlide(slide: { id: string }): string[] {
  const id = slide.id;
  if (!id) return [];
  const noExt = stripExtension(id);
  return noExt !== id ? [id, noExt] : [id];
}

export function migrateKey<T>(
  map: Record<string, T>,
  slideKey: string,
  legacyIds: string[],
  merge: (current: T | undefined, legacy: T) => T,
): { changed: boolean; value: T | undefined } {
  let changed = false;
  let value = map[slideKey];
  for (const legacy of legacyIds) {
    if (!legacy || legacy === slideKey) continue;
    if (!Object.prototype.hasOwnProperty.call(map, legacy)) continue;
    const legacyValue = map[legacy];
    delete map[legacy];
    value = merge(value, legacyValue);
    changed = true;
  }
  if (changed) map[slideKey] = value as T;
  return { changed, value };
}
