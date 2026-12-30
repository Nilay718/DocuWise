import jwt from 'jsonwebtoken';
import ApiError from '../utils/ApiError.js';
import User from '../models/User.js';
import config from '../config/index.js';
import { isEmailVerificationRequired } from '../services/authService.js';

export const authMiddleware = async (req, res, next) => {
  try {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token) {
      throw new ApiError(401, 'Not authorized, no token provided', 'NO_TOKEN');
    }

    const decoded = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'] });
    if (decoded.tokenType === 'refresh') {
      throw new ApiError(401, 'Invalid token. Please log in again.', 'INVALID_TOKEN');
    }

    const user = await User.findById(decoded.id).select('-passwordHash');

    if (!user) {
      throw new ApiError(401, 'User no longer exists', 'USER_NOT_FOUND');
    }

    if (!user.isActive) {
      throw new ApiError(403, 'User account is inactive', 'USER_INACTIVE');
    }

    const tokenVer = decoded.tokenVersion ?? 0;
    const currentVer = user.tokenVersion ?? 0;
    if (tokenVer !== currentVer) {
      throw new ApiError(401, 'Session invalidated. Please log in again.', 'TOKEN_REVOKED');
    }

    if (isEmailVerificationRequired() && !user.isEmailVerified) {
      throw new ApiError(403, 'Email verification required', 'EMAIL_NOT_VERIFIED');
    }

    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
};
