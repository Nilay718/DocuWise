import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import authService, { isEmailVerificationRequired } from '../services/authService.js';
import { enqueueTransactionalEmail } from '../queues/emailQueue.js';
import { success } from '../utils/responseHelper.js';

export const getProfile = async (req, res, next) => {
  try {
    res.status(200).json(success('Profile retrieved successfully', req.user));
  } catch (error) {
    next(error);
  }
};

export const updateProfile = async (req, res, next) => {
  try {
    const { name, email } = req.body;
    const user = await User.findById(req.user._id);

    if (name) user.name = name;
    let emailChanged = false;
    if (email) {
      const normalized = email.trim().toLowerCase();
      if (normalized !== user.email) {
        const existing = await User.findOne({ email: normalized, _id: { $ne: user._id } });
        if (existing) {
          throw new ApiError(400, 'Email already in use', 'DUPLICATE_KEY_ERROR');
        }
        user.email = normalized;
        user.isEmailVerified = false;
        user.emailVerifiedAt = null;
        emailChanged = true;
      }
    }

    const verificationRequired = emailChanged && isEmailVerificationRequired();
    if (verificationRequired) {
      user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    }

    await user.save();

    if (verificationRequired) {
      await authService.revokeUserRefreshTokens(user._id, 'email_changed');
      await authService.requestEmailVerification({ userId: user._id }).catch(() => {});
    }

    res.status(200).json(success('Profile updated successfully', user));
  } catch (error) {
    next(error);
  }
};

export const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const userWithPwd = await User.findById(req.user._id).select('+passwordHash');

    if (!userWithPwd || !(await userWithPwd.comparePassword(currentPassword))) {
      throw new ApiError(400, 'Incorrect current password', 'INCORRECT_PASSWORD');
    }

    userWithPwd.passwordHash = newPassword;
    userWithPwd.tokenVersion = (userWithPwd.tokenVersion ?? 0) + 1;
    const changedAt = new Date();
    userWithPwd.passwordChangedAt = changedAt;
    await userWithPwd.save();

    await authService.revokeUserRefreshTokens(userWithPwd._id, 'password_changed');

    try {
      await enqueueTransactionalEmail({
        user: userWithPwd,
        type: 'password_change_confirmation',
        bypassCooldown: true,
        timestamp: changedAt,
      });
    } catch {
      // Non-fatal confirmation notification failure
    }

    res.status(200).json(success('Password updated successfully. Please log in again.'));
  } catch (error) {
    next(error);
  }
};
