import mongoose from 'mongoose';

const authActionTokenSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  type: {
    type: String,
    enum: ['password_reset', 'email_verification'],
    required: true,
  },
  tokenHash: {
    type: String,
    required: true,
    unique: true,
  },
  expiresAt: {
    type: Date,
    required: true,
  },
  usedAt: {
    type: Date,
    default: null,
  },
}, {
  timestamps: true,
});

authActionTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
authActionTokenSchema.index({ user: 1, type: 1, usedAt: 1 });

const AuthActionToken = mongoose.model('AuthActionToken', authActionTokenSchema);
export default AuthActionToken;
