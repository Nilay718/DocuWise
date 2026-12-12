import authService from '../services/authService.js';
import { success } from '../utils/responseHelper.js';

export const register = async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    const result = await authService.register(name, email, password);
    res.status(201).json(success('User registered successfully', result));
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
    // For now, client-side token removal is enough
    res.status(200).json(success('Logged out successfully'));
  } catch (error) {
    next(error);
  }
};
