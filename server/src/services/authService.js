import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import RefreshToken from '../models/RefreshToken.js';
import AuthActionToken from '../models/AuthActionToken.js';
import ApiError from '../utils/ApiError.js';
import config from '../config/index.js';
import emailService from './emailService.js';
import { acquireEmailCooldown, enqueueTransactionalEmail } from '../queues/emailQueue.js';
import workspaceService from './workspaceService.js';

export const hashOpaqueToken = (rawToken) => (
  crypto.createHash('sha256').update(String(rawToken)).digest('hex')
);

const parseDurationMs = (expiryValue, fallbackMs) => {
  if (typeof expiryValue === 'number' && Number.isFinite(expiryValue)) {
    return expiryValue * 1000;
  }
  const str = String(expiryValue || '').trim();
  const match = /^(\d+)\s*([smhd])$/i.exec(str);
  if (!match) {
    const asNum = Number(str);
    return Number.isFinite(asNum) && asNum > 0 ? asNum * 1000 : fallbackMs;
  }
  const amount = Number.parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers = { s: 1000, m: 60 * 1000, h: 3600 * 1000, d: 86400 * 1000 };
  return amount * multipliers[unit];
};

export const isEmailVerificationRequired = () => {
  if (process.env.REQUIRE_EMAIL_VERIFICATION !== undefined) {
    return String(process.env.REQUIRE_EMAIL_VERIFICATION).trim().toLowerCase() === 'true';
  }
  return Boolean(config.authSecurity?.requireEmailVerification);
};

class AuthService {
  /**
   * Synchronous JWT generator preserved for backward compatibility with internal unit/isolation tests.
   * For persistent login/refresh flows with hashed family tracking, use `issueSessionTokens`.
   */
  generateTokens(userId, role, options = {}) {
    const tokenVersion = options.tokenVersion ?? 0;
    const familyId = options.familyId || crypto.randomUUID();

    const accessToken = jwt.sign(
      {
        id: userId,
        role,
        tokenType: 'access',
        tokenVersion,
        jti: crypto.randomUUID(),
      },
      config.jwt.secret,
      {
        algorithm: 'HS256',
        expiresIn: config.jwt.accessExpiry || '15m',
      }
    );

    const refreshToken = jwt.sign(
      {
        id: userId,
        tokenType: 'refresh',
        familyId,
        jti: crypto.randomUUID(),
      },
      config.jwt.refreshSecret,
      {
        algorithm: 'HS256',
        expiresIn: config.jwt.refreshExpiry || '7d',
      }
    );

    return { accessToken, refreshToken, familyId };
  }

  async issueSessionTokens(user, { familyId } = {}) {
    const resolvedFamilyId = familyId || crypto.randomUUID();
    const { accessToken, refreshToken } = this.generateTokens(user._id, user.role, {
      tokenVersion: user.tokenVersion ?? 0,
      familyId: resolvedFamilyId,
    });

    const ttlMs = parseDurationMs(config.jwt.refreshExpiry || '7d', 7 * 86400 * 1000);
    await RefreshToken.create({
      user: user._id,
      tokenHash: hashOpaqueToken(refreshToken),
      familyId: resolvedFamilyId,
      familyRevoked: false,
      expiresAt: new Date(Date.now() + ttlMs),
    });

    return { accessToken, refreshToken };
  }

