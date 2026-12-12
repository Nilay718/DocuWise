import React from 'react';

const BrandMark = ({ size = 28, variant = 'solid', showWordmark = true, className = '' }) => {
  const isLight = variant === 'light';
  const rectClass = isLight ? 'fill-[#FDFBF7]' : 'fill-[#1E40AF] dark:fill-[#3B63B8]';
  const pathStrokeClass = isLight ? 'stroke-[#1F1B16]' : 'stroke-[#FDFBF7]';
  const pathFillClass = isLight ? 'fill-[#1F1B16]' : 'fill-[#FDFBF7]';
  const textClass = isLight ? 'text-[#FDFBF7]' : 'text-[#1F1B16] dark:text-[#E8EDF4]';

  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="flex-shrink-0"
      >
        <rect x="2" y="2" width="24" height="24" rx="6" className={rectClass} />
        <path
          d="M9 8.5H19M9 13H19M9 17.5H14.5"
          className={pathStrokeClass}
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        <path
          d="M17.5 16.5V21.5L19.5 20L21.5 21.5V16.5H17.5Z"
          className={pathFillClass}
        />
      </svg>
      {showWordmark && (
        <span className={`text-[17px] font-semibold leading-none ${textClass}`}>
          DocuWise
        </span>
      )}
    </span>
  );
};

export default BrandMark;
