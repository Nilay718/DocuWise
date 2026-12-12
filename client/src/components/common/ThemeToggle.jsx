import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../../context/ThemeContext';

const ThemeToggle = ({ className = '' }) => {
  const { isDark, toggleTheme } = useTheme();

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-pressed={isDark}
      title={isDark ? 'Light mode' : 'Dark mode'}
      className={`h-8 w-8 inline-flex items-center justify-center rounded-lg border border-[#1F1B16]/10 dark:border-[#E6EBF2]/12 bg-[#EFE9DF]/70 dark:bg-[#1C2533] text-[#5E554A] dark:text-[#A5B1C2] hover:bg-[#EFE9DF] dark:hover:bg-[#232E3F] hover:text-[#1F1B16] dark:hover:text-[#E8EDF4] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E40AF]/30 dark:focus-visible:ring-[#6B93EA]/40 transition-colors duration-150 cursor-pointer ${className}`}
    >
      {isDark ? (
        <Sun className="h-4 w-4 text-[#EAB308]" strokeWidth={1.5} />
      ) : (
        <Moon className="h-4 w-4" strokeWidth={1.5} />
      )}
    </button>
  );
};

export default ThemeToggle;
