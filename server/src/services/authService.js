import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import config from '../config/index.js';

class AuthService {
  generateTokens(userId, role) {
    const accessToken = jwt.sign(
      { id: userId, role },
      config.jwt.secret,
      { expiresIn: config.jwt.accessExpiry || '15m' }
    );
    
    const refreshToken = jwt.sign(
      { id: userId },
      config.jwt.refreshSecret,
      { expiresIn: config.jwt.refreshExpiry || '7d' }
    );

    return { accessToken, refreshToken };
  }

  async register(name, email, password) {
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      throw new ApiError(400, 'Email already in use', 'EMAIL_IN_USE');
    }

    const user = await User.create({
      name,
      email,
      passwordHash: password
    });

    const tokens = this.generateTokens(user._id, user.role);
    return { user, ...tokens };
  }

  async login(email, password) {
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const user = await User.findOne({ email: normalizedEmail });
    if (!user || !(await user.comparePassword(password))) {
      throw new ApiError(401, 'Invalid credentials', 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new ApiError(403, 'Account is inactive', 'ACCOUNT_INACTIVE');
    }

    user.lastLoginAt = new Date();
    await user.save();

    const tokens = this.generateTokens(user._id, user.role);
    return { user, ...tokens };
  }

  async refreshToken(refreshTokenString) {
    try {
      const decoded = jwt.verify(refreshTokenString, config.jwt.refreshSecret);
      const user = await User.findById(decoded.id);

      if (!user || !user.isActive) {
        throw new ApiError(401, 'Invalid refresh token', 'INVALID_REFRESH_TOKEN');
      }

      const tokens = this.generateTokens(user._id, user.role);
      return tokens;
    } catch (error) {
      throw new ApiError(401, 'Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }
  }
}

export default new AuthService();
