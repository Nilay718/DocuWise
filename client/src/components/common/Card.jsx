import React from 'react';

const Card = ({ children, header, footer, className = '', noPadding = false, ...props }) => {
  const hasExplicitPadding = /\bp(?:[xytrbl])?-(?:\d+|\[)/.test(className);
  const bodyPaddingClass = noPadding || hasExplicitPadding ? '' : 'p-5';

  return (
    <div
      className={`bg-[#FDFBF7] dark:bg-[#161D27] rounded-xl border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 shadow-[0_1px_2px_rgba(31,27,22,0.04)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] overflow-hidden ${className}`}
      {...props}
    >
      {header && (
        <div className="px-5 py-3.5 border-b border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE]/60 dark:bg-[#1C2533]/60">
          {header}
        </div>
      )}
      {bodyPaddingClass ? <div className={bodyPaddingClass}>{children}</div> : children}
      {footer && (
        <div className="px-5 py-3.5 border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#F7F4EE]/60 dark:bg-[#1C2533]/60">
          {footer}
        </div>
      )}
    </div>
  );
};

export default Card;
