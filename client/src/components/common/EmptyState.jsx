import React from 'react';

const EmptyState = ({ icon, title, description, action }) => {
  return (
    <div className="flex flex-col items-center justify-center p-8 text-center animate-fadeIn bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-dashed border-[#1F1B16]/15 dark:border-[#E6EBF2]/15">
      <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[#EFE9DF] dark:bg-[#1C2533] text-[#7B7266] dark:text-[#7D8A9C] mb-4">
        {icon}
      </div>
      <h3 className="text-sm font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{title}</h3>
      <p className="mt-1 text-sm text-[#5E554A] dark:text-[#A5B1C2] max-w-sm leading-relaxed">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
};

export default EmptyState;