  async revokeTokenFamily(familyId, reason = 'revoked') {
    if (!familyId) return;
    const now = new Date();
    // Mark the entire family compromised first (including already-rotated tokens) so any concurrent rotation sees it after inserting its child.
    await RefreshToken.updateMany(
      { familyId },
      { $set: { familyRevoked: true } }
    );
    await RefreshToken.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt: now, revocationReason: reason, familyRevoked: true } }
    );
  }

  async revokeUserRefreshTokens(userId, reason = 'revoked') {
    if (!userId) return;
    const now = new Date();
    await RefreshToken.updateMany(
      { user: userId },
      { $set: { familyRevoked: true } }
    );
    await RefreshToken.updateMany(
      { user: userId, revokedAt: null },
      { $set: { revokedAt: now, revocationReason: reason, familyRevoked: true } }
    );
  }

  async _createSingleUseActionToken(userId, type, ttlMs) {
    // Invalidate prior unused tokens of same type for this user
    await AuthActionToken.updateMany(
      { user: userId, type, usedAt: null },
      { $set: { usedAt: new Date() } }
    );
    const rawToken = crypto.randomBytes(32).toString('hex');
    await AuthActionToken.create({
      user: userId,
      type,
      tokenHash: hashOpaqueToken(rawToken),
      expiresAt: new Date(Date.now() + ttlMs),
    });
    return rawToken;
  }

  async register(name, email, password) {
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      throw new ApiError(400, 'Email already in use', 'EMAIL_IN_USE');
    }

    const user = await User.create({
      name: typeof name === 'string' ? name.trim() : name,
      email: normalizedEmail,
      passwordHash: password,
    });

    await workspaceService.ensurePersonalWorkspace(user._id);

    // Best-effort verification token dispatch (never blocks registration or logs token)
    try {
      const verifyHours = config.authSecurity?.emailVerificationExpiryHours || 24;
      const rawVerifyToken = await this._createSingleUseActionToken(
        user._id,
        'email_verification',
        verifyHours * 3600 * 1000
      );
      await enqueueTransactionalEmail({
        user,
        type: 'email_verification',
        rawToken: rawVerifyToken,
        bypassCooldown: true,
      });
    } catch {
      // Verification email dispatch failure does not invalidate user registration
    }

    const verificationRequired = isEmailVerificationRequired();
    if (verificationRequired) {
      return {
        user,
        verificationRequired: true,
        accessToken: null,
        refreshToken: null,
      };
    }

    const tokens = await this.issueSessionTokens(user);
    return { user, verificationRequired: false, ...tokens };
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

    if (isEmailVerificationRequired() && !user.isEmailVerified) {
      throw new ApiError(403, 'Email verification required before logging in', 'EMAIL_NOT_VERIFIED');
    }

    user.lastLoginAt = new Date();
    await user.save();

    const tokens = await this.issueSessionTokens(user);
    return { user, ...tokens };
  }

  async refreshToken(refreshTokenString) {
    let decoded;
    try {
      decoded = jwt.verify(refreshTokenString, config.jwt.refreshSecret, {
        algorithms: ['HS256'],
      });
    } catch {
      throw new ApiError(401, 'Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    if (!decoded?.id || (decoded.tokenType && decoded.tokenType !== 'refresh')) {
      throw new ApiError(401, 'Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    const presentedHash = hashOpaqueToken(refreshTokenString);
    const existingRecord = await RefreshToken.findOne({ tokenHash: presentedHash });

    if (!existingRecord) {
      // If a signed refresh token carries a familyId not found/unrecognized, fail closed
      throw new ApiError(401, 'Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    // Reuse detection: any attempt to reuse an already rotated/revoked token or compromised family revokes the entire family
    if (existingRecord.revokedAt || existingRecord.familyRevoked) {
      await this.revokeTokenFamily(existingRecord.familyId, 'reuse_detected');
      throw new ApiError(401, 'Refresh token reuse detected; session revoked', 'INVALID_REFRESH_TOKEN');
    }

    if (existingRecord.expiresAt <= new Date()) {
      await RefreshToken.updateOne(
        { _id: existingRecord._id, revokedAt: null },
        { $set: { revokedAt: new Date(), revocationReason: 'expired' } }
      );
      throw new ApiError(401, 'Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    const user = await User.findById(decoded.id);
    if (!user || !user.isActive) {
      await this.revokeTokenFamily(existingRecord.familyId, 'user_unavailable');
      throw new ApiError(401, 'Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }
    if (isEmailVerificationRequired() && !user.isEmailVerified) {
      await this.revokeTokenFamily(existingRecord.familyId, 'email_unverified');
      throw new ApiError(403, 'Email verification required before refreshing session', 'EMAIL_NOT_VERIFIED');
    }

    const nextTokens = this.generateTokens(user._id, user.role, {
      tokenVersion: user.tokenVersion ?? 0,
      familyId: existingRecord.familyId,
    });
    const nextHash = hashOpaqueToken(nextTokens.refreshToken);

    // Atomic single-use swap; if another concurrent request rotated this token first or revoked the family, revoke family
    const rotated = await RefreshToken.findOneAndUpdate(
      { _id: existingRecord._id, revokedAt: null, familyRevoked: { $ne: true } },
      {
        $set: {
          revokedAt: new Date(),
          revocationReason: 'rotated',
          replacedByTokenHash: nextHash,
        },
      },
      { new: false }
    );

    if (!rotated) {
      await this.revokeTokenFamily(existingRecord.familyId, 'reuse_detected');
      throw new ApiError(401, 'Refresh token reuse detected; session revoked', 'INVALID_REFRESH_TOKEN');
    }

    const ttlMs = parseDurationMs(config.jwt.refreshExpiry || '7d', 7 * 86400 * 1000);
    const createdToken = await RefreshToken.create({
      user: user._id,
      tokenHash: nextHash,
      familyId: existingRecord.familyId,
      familyRevoked: false,
      expiresAt: new Date(Date.now() + ttlMs),
    });

    // Close concurrent replay window: if revokeTokenFamily ran between rotation and create, revoke the newly inserted child token too.
    const familyCompromised = await RefreshToken.exists({
      familyId: existingRecord.familyId,
      familyRevoked: true,
    });
    if (familyCompromised || createdToken.revokedAt) {
      await this.revokeTokenFamily(existingRecord.familyId, 'reuse_detected');
      throw new ApiError(401, 'Refresh token reuse detected; session revoked', 'INVALID_REFRESH_TOKEN');
    }

    return {
      accessToken: nextTokens.accessToken,
      refreshToken: nextTokens.refreshToken,
    };
  }

  async logout(userId, rawRefreshToken = null) {
    if (rawRefreshToken) {
      const tokenHash = hashOpaqueToken(rawRefreshToken);
      const record = await RefreshToken.findOne({ tokenHash, user: userId });
      if (record) {
        await this.revokeTokenFamily(record.familyId, 'logout');
      }
      return;
    }

    await this.revokeUserRefreshTokens(userId, 'logout');
  }

  async requestPasswordReset(email) {
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail) return { requested: true };

    // Apply per-email cooldown before minting a new token so repeated requests do not invalidate valid links
    const cd = await acquireEmailCooldown({ type: 'password_reset', email: normalizedEmail });
    if (!cd.allowed) {
      return { requested: true };
    }

    const user = await User.findOne({ email: normalizedEmail });
    if (!user || !user.isActive) {
      // Never disclose account existence
      return { requested: true };
    }

    const mins = config.authSecurity?.passwordResetExpiryMinutes || 15;
    const rawToken = await this._createSingleUseActionToken(user._id, 'password_reset', mins * 60 * 1000);
    try {
      await enqueueTransactionalEmail({
        user,
        type: 'password_reset',
        rawToken,
        bypassCooldown: true,
      });
    } catch {
      // Uniform response prevents disclosing account existence via delivery errors
    }
    return { requested: true };
  }

  async resetPassword(rawToken, newPassword) {
    const now = new Date();
    const tokenRecord = await AuthActionToken.findOneAndUpdate(
      {
        tokenHash: hashOpaqueToken(rawToken),
        type: 'password_reset',
        usedAt: null,
        expiresAt: { $gt: now },
      },
      { $set: { usedAt: now } },
      { new: true }
    );

    if (!tokenRecord) {
      throw new ApiError(400, 'Password reset token is invalid or has expired', 'INVALID_RESET_TOKEN');
    }

    const user = await User.findById(tokenRecord.user);
    if (!user || !user.isActive) {
      throw new ApiError(400, 'Unable to reset password for this account', 'INVALID_RESET_TOKEN');
    }

    user.passwordHash = newPassword;
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    user.passwordChangedAt = now;
    await user.save();

    await this.revokeUserRefreshTokens(user._id, 'password_reset');

    // Best-effort security notice after password reset (contains zero tokens)
    try {
      await enqueueTransactionalEmail({
        user,
        type: 'password_reset_confirmation',
        bypassCooldown: true,
        timestamp: now,
      });
    } catch {
      // Security notice dispatch failures do not roll back completed password reset
    }

    return { reset: true };
  }

  async requestEmailVerification({ userId = null, email = null } = {}) {
    let user = null;
    if (userId) {
      user = await User.findById(userId);
    } else if (email) {
      user = await User.findOne({ email: String(email).trim().toLowerCase() });
    }

    if (!user || !user.isActive || user.isEmailVerified) {
      return { requested: true };
    }

    const cd = await acquireEmailCooldown({ type: 'email_verification', email: user.email });
    if (!cd.allowed) {
      return { requested: true };
    }

    const verifyHours = config.authSecurity?.emailVerificationExpiryHours || 24;
    const rawToken = await this._createSingleUseActionToken(
      user._id,
      'email_verification',
      verifyHours * 3600 * 1000
    );
    try {
      await enqueueTransactionalEmail({
        user,
        type: 'email_verification',
        rawToken,
        bypassCooldown: true,
      });
    } catch {
      // Uniform response avoids account enumeration on delivery failures
    }
    return { requested: true };
  }

  async verifyEmail(rawToken) {
    const now = new Date();
    const tokenHash = hashOpaqueToken(rawToken);
    const tokenRecord = await AuthActionToken.findOneAndUpdate(
      {
        tokenHash,
        type: 'email_verification',
        usedAt: null,
        expiresAt: { $gt: now },
      },
      { $set: { usedAt: now } },
      { new: true }
    );

    if (!tokenRecord) {
      const consumedRecord = await AuthActionToken.findOne({
        tokenHash,
        type: 'email_verification',
        usedAt: { $ne: null },
      })
        .select('user')
        .lean();
      if (consumedRecord) {
        const verifiedUser = await User.findById(consumedRecord.user)
          .select('isActive isEmailVerified')
          .lean();
        if (verifiedUser && verifiedUser.isActive && verifiedUser.isEmailVerified) {
          throw new ApiError(
            400,
            'This email address is already verified. You can sign in to continue.',
            'INVALID_VERIFICATION_TOKEN'
          );
        }
      }
      throw new ApiError(400, 'Verification token is invalid or has expired', 'INVALID_VERIFICATION_TOKEN');
    }

    const user = await User.findById(tokenRecord.user);
    if (!user || !user.isActive) {
      throw new ApiError(400, 'Unable to verify this account', 'INVALID_VERIFICATION_TOKEN');
    }

    if (!user.isEmailVerified) {
      user.isEmailVerified = true;
      user.emailVerifiedAt = now;
      await user.save();
    }

    return { verified: true };
  }
}

export default new AuthService();
