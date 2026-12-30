import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Mail, Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import Input from '../common/Input';
import Button from '../common/Button';
import { getPostAuthRoute } from '../../utils/onboarding';

const LoginForm = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const { login } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email || !password) {
      toast.error('Please enter both email and password');
      return;
    }

    setIsLoading(true);
    try {
      const result = await login(email, password);
      toast.success('Signed in');
      navigate(getPostAuthRoute(result?.data?.user), { replace: true });
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to login');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5 w-full">
      <div className="mb-6">
        <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Sign in</h2>
        <p className="mt-1.5 text-sm text-[#5E554A] dark:text-[#A5B1C2]">Access your DocuWise archive</p>
      </div>

      <Input
        label="Email address"
        type="email"
        placeholder="name@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        leftIcon={<Mail className="h-4 w-4" strokeWidth={1.5} />}
        required
      />

      <Input
        label="Password"
        type="password"
        placeholder="Enter your password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        leftIcon={<Lock className="h-4 w-4" strokeWidth={1.5} />}
        required
      />

      <div className="flex justify-end -mt-2">
        <Link
          to="/forgot-password"
          className="text-xs font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]"
        >
          Forgot password?
        </Link>
      </div>

      <Button type="submit" className="w-full" size="lg" isLoading={isLoading}>
        Sign in
      </Button>

      <p className="text-center text-sm text-[#5E554A] dark:text-[#A5B1C2] pt-1">
        Need an account?{' '}
        <Link to="/register" className="font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]">
          Create account
        </Link>
      </p>
    </form>
  );
};

export default LoginForm;
