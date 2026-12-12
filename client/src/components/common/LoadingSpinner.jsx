import React from 'react';
import { Loader2 } from 'lucide-react';

const LoadingSpinner = ({ size = 'md', message }) => {
  const sizes = {
    sm: 'h-4 w-4',
    md: 'h-7 w-7',
    lg: 'h-10 w-10',
  };

  return (
    <div className="flex flex-col items-center justify-center space-y-2">
      <Loader2 className={`${sizes[size] || sizes.md} animate-spin text-[#1E40AF] dark:text-[#7FA4F0]`} strokeWidth={1.5} />
      {message && <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2]">{message}</p>}
    </div>
  );
};

export default LoadingSpinner;
