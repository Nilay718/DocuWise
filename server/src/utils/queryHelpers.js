/**
 * Parse a comma-separated fileType query parameter into a MongoDB filter condition.
 */
export const buildFileTypeFilter = (fileType) => {
  if (!fileType) return undefined;
  const rawTypes = String(fileType)
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  const expanded = [];
  for (const t of rawTypes) {
    if (t === 'image' || t === 'images') {
      for (const imgExt of ['jpg', 'jpeg', 'png']) {
        if (!expanded.includes(imgExt)) expanded.push(imgExt);
      }
    } else if (!expanded.includes(t)) {
      expanded.push(t);
    }
  }

  if (expanded.length > 1) {
    return { $in: expanded };
  }
  if (expanded.length === 1) {
    return expanded[0];
  }
  return undefined;
};
