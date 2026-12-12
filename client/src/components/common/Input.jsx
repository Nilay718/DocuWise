import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

const Input = React.forwardRef(({
  label,
  error,
  helperText,
  leftIcon,
  type = 'text',
  className = '',
  ...props
}, ref) => {
  const [showPassword, setShowPassword] = useState(false);
  const isPassword = type === 'password';
  const inputType = isPassword ? (showPassword ? 'text' : 'password') : type;

  return (
    <div className="w-full">
      {label && (
        <label className="block text-[13px] font-medium text-[#1F1B16] dark:text-[#E8EDF4] mb-1.5">
          {label}
        </label>
      )}
      <div className="relative">
        {leftIcon && (
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#7B7266] dark:text-[#7D8A9C]">
            {leftIcon}
          </div>
        )}
        <input
          ref={ref}
          type={inputType}
          className={`block w-full h-10 rounded-lg bg-[#FDFBF7] dark:bg-[#161D27] border text-sm text-[#1F1B16] dark:text-[#E8EDF4] placeholder:text-[#7B7266]/70 dark:placeholder:text-[#7D8A9C]/70 px-3.5 transition-[border-color,box-shadow] duration-150 focus:outline-none focus:ring-2
            ${leftIcon ? 'pl-10' : ''}
            ${isPassword ? 'pr-10' : ''}
            ${error
              ? 'border-[#B91C1C]/50 text-[#991B1B] dark:border-[#F87171]/50 dark:text-[#F88B8B] placeholder:text-[#B91C1C]/50 dark:placeholder:text-[#F88B8B]/50 focus:border-[#B91C1C] focus:ring-[#B91C1C]/15 dark:focus:border-[#F87171] dark:focus:ring-[#F87171]/25'
              : 'border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 focus:border-[#1E40AF] focus:ring-[#1E40AF]/15 dark:focus:border-[#6B93EA] dark:focus:ring-[#6B93EA]/25'
            }
            ${className}`}
          {...props}
        />
        {isPassword && (
          <button
            type="button"
            className="absolute inset-y-0 right-0 pr-3 flex items-center text-[#7B7266] hover:text-[#1F1B16] dark:text-[#7D8A9C] dark:hover:text-[#E8EDF4] focus:outline-none transition-colors duration-150"
            onClick={() => setShowPassword(!showPassword)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
          >
            {showPassword ? <EyeOff className="h-4 w-4" strokeWidth={1.5} /> : <Eye className="h-4 w-4" strokeWidth={1.5} />}
          </button>
        )}
      </div>
      {error && <p className="mt-1.5 text-xs text-[#B91C1C] dark:text-[#F88B8B]">{error}</p>}
      {helperText && !error && <p className="mt-1.5 text-xs text-[#7B7266] dark:text-[#7D8A9C]">{helperText}</p>}
    </div>
  );
});

Input.displayName = 'Input';
export default Input;
