import authService from '../services/authService.js';
import { success } from '../utils/responseHelper.js';

export const register = async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    const result = await authService.register(name, email, password);
    const msg = result?.verificationRequired
      ? 'Account created. Please verify your email before logging in.'
      : 'User registered successfully';
    res.status(201).json(success(msg, result));
  } catch (error) {
    next(error);
  }
};

export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const result = await authService.login(email, password);
    res.status(200).json(success('Login successful', result));
  } catch (error) {
    next(error);
  }
};

export const refreshToken = async (req, res, next) => {
  try {
    const { refreshToken } = req.body;
    const result = await authService.refreshToken(refreshToken);
    res.status(200).json(success('Tokens refreshed successfully', result));
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req, res, next) => {
  try {
    res.status(200).json(success('User retrieved successfully', req.user));
  } catch (error) {
    next(error);
  }
};

export const logout = async (req, res, next) => {
  try {
    const rawRefreshToken = req.body?.refreshToken || null;
    await authService.logout(req.user._id, rawRefreshToken);
    res.status(200).json(success('Logged out successfully'));
  } catch (error) {
    next(error);
  }
};

export const forgotPassword = async (req, res, next) => {
  try {
    await authService.requestPasswordReset(req.body.email);
    res.status(200).json(success('If an account with that email exists, password reset instructions have been processed.'));
  } catch (error) {
    next(error);
  }
};

export const resetPassword = async (req, res, next) => {
  try {
    await authService.resetPassword(req.body.token, req.body.newPassword);
    res.status(200).json(success('Password has been reset successfully. Please log in with your new password.'));
  } catch (error) {
    next(error);
  }
};

export const requestVerification = async (req, res, next) => {
  try {
    await authService.requestEmailVerification({
      userId: req.user?._id || null,
      email: req.body?.email || null,
    });
    res.status(200).json(success('If the account is eligible for verification, a verification request has been processed.'));
  } catch (error) {
    next(error);
  }
};

export const verifyEmail = async (req, res, next) => {
  try {
    await authService.verifyEmail(req.body.token);
    res.status(200).json(success('Email verified successfully.'));
  } catch (error) {
    next(error);
  }
};
