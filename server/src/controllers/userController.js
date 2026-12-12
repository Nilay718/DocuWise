import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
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
    if (email) user.email = email;

    await user.save();
    res.status(200).json(success('Profile updated successfully', user));
  } catch (error) {
    next(error);
  }
};

export const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user._id);

    // we need to access passwordHash, so we re-fetch with passwordHash
    const userWithPwd = await User.findById(req.user._id).select('+passwordHash');

    if (!(await userWithPwd.comparePassword(currentPassword))) {
      throw new ApiError(400, 'Incorrect current password', 'INCORRECT_PASSWORD');
    }

    userWithPwd.passwordHash = newPassword;
    await userWithPwd.save();

    res.status(200).json(success('Password updated successfully'));
  } catch (error) {
    next(error);
  }
};
