import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import ApiError from '../utils/ApiError.js';
import config from '../config/index.js';
import logger from '../utils/logger.js';
import { checkMimeAndExtensionMatch, validateUploadedFile } from '../utils/fileValidation.js';

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const destDir = process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : (config.upload?.dir || path.resolve('./uploads'));
    try {
      fs.mkdirSync(destDir, { recursive: true });
      cb(null, destDir);
    } catch (mkdirErr) {
      cb(mkdirErr);
    }
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const uniqueName = `${uuidv4()}${ext}`;
    cb(null, uniqueName);
  },
});

const fileFilter = (req, file, cb) => {
  const match = checkMimeAndExtensionMatch(file.mimetype, file.originalname);
  if (match.ok) {
    cb(null, true);
  } else {
    cb(new ApiError(400, match.error, match.errorCode), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: config.upload?.maxFileSize || 50 * 1024 * 1024, // 50MB default
  },
});

const rawUploadSingle = upload.single('document');

const cleanupRejectedFile = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      logger.warn(`Failed to clean up rejected upload ${filePath}: ${err.message}`);
    }
  }
};

export const uploadSingle = (req, res, next) => {
  rawUploadSingle(req, res, async (err) => {
    if (err) {
      return next(err);
    }
    if (!req.file) {
      return next();
    }

    try {
      const verified = await validateUploadedFile(req.file.path, {
        expectedMimeType: req.file.mimetype,
        originalFilename: req.file.originalname,
      });
      req.file.verifiedFileType = verified.fileType;
      req.file.verifiedMimeType = verified.mimeType;
      req.file.contentHash = verified.sha256;
      return next();
    } catch (validationErr) {
      await cleanupRejectedFile(req.file.path);
      return next(validationErr);
    }
  });
};

export default upload;
