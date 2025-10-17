const express = require('express');
const mongoose = require('mongoose');
const dotenv = require('dotenv');
const cors = require('cors');
const fs = require('fs');
const path = require("path");

dotenv.config();

const app = express();

const { Post, User, Category, Comment, Visit, Setting } = require('./models');
const { 
    generateToken, 
    hashPassword, 
    authenticateJWT, 
    authorizeRoles, 
    validate, 
    registerValidator, 
    loginValidator, 
    commentValidator, 
    postCreateValidator,
    postUpdateValidator,
    categoryValidator 
} = require('./utils');



app.use(cors());

app.use(express.json());

app.use(express.urlencoded({ extended: true }));

app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

const { router: publicRoutes, adminRoutes } = require('./routes'); 


const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/compactBlog';

mongoose.connect(MONGODB_URI, {
    serverSelectionTimeoutMS: 5000 
})
.then(() => console.log('MongoDB connected successfully.'))
.catch(err => console.error('MongoDB connection error:', err));

async function createDefaultAdmin() {
    const adminEmail = process.env.ADMIN_EMAIL;
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminEmail || !adminPassword) {
        console.warn("Skipping default admin creation: ADMIN_EMAIL or ADMIN_PASSWORD not set in .env.");
        return;
    }

    try {
        const existingAdmin = await User.findOne({ email: adminEmail });
        if (!existingAdmin) {
            const hashedPassword = await hashPassword(adminPassword);
            await User.create({
                username: 'AdminUser', 
                email: adminEmail,
                passwordHash: hashedPassword,
                role: 'admin',
                createdAt: new Date()
            });
            console.log('Default admin user created.');
        } else {
            if (existingAdmin.role !== 'admin') {
                existingAdmin.role = 'admin';
                await existingAdmin.save();
                console.log('Existing user updated to role: admin.');
            }
        }
    } catch (error) {
        console.error('Error creating default admin user:', error.message);
    }
}


app.post('/api/auth/register', validate(registerValidator), async (req, res) => {
    try {
        const { username, email, password } = req.body;
        
        let user = await User.findOne({ $or: [{ email }, { username }] });
        if (user) {
            return res.status(400).json({ message: 'User already exists' });
        }

        const hashedPassword = await hashPassword(password);
        user = await User.create({ username, email, passwordHash: hashedPassword });

        const token = generateToken(user);
        
        return res.status(201).json({ token, user: { id: user._id, username: user.username, role: user.role } });

    } catch (error) {
        if (error.code === 11000) {
             return res.status(400).json({ message: 'Username or Email already in use.' });
        }
        res.status(500).json({ message: 'Server error during registration' });
    }
});

app.post('/api/auth/login', validate(loginValidator), async (req, res) => {
    try {
        const { email, password } = req.body;

        const user = await User.findOne({ email }).select('+passwordHash');
        
        if (!user) {
            return res.status(400).json({ message: 'Invalid Credentials' });
        }

        const isMatch = await user.comparePassword(password);
        
        if (!isMatch) {
            return res.status(400).json({ message: 'Invalid Credentials' });
        }

        const token = generateToken(user);
        res.json({ token, user: { id: user._id, username: user.username, role: user.role } });
        
    } catch (error) {
        console.log(error)
        res.status(500).json({ message: 'Server error during login'+error });
    }
});



app.use('/api', publicRoutes);
app.use('/api/admin', adminRoutes);

app.use((err, req, res, next) => {
    console.error(err.stack);

    if (err.name === 'ValidationError') {
        return res.status(400).json({ 
            message: 'Validation failed', 
            errors: Object.values(err.errors).map(val => val.message) 
        });
    }

    if (err.name === 'JsonWebTokenError' || err.name === 'UnauthorizedError') {
        return res.status(401).json({ message: 'Invalid or missing token.' });
    }

    res.status(500).json({ 
        message: 'An unexpected server error occurred.',
        detail: process.env.NODE_ENV === 'development' ? err.message : undefined 
    });
});


const PORT = process.env.PORT || 5000;

if (!fs.existsSync('uploads')) {
    fs.mkdirSync('uploads');
}

createDefaultAdmin().then(() => {
    app.listen(PORT, () => {
        console.log(`Server is running on http://localhost:${PORT}/api`);
    });
});
