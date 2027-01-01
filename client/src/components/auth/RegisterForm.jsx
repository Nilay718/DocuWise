import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Mail, Lock, User } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import Input from '../common/Input';
import Button from '../common/Button';
import { getPostAuthRoute } from '../../utils/onboarding';

const RegisterForm = () => {
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
    confirmPassword: '',
  });
  const [isLoading, setIsLoading] = useState(false);
  const { register } = useAuth();
  const navigate = useNavigate();

  const handleChange = (e) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const { name, email, password, confirmPassword } = formData;

    if (!name || !email || !password) {
      toast.error('Please fill in all fields');
      return;
    }

    if (password !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }

    if (password.length < 8) {
      toast.error('Password must be at least 8 characters long');
      return;
    }

    setIsLoading(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const result = await register(name, normalizedEmail, password);
      if (result?.data?.verificationRequired) {
        toast.success('Account created. Check your inbox for the verification link.');
        navigate(`/verify-email?email=${encodeURIComponent(normalizedEmail)}&sent=1`, {
          replace: true,
          state: {
            justRegistered: true,
            registeredEmail: normalizedEmail,
          },
        });
      } else {
        toast.success('Account created');
        navigate(getPostAuthRoute(result?.data?.user), { replace: true });
      }
    } catch (error) {
      toast.error(error.response?.data?.message || 'Failed to register');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 w-full">
      <div className="mb-5">
        <h2 className="text-2xl font-medium text-[#1F1B16] dark:text-[#E8EDF4]">Create account</h2>
        <p className="mt-1.5 text-sm text-[#5E554A] dark:text-[#A5B1C2]">Start your private document archive</p>
      </div>

      <Input
        label="Full name"
        name="name"
        placeholder="Your name"
        value={formData.name}
        onChange={handleChange}
        leftIcon={<User className="h-4 w-4" strokeWidth={1.5} />}
        required
      />

      <Input
        label="Email address"
        name="email"
        type="email"
        placeholder="name@example.com"
        value={formData.email}
        onChange={handleChange}
        leftIcon={<Mail className="h-4 w-4" strokeWidth={1.5} />}
        required
      />

      <Input
        label="Password"
        name="password"
        type="password"
        placeholder="Minimum 8 characters"
        value={formData.password}
        onChange={handleChange}
        leftIcon={<Lock className="h-4 w-4" strokeWidth={1.5} />}
        helperText="At least 8 characters"
        required
      />

      <Input
        label="Confirm password"
        name="confirmPassword"
        type="password"
        placeholder="Re-enter password"
        value={formData.confirmPassword}
        onChange={handleChange}
        leftIcon={<Lock className="h-4 w-4" strokeWidth={1.5} />}
        required
      />

      <Button type="submit" className="w-full mt-2" size="lg" isLoading={isLoading}>
        Create account
      </Button>

      <p className="text-center text-sm text-[#5E554A] dark:text-[#A5B1C2] pt-1">
        Already have an account?{' '}
        <Link to="/login" className="font-medium text-[#1E40AF] hover:text-[#1D3A9E] dark:text-[#7FA4F0] dark:hover:text-[#9CB9F5]">
          Sign in
        </Link>
      </p>
    </form>
  );
};

export default RegisterForm;
