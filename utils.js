const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { body, validationResult } = require('express-validator');
const multer = require('multer');
const crypto = require('crypto');

const generateToken = (user) => {
    return jwt.sign(
        { id: user._id, email: user.email, role: user.role },
        process.env.JWT_SECRET,
        { expiresIn: '1d' }
    );
};

const hashPassword = async (password) => {
    const salt = await bcrypt.genSalt(10);
    return bcrypt.hash(password, salt);
};

const authenticateJWT = (req, res, next) => {
    const authHeader = req.headers.authorization;

    if (authHeader) {
        const token = authHeader.split(' ')[1];

        jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
            if (err) {
                return res.status(403).json({ message: 'Forbidden: Invalid or expired token.' });
            }
            req.user = user; 
            next();
        });
    } else {
        return res.status(401).json({ message: 'Unauthorized: Access token is missing.' });
    }
};

const authorizeRoles = (allowedRoles) => {
    return (req, res, next) => {
        if (!req.user || !req.user.role) {
            return res.status(401).json({ message: 'Unauthorized: User role not found.' });
        }

        const userRole = req.user.role;

        if (!allowedRoles.includes(userRole)) {
            return res.status(403).json({ message: `Forbidden: Role '${userRole}' is not permitted to access this resource.` });
        }
        next();
    };
};

const validate = (validations) => {
    const validationChecks = Array.isArray(validations) ? validations : [];

    return async (req, res, next) => {
        await Promise.all(validationChecks.map(validation => validation.run(req)));

        const errors = validationResult(req);
        if (errors.isEmpty()) {
            return next();
        }

        return res.status(400).json({
            message: 'Validation failed',
            errors: errors.array().map(e => ({ field: e.path, message: e.msg }))
        });
    };
};

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'uploads/');
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const fileExtension = file.originalname.split('.').pop();
        cb(null, file.fieldname + '-' + uniqueSuffix + '.' + fileExtension);
    }
});

const upload = multer({ 
    storage: storage,
    limits: { fileSize: 1024 * 1024 * 5 }, // Maximum image size is 5mb
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Only image files are allowed!'), false);
        }
    }
});

const visitorTracker = async (req, res, next) => {
    try {
        next();
    } catch (error) {
        console.error("Visitor tracking error:", error);
        next();
    }
};

const registerValidator = [
    body('username').notEmpty().withMessage('Username is required.').trim().isLength({ min: 3 }).withMessage('Username must be at least 3 characters.'),
    body('email').isEmail().withMessage('Please provide a valid email address.').normalizeEmail(),
    body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters.')
];

const loginValidator = [
    body('email').isEmail().withMessage('Invalid email or password.'),
    body('password').notEmpty().withMessage('Invalid email or password.')
];

const postCreateValidator = [
    body('title').notEmpty().withMessage('Title is required.'),
    body('contentMarkdown').notEmpty().withMessage('Content is required.'),
];

const postUpdateValidator = [
    body('title').optional().notEmpty().withMessage('Title cannot be empty.'),
    body('contentMarkdown').optional().notEmpty().withMessage('Content cannot be empty.'),
    body('status').optional().isIn(['draft', 'published']).withMessage('Status must be "draft" or "published".'),
];

const commentValidator = [
    body('authorName').notEmpty().withMessage('Name is required.'),
    body('content').notEmpty().withMessage('Comment content is required.').trim().isLength({ min: 5, max: 500 }).withMessage('Comment must be between 5 and 500 characters.')
];

const categoryValidator = [
    body('name').notEmpty().withMessage('Category name is required.').trim().isLength({ min: 3 }).withMessage('Category name must be at least 3 characters.')
];

module.exports = {
    hashPassword,
    authenticateJWT,
    authorizeRoles,
    validate,
    upload,
    visitorTracker,
    registerValidator,
    generateToken,
    loginValidator,
    postCreateValidator,
    postUpdateValidator,
    commentValidator,
    categoryValidator,
    generateIpHash: (ip, userAgent) => {
        return crypto.createHash('sha256').update(ip + userAgent).digest('hex');
    }
};
