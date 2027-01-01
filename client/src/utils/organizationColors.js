export const LABEL_COLOR_OPTIONS = [
  { id: 'slate', label: 'Slate' },
  { id: 'blue', label: 'Cobalt' },
  { id: 'emerald', label: 'Sage' },
  { id: 'amber', label: 'Ochre' },
  { id: 'rose', label: 'Terracotta' },
  { id: 'violet', label: 'Plum' },
];

export const LABEL_COLOR_CLASSES = {
  slate: {
    pill: 'bg-[#EFE9DF] text-[#5E554A] border-[#1F1B16]/12 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/15',
    dot: 'bg-[#5E554A] dark:bg-[#94A3B8]',
  },
  blue: {
    pill: 'bg-[#EEF2FA] text-[#1E40AF] border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25',
    dot: 'bg-[#1E40AF] dark:bg-[#7FA4F0]',
  },
  emerald: {
    pill: 'bg-[#ECFDF3] text-[#15803D] border-[#15803D]/20 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25',
    dot: 'bg-[#15803D] dark:bg-[#5CD693]',
  },
  amber: {
    pill: 'bg-[#FEF3C7] text-[#B45309] border-[#B45309]/25 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25',
    dot: 'bg-[#B45309] dark:bg-[#F5B951]',
  },
  rose: {
    pill: 'bg-[#FEF2F2] text-[#B91C1C] border-[#B91C1C]/20 dark:bg-[#2C1619] dark:text-[#F88B8B] dark:border-[#F87171]/25',
    dot: 'bg-[#B91C1C] dark:bg-[#F88B8B]',
  },
  violet: {
    pill: 'bg-[#F3E8FF] text-[#6D28D9] border-[#6D28D9]/20 dark:bg-[#261B38] dark:text-[#C4B5FD] dark:border-[#A78BFA]/25',
    dot: 'bg-[#6D28D9] dark:bg-[#C4B5FD]',
  },
};

export const getLabelColorStyle = (color = 'slate') => (
  LABEL_COLOR_CLASSES[color] || LABEL_COLOR_CLASSES.slate
);

export const parseSearchFilterParams = (searchParams) => {
  if (!searchParams) {
    return { folder: '', tags: [], fileType: '' };
  }
  const rawFolder = (searchParams.get('folder') || '').trim();
  const folder =
    rawFolder === 'unfiled' || /^[0-9a-fA-F]{24}$/.test(rawFolder)
      ? rawFolder
      : '';
  const rawTags = (searchParams.get('tags') || '').trim();
  const tags = rawTags
    ? [...new Set(rawTags.split(',').map((t) => t.trim()).filter((t) => /^[0-9a-fA-F]{24}$/.test(t)))]
    : [];
  const fileType = (searchParams.get('fileType') || '').trim();
  return { folder, tags, fileType };
};

export const buildExtendedSearchParams = ({
  q = '',
  type = 'hybrid',
  page = 1,
  folder = '',
  tags = [],
  fileType = '',
} = {}) => {
  const params = new URLSearchParams();
  const trimmed = String(q || '').trim();
  if (!trimmed) return params;
  params.set('q', trimmed);
  params.set('type', ['hybrid', 'keyword', 'semantic'].includes(type) ? type : 'hybrid');
  if (page > 1) params.set('page', String(page));
  if (folder) params.set('folder', folder);
  if (Array.isArray(tags) && tags.length > 0) params.set('tags', tags.join(','));
  if (fileType) params.set('fileType', fileType);
  return params;
};
