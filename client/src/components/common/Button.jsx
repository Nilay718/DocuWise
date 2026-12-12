import React from 'react';
import { Loader2 } from 'lucide-react';

const Button = ({
  children,
  variant = 'primary',
  size = 'md',
  isLoading = false,
  leftIcon,
  rightIcon,
  className = '',
  disabled,
  ...props
}) => {
  const baseStyles =
    'inline-flex items-center justify-center font-medium rounded-lg transition-[color,background-color,border-color,transform,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]/30 dark:focus-visible:ring-[#6B93EA]/40 focus-visible:ring-offset-1 focus-visible:ring-offset-[#F7F4EE] dark:focus-visible:ring-offset-[#0F141B] disabled:opacity-50 disabled:pointer-events-none cursor-pointer';

  const variants = {
    primary: 'bg-[#1E40AF] text-[#FDFBF7] hover:bg-[#1D3A9E] dark:bg-[#3B63B8] dark:hover:bg-[#4972C9]',
    secondary: 'bg-[#EFE9DF] text-[#1F1B16] border border-[#1F1B16]/10 hover:bg-[#E6DFD2] dark:bg-[#1C2533] dark:text-[#E8EDF4] dark:border-[#E6EBF2]/12 dark:hover:bg-[#232E3F]',
    danger: 'bg-[#B91C1C] text-[#FDFBF7] hover:bg-[#991B1B] dark:hover:bg-[#DC2626]',
    ghost: 'bg-transparent text-[#5E554A] hover:bg-[#EFE9DF] hover:text-[#1F1B16] dark:text-[#A5B1C2] dark:hover:bg-[#1C2533] dark:hover:text-[#E8EDF4]',
    outline: 'border border-[#1F1B16]/15 bg-[#FDFBF7] text-[#1F1B16] hover:bg-[#EFE9DF]/70 dark:border-[#E6EBF2]/15 dark:bg-[#161D27] dark:text-[#E8EDF4] dark:hover:bg-[#1C2533]',
  };

  const sizes = {
    sm: 'text-[13px] px-3 h-8',
    md: 'text-sm px-4 h-9',
    lg: 'text-[15px] px-5 h-11',
  };

  return (
    <button
      className={`${baseStyles} ${variants[variant] || variants.primary} ${sizes[size] || sizes.md} ${className}`}
      disabled={disabled || isLoading}
      {...props}
    >
      {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" strokeWidth={1.5} />}
      {!isLoading && leftIcon && <span className="mr-2 inline-flex items-center">{leftIcon}</span>}
      {children}
      {!isLoading && rightIcon && <span className="ml-2 inline-flex items-center">{rightIcon}</span>}
    </button>
  );
};

export default Button;
