import React from 'react';

const StatusBadge = ({ status }) => {
  const statusConfig = {
    processed: {
      badge: 'bg-[#ECFDF3] text-[#15803D] border-[#15803D]/20 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25',
      dot: 'bg-[#16A34A] dark:bg-[#34D399]',
      label: 'Processed',
    },
    completed: {
      badge: 'bg-[#ECFDF3] text-[#15803D] border-[#15803D]/20 dark:bg-[#132920] dark:text-[#5CD693] dark:border-[#34D399]/25',
      dot: 'bg-[#16A34A] dark:bg-[#34D399]',
      label: 'Completed',
    },
    processing: {
      badge: 'bg-[#EEF2FA] text-[#1E40AF] border-[#1E40AF]/20 dark:bg-[#1E2E4A] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/25',
      dot: 'bg-[#1E40AF] dark:bg-[#7FA4F0]',
      label: 'Processing',
    },
    failed: {
      badge: 'bg-[#FEF2F2] text-[#B91C1C] border-[#B91C1C]/20 dark:bg-[#2C1619] dark:text-[#F88B8B] dark:border-[#F87171]/25',
      dot: 'bg-[#DC2626] dark:bg-[#F87171]',
      label: 'Failed',
    },
    uploaded: {
      badge: 'bg-[#FEF3C7] text-[#B45309] border-[#B45309]/20 dark:bg-[#2A2112] dark:text-[#F5B951] dark:border-[#F59E0B]/25',
      dot: 'bg-[#D97706] dark:bg-[#F59E0B]',
      label: 'Uploaded',
    },
    pending: {
      badge: 'bg-[#EFE9DF] text-[#5E554A] border-[#1F1B16]/10 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12',
      dot: 'bg-[#7B7266] dark:bg-[#7D8A9C]',
      label: 'Pending',
    },
  };

  const config = statusConfig[status?.toLowerCase()] || {
    badge: 'bg-[#EFE9DF] text-[#5E554A] border-[#1F1B16]/10 dark:bg-[#1C2533] dark:text-[#A5B1C2] dark:border-[#E6EBF2]/12',
    dot: 'bg-[#7B7266] dark:bg-[#7D8A9C]',
    label: status || 'Unknown',
  };

  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-xs font-medium ${config.badge}`}>
      <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${config.dot}`} />
      {config.label || status}
    </span>
  );
};

export default StatusBadge;
