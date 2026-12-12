import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

const Pagination = ({ currentPage, totalPages, onPageChange }) => {
  return (
    <div className="flex items-center justify-between border-t border-[#1F1B16]/8 dark:border-[#E6EBF2]/10 bg-[#FDFBF7] dark:bg-[#161D27] px-4 py-3 sm:px-5">
      <div className="flex flex-1 justify-between sm:hidden">
        <button
          onClick={() => onPageChange(currentPage - 1)}
          disabled={currentPage === 1}
          className="inline-flex items-center rounded-lg border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 bg-[#FDFBF7] dark:bg-[#161D27] px-3 h-8 text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533] disabled:opacity-40 transition-colors duration-150"
        >
          Previous
        </button>
        <button
          onClick={() => onPageChange(currentPage + 1)}
          disabled={currentPage === totalPages}
          className="inline-flex items-center rounded-lg border border-[#1F1B16]/15 dark:border-[#E6EBF2]/15 bg-[#FDFBF7] dark:bg-[#161D27] px-3 h-8 text-xs font-medium text-[#1F1B16] dark:text-[#E8EDF4] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533] disabled:opacity-40 transition-colors duration-150"
        >
          Next
        </button>
      </div>
      <div className="hidden sm:flex sm:flex-1 sm:items-center sm:justify-between">
        <p className="text-xs text-[#5E554A] dark:text-[#A5B1C2] font-mono tabular-nums">
          Page <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{currentPage}</span> of{' '}
          <span className="font-medium text-[#1F1B16] dark:text-[#E8EDF4]">{totalPages}</span>
        </p>
        <nav className="inline-flex items-center gap-1" aria-label="Pagination">
          <button
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage === 1}
            className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 bg-[#FDFBF7] dark:bg-[#161D27] text-[#5E554A] dark:text-[#A5B1C2] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533] hover:text-[#1F1B16] dark:hover:text-[#E8EDF4] disabled:opacity-40 transition-colors duration-150"
            aria-label="Previous page"
          >
            <ChevronLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage === totalPages}
            className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 bg-[#FDFBF7] dark:bg-[#161D27] text-[#5E554A] dark:text-[#A5B1C2] hover:bg-[#EFE9DF] dark:hover:bg-[#1C2533] hover:text-[#1F1B16] dark:hover:text-[#E8EDF4] disabled:opacity-40 transition-colors duration-150"
            aria-label="Next page"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
        </nav>
      </div>
    </div>
  );
};

export default Pagination;
