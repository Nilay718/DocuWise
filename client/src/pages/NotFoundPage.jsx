import React from 'react';
import { Link } from 'react-router-dom';
import Button from '../components/common/Button';
import BrandMark from '../components/common/BrandMark';
import ThemeToggle from '../components/common/ThemeToggle';
import { Home } from 'lucide-react';

const NotFoundPage = () => {
  return (
    <div className="min-h-screen flex flex-col justify-between bg-[#F7F4EE] text-[#1F1B16] dark:bg-[#0F141B] dark:text-[#E8EDF4] p-6 sm:p-10">
      <div className="flex items-center justify-between">
        <Link to="/" className="inline-block w-fit">
          <BrandMark />
        </Link>
        <ThemeToggle />
      </div>

      <div className="max-w-md w-full mx-auto text-center space-y-5 my-auto py-12">
        <p className="font-mono text-sm text-[#1E40AF] dark:text-[#7FA4F0] tabular-nums">Error 404</p>
        <h1 className="font-serif text-4xl sm:text-5xl font-normal text-[#1F1B16] dark:text-[#E8EDF4] tracking-[-0.02em]">
          Page not found
        </h1>
        <p className="text-sm text-[#5E554A] dark:text-[#A5B1C2] leading-relaxed">
          The page you requested does not exist or has been moved.
        </p>
        <div className="pt-2">
          <Link to="/">
            <Button leftIcon={<Home className="h-4 w-4" strokeWidth={1.5} />} size="md">
              Return home
            </Button>
          </Link>
        </div>
      </div>

      <p className="text-center text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
        &copy; {new Date().getFullYear()} DocuWise
      </p>
    </div>
  );
};

export default NotFoundPage;
