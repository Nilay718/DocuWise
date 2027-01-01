import jwt from 'jsonwebtoken';
import ApiError from '../utils/ApiError.js';
import User from '../models/User.js';
import config from '../config/index.js';
import { isEmailVerificationRequired } from '../services/authService.js';
import workspaceService from '../services/workspaceService.js';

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

    const user = await User.findById(decoded.id).select('-passwordHash -defaultWorkspace');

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

    const requestedWorkspaceId = req.headers['x-workspace-id'] ?? null;
    const workspaceContext = await workspaceService.resolvePersonalWorkspaceContext(
      user._id,
      requestedWorkspaceId
    );

    req.user = user;
    req.workspaceContext = workspaceContext;
    req.workspaceId = workspaceContext.workspaceId;
    next();
  } catch (error) {
    next(error);
  }
};

export const optionalAuthMiddleware = async (req, res, next) => {
  try {
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      token = req.headers.authorization.split(' ')[1];
    }
    if (!token) {
      return next();
    }
    const decoded = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'] });
    if (decoded.tokenType === 'refresh') {
      return next();
    }
    const user = await User.findById(decoded.id).select('-passwordHash -defaultWorkspace');
    if (user && user.isActive && (decoded.tokenVersion ?? 0) === (user.tokenVersion ?? 0)) {
      req.user = user;
    }
  } catch {
    // Public fallback when optional Bearer token is missing or expired
  }
  return next();
};
