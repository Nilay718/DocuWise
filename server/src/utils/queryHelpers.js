/**
 * Parse a comma-separated fileType query parameter into a MongoDB filter condition.
 */
export const buildFileTypeFilter = (fileType) => {
  if (!fileType) return undefined;
  const types = String(fileType)
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (types.includes('image') || types.includes('images')) {
    return { $in: ['jpg', 'jpeg', 'png'] };
  }
  if (types.length > 1) {
    return { $in: types };
  }
  if (types.length === 1) {
    return types[0];
  }
  return undefined;
};
