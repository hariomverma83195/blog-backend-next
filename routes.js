const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const multer = require('multer');
const slugify = require('slugify');
const path = require('path');
const fs = require('fs/promises'); 

const { 
    User, 
    Post, 
    Category, 
    Comment, 
    Setting, 
    Visit 
} = require('./models');

const { 
    authenticateJWT, 
    authorizeRoles, 
    validate, 
    commentValidator, 
    postCreateValidator, 
    postUpdateValidator,
    categoryValidator 
} = require('./utils');


const uploadDir = path.join(__dirname, 'uploads');

const createUploadsDir = async () => {
    try {
        await fs.mkdir(uploadDir, { recursive: true });
    } catch (e) {
        console.error("Failed to create uploads directory:", e.message);
    }
};
createUploadsDir();

const upload = multer({ 
    storage: multer.diskStorage({
        destination: (req, file, cb) => {
            if (!file.mimetype.startsWith('image/')) {
                return cb(new Error('Only image files are allowed!'), false);
            }
            cb(null, uploadDir);
        },
        filename: (req, file, cb) => {
            const ext = path.extname(file.originalname);
            cb(null, `${Date.now()}-${slugify(path.basename(file.originalname, ext), { lower: true, strict: true })}${ext}`);
        }
    }),
    limits: { fileSize: 1024 * 1024 * 5 } // 5MB limit
});


router.get('/posts', async (req, res) => {
    try {
        const posts = await Post.find({ status: 'published' })
            .select('-contentMarkdown -comments') 
            .populate('author', 'username')
            .populate('category', 'name')
            .sort({ publishedAt: -1 });

        res.json(posts);
    } catch (error) {
        console.error("Error fetching public posts:", error);
        res.status(500).json({ message: 'Error fetching posts' });
    }
});

// router.get('/posts', async (req, res) => {
//     try {
//         // --- 1. Get query parameters ---
//         const page = parseInt(req.query.page) || 1; 
//         const limit = parseInt(req.query.limit) || 10; 
//         const searchQuery = req.query.q ? req.query.q.trim() : null; // Get and clean the search term
        
//         const skip = (page - 1) * limit;

//         // --- 2. Construct the Mongoose Filter/Query Object ---
//         // Base filter: only published posts
//         let queryFilter = { status: 'published' };

//         // Add search criteria if a query is provided
//         if (searchQuery) {
//             // Using $or to search multiple fields: title and excerpt
//             // $regex: searchQuery provides pattern matching
//             // $options: 'i' makes the search case-insensitive
//             queryFilter.$or = [
//                 { title: { $regex: searchQuery, $options: 'i' } },
//                 { excerpt: { $regex: searchQuery, $options: 'i' } }
//             ];
//             // NOTE: For very large datasets, using $text index might be better, 
//             // but this $regex approach is simpler and works for most cases.
//         }

//         // --- 3. Execute both the Count and the Find operations concurrently ---
//         // Using Promise.all to fetch total count and paginated data simultaneously for performance
//         const [totalPosts, posts] = await Promise.all([
//             // Query 1: Get the total count of documents matching the filter
//             Post.countDocuments(queryFilter),
            
//             // Query 2: Get the paginated subset of documents matching the filter
//             Post.find(queryFilter) 
//                 .select('-contentMarkdown -comments') 
//                 .populate('author', 'username')
//                 .populate('category', 'name')
//                 .sort({ publishedAt: -1 })
//                 .skip(skip) 
//                 .limit(limit)
//         ]);

//         // --- 4. Calculate total pages and prepare response ---
//         const totalPages = Math.ceil(totalPosts / limit);
        
//         res.json({
//             posts,
//             currentPage: page,
//             limit: limit,
//             totalPosts: totalPosts, 
//             totalPages: totalPages,
//             searchTerm: searchQuery
//         });

//     } catch (error) {
//         console.error("Error fetching public posts with search and pagination:", error);
//         res.status(500).json({ message: 'Error fetching posts' });
//     }
// });

router.get('/posts/:slug', async (req, res) => {
    try {
        const post = await Post.findOne({ slug: req.params.slug, status: 'published' })
            .populate('author', 'username')
            .populate('category', 'name');

        if (!post) {
            return res.status(404).json({ message: 'Post not found or not published' });
        }
        
        const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
        const userAgent = req.headers['user-agent'] || 'unknown-ua';
        
        const ipHash = crypto.createHash('sha256').update(ip + userAgent).digest('hex');
        const postId = post._id;

        const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

        const existingVisit = await Visit.findOne({ 
            postId: postId,
            ipHash: ipHash,
            createdAt: { $gte: twentyFourHoursAgo }
        });

        if (!existingVisit) {
            await Visit.create({ postId, ipHash });
            post.visitorCount = (post.visitorCount || 0) + 1;
            await post.save();
        }
        
        const approvedComments = await Comment.find({ postId: postId, status: 'approved' }).sort({ createdAt: -1 });

        res.json({ post, comments: approvedComments });
    } catch (error) {
        console.error("Error fetching post details:", error);
        res.status(500).json({ message: 'Error fetching post details' });
    }
});

router.post('/posts/:slug/comments', validate(commentValidator), async (req, res) => {
    try {
        const post = await Post.findOne({ slug: req.params.slug, status: 'published' });
        if (!post) {
            return res.status(404).json({ message: 'Post not found' });
        }

        const newComment = await Comment.create({
            postId: post._id,
            authorName: req.body.authorName,
            content: req.body.content,
            status: 'pending' 
        });

        res.status(201).json({ message: 'Comment submitted successfully and is awaiting approval', comment: newComment });
    } catch (error) {
        console.error("Error submitting comment:", error);
        res.status(500).json({ message: 'Error submitting comment' });
    }
});

router.get('/posts/:slug/comments', async (req, res) => {
    try {
        const post = await Post.findOne({ slug: req.params.slug, status: 'published' }).select('_id');
        if (!post) {
            return res.status(404).json({ message: 'Post not found' });
        }
        const postId = post._id;

        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 10;
        const skip = (page - 1) * limit;

        const queryFilter = { 
            postId: postId,
            status: 'approved'
        };

        const [totalComments, comments] = await Promise.all([
            Comment.countDocuments(queryFilter),
            
            Comment.find(queryFilter) 
                .select('-postId -status -__v')
                .sort({ createdAt: 1 })
                .skip(skip) 
                .limit(limit)
        ]);

        const totalPages = Math.ceil(totalComments / limit);
        
        res.json({
            comments,
            currentPage: page,
            limit: limit,
            totalComments: totalComments,
            totalPages: totalPages
        });

    } catch (error) {
        console.error("Error fetching comments for post:", error);
        res.status(500).json({ message: 'Error fetching comments' });
    }
});

router.get('/categories', async (req, res) => {
    try {
        const categories = await Category.find({}).sort({ name: 1 });
        res.json(categories);
    } catch (error) {
        console.error("Error fetching categories:", error);
        res.status(500).json({ message: 'Error fetching categories' });
    }
});


const adminRoutes = express.Router();

adminRoutes.use(authenticateJWT);
adminRoutes.use(authorizeRoles(['admin', 'editor']));



adminRoutes.get('/overview', async (req, res) => {
    try {
        const startOfMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
        
        // Helper function for general count stats
        const getStats = async (Model, match = {}) => {
            const totalCount = await Model.countDocuments(match);
            const monthlyCount = await Model.countDocuments({ 
                ...match, // Include existing match conditions (like status)
                createdAt: { $gte: startOfMonth } 
            });
            return { total: totalCount, thisMonth: monthlyCount };
        };

        const totalPosts = await Post.countDocuments();
        const postsThisMonth = await Post.countDocuments({ publishedAt: { $gte: startOfMonth } });
        
        const allCommentsStats = await getStats(Comment);
        
        const approvedCommentsStats = await getStats(Comment, { status: 'approved' });
        
        const pendingCommentsStats = await getStats(Comment, { status: 'pending' });

        const totalViewsResult = await Post.aggregate([
            { $group: { _id: null, totalViews: { $sum: "$visitorCount" } } }
        ]);
        const totalViews = totalViewsResult.length > 0 ? totalViewsResult[0].totalViews : 0;

        const allUniqueHashes = await Visit.distinct('ipHash');
        const totalVisitors = allUniqueHashes.length;
        
        const visitorsThisMonth = await Visit.aggregate([
            { $match: { createdAt: { $gte: startOfMonth } } },
            { $group: { _id: "$ipHash" } },
            { $count: "count" }
        ]);

        const visitorStats = {
            total: totalVisitors,
            thisMonth: visitorsThisMonth[0] ? visitorsThisMonth[0].count : 0
        };

        let uploadCount = 0;
        try {
            const uploadDir = path.join(__dirname, 'uploads');
            const files = await fs.readdir(uploadDir);
            
            uploadCount = files.length;
        } catch (dirError) {
            console.warn("Could not read upload directory for count:", dirError.message);
            uploadCount = 0; 
        }
        res.json({
            totalPosts: totalPosts, 
            postsThisMonth: postsThisMonth,
            totalComments: allCommentsStats.total, 
            commentsThisMonth: allCommentsStats.thisMonth,

            approvedComments: approvedCommentsStats.total,
            approvedCommentsThisMonth: approvedCommentsStats.thisMonth,
            pendingComments: pendingCommentsStats.total,
            pendingCommentsThisMonth: pendingCommentsStats.thisMonth,
            
            totalViews: totalViews,
            totalVisitors: visitorStats.total,
            visitorsThisMonth: visitorStats.thisMonth,
            
            uploadCount: uploadCount,
            
            mediaFiles: 0
        });
    } catch (error) {
        console.error("Error fetching overview stats (Analytical Data):", error);
        res.status(500).json({ message: 'Error fetching analytical data.' });
    }
});
adminRoutes.get('/posts', async (req, res) => {
    try {
        const limit = req.query.limit ? parseInt(req.query.limit) : 0;

        let query = Post.find({})
            .populate('author', 'username')
            .populate('category', 'name')
            .sort({ createdAt: -1 });
        
        if (limit > 0) {
            query = query.limit(limit);
        }
            
        const posts = await query.exec();

        const formattedPosts = posts.map(post => ({
            ...post.toObject(),
            author: { 
                name: post.author ? post.author.username : 'Unknown'
            },
            category: { 
                name: post.category ? post.category.name : 'Uncategorized' 
            },
            status: post.status.charAt(0).toUpperCase() + post.status.slice(1),
            createdAt: post.createdAt, 
            _id: post._id 
        }));


        res.json(formattedPosts);
    } catch (error) {
        console.error("Error fetching admin posts:", error);
        res.status(500).json({ message: 'Error fetching posts' });
    }
});


// adminRoutes.get('/posts', async (req, res) => {
//     try {
//         const posts = await Post.find({})
//             .populate('author', 'username')
//             .populate('category', 'name')
//             .sort({ createdAt: -1 });

//         res.json(posts);
//     } catch (error) {
//         console.error("Error fetching admin posts:", error);
//         res.status(500).json({ message: 'Error fetching posts' });
//     }
// });


adminRoutes.get('/posts/:id', async (req, res) => {
    try {
        const post = await Post.findById(req.params.id)
            .populate('author', 'username')
            .populate('category', 'name');

        if (!post) {
            return res.status(404).json({ message: 'Post not found.' });
        }
        res.json(post);
    } catch (error) {
        console.error("Error fetching post for editing:", error);
        res.status(500).json({ message: 'Error fetching post details.' });
    }
});


adminRoutes.post('/posts', authorizeRoles(['admin', 'editor', 'author']), upload.single('thumbnail'), validate(postCreateValidator), async (req, res) => {
    try {
        const { title, contentMarkdown, category, status } = req.body;

        if (!category) {
             return res.status(400).json({ message: 'Category ID is required.' });
        }
        
        const categoryExists = await Category.findById(category);

        if (!categoryExists) {
            return res.status(400).json({ message: 'Invalid category ID provided.' });
        }

        const newPost = await Post.create({
            title,
            contentMarkdown,
            category,
            author: req.user.id,
            status: status || 'draft',
            publishedAt: (status === 'published' ? Date.now() : null), 
            thumbnailUrl: req.file ? `/uploads/${req.file.filename}` : null,
        });
        
        if (newPost.status === 'published') {
            try {
                await Category.findByIdAndUpdate(newPost.category, { $inc: { postCount: 1 } });
            } catch (updateError) {
                console.error("Failed to increment category count after post creation:", updateError.message);
            }
        }

        res.status(201).json({ message: 'Post created successfully.', post: newPost });
    } catch (error) {
        if (error.name === 'ValidationError' || error.name === 'CastError') {
            console.error("Post Validation or Cast Error:", error.message);
            return res.status(400).json({ message: 'Validation failed or data format is incorrect.', details: error.message });
        }
        
        console.error("Error creating post:", error);
        res.status(500).json({ message: 'Server error creating post' });
    }
});


adminRoutes.put('/posts/:id', authorizeRoles(['admin', 'editor', 'author']), upload.single('thumbnail'), validate(postUpdateValidator), async (req, res) => {
    try {
        const { title, contentMarkdown, category, status } = req.body;
        const updates = { title, contentMarkdown, category, status };
        
        if (req.file) {
            updates.thumbnailUrl = `/uploads/${req.file.filename}`;
        }

        const oldPost = await Post.findById(req.params.id);
        if (!oldPost) {
            return res.status(404).json({ message: 'Post not found.' });
        }
        
        const oldStatus = oldPost.status;
        const oldCategory = oldPost.category;
        const isStatusChanging = status && status !== oldStatus;
        const isCategoryChanging = category && category.toString() !== oldCategory.toString();

        if (isStatusChanging || isCategoryChanging) {
            if (oldStatus !== 'published' && status === 'published') {
                updates.publishedAt = oldPost.publishedAt || Date.now();
                await Category.findByIdAndUpdate(category, { $inc: { postCount: 1 } });
            } 
            else if (oldStatus === 'published' && status !== 'published') {
                updates.publishedAt = null;
                await Category.findByIdAndUpdate(oldCategory, { $inc: { postCount: -1 } });
            }

            if (oldStatus === 'published' && status === 'published' && isCategoryChanging) {
                await Category.findByIdAndUpdate(oldCategory, { $inc: { postCount: -1 } });
                await Category.findByIdAndUpdate(category, { $inc: { postCount: 1 } });
            }
        }

        const updatedPost = await Post.findByIdAndUpdate(
            req.params.id, 
            { $set: updates }, 
            { new: true, runValidators: true }
        );

        res.json({ message: 'Post updated successfully.', post: updatedPost });

    } catch (error) {
        console.error('Error updating post:', error);
        res.status(500).json({ message: 'Server error during post update.' });
    }
});

adminRoutes.delete('/posts/:id', authorizeRoles(['admin', 'editor']), async (req, res) => {
    try {
        const postId = req.params.id;
        const post = await Post.findByIdAndDelete(postId);

        if (!post) {
            return res.status(404).json({ message: 'Post not found' });
        }

        if (post.status === 'published') {
            await Category.findByIdAndUpdate(post.category, { $inc: { postCount: -1 } });
        }

        await Comment.deleteMany({ postId });
        await Visit.deleteMany({ postId });
        

        res.json({ message: 'Post and associated data deleted successfully' });
    } catch (error) {
        console.error("Error deleting post:", error);
        res.status(500).json({ message: 'Server error deleting post' });
    }
});


adminRoutes.get('/comments', async (req, res) => {
    try {
        const comments = await Comment.find({})
            .populate('postId', 'title slug')
            .sort({ status: 1, createdAt: -1 });

        const formattedComments = comments.map(comment => ({
            ...comment.toObject(),
            content: comment.content || 'No content provided',
            status: comment.status,
            post: { 
                title: comment.postId ? comment.postId.title : 'Deleted Post' 
            },
            author: { 
                name: comment.authorName || 'Guest' 
            }
        }));

        res.json(formattedComments);
    } catch (error) {
        console.error("Error fetching comments:", error);
        res.status(500).json({ message: 'Error fetching comments.' });
    }
});

adminRoutes.put('/comments/:id/approve', async (req, res) => {
    try {
        const comment = await Comment.findById(req.params.id);
        if (!comment) {
            return res.status(404).json({ message: 'Comment not found.' });
        }
        
        if (comment.status === 'approved') {
            return res.status(200).json({ message: 'Comment already approved.', comment });
        }

        comment.status = 'approved';
        await comment.save();

        await Post.findByIdAndUpdate(comment.postId, { $inc: { commentsCount: 1 } });
        
        res.json({ message: `Comment approved.`, comment });
    } catch (error) {
        console.error('Error approving comment:', error);
        res.status(500).json({ message: 'Server error during comment moderation.' });
    }
});

adminRoutes.patch('/comments/:id', async (req, res) => {
    try {
        const { status } = req.body; 

        if (!['approved', 'rejected', 'pending'].includes(status)) {
            return res.status(400).json({ message: 'Invalid comment status.' });
        }

        const comment = await Comment.findById(req.params.id);
        if (!comment) {
            return res.status(404).json({ message: 'Comment not found.' });
        }
        
        const oldStatus = comment.status;
        comment.status = status;
        await comment.save();

        if (oldStatus !== 'approved' && status === 'approved') {
            await Post.findByIdAndUpdate(comment.postId, { $inc: { commentsCount: 1 } });
        } else if (oldStatus === 'approved' && status !== 'approved') {
            await Post.findByIdAndUpdate(comment.postId, { $inc: { commentsCount: -1 } });
        }

        res.json({ message: `Comment status updated to ${status}.`, comment });
    } catch (error) {
        console.error('Error updating comment status:', error);
        res.status(500).json({ message: 'Server error during comment moderation.' });
    }
});


adminRoutes.delete('/comments/:id', async (req, res) => {
    try {
        const commentId = req.params.id;
        const comment = await Comment.findByIdAndDelete(commentId);

        if (!comment) {
            return res.status(404).json({ message: 'Comment not found' });
        }

        if (comment.status === 'approved') {
            await Post.findByIdAndUpdate(comment.postId, { $inc: { commentsCount: -1 } });
        }

        res.status(204).send();
    } catch (error) {
        console.error("Error deleting comment:", error);
        res.status(500).json({ message: 'Error deleting comment' });
    }
});



adminRoutes.get('/categories', async (req, res) => {
    try {
        const categories = await Category.find({}).sort({ name: 1 });
        res.json(categories);
    } catch (error) {
        console.error("Error fetching categories:", error);
        res.status(500).json({ message: 'Error fetching categories' });
    }
});


adminRoutes.post('/categories', validate(categoryValidator), async (req, res) => {
    try {
        const { name } = req.body;
        const newCategory = await Category.create({ name });
        res.status(201).json({ message: 'Category created successfully.', category: newCategory });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({ message: 'Category name already exists.' });
        }
        console.error("Error creating category:", error);
        res.status(500).json({ message: 'Error creating category' });
    }
});


adminRoutes.put('/categories/:id', validate(categoryValidator), async (req, res) => {
    try {
        const { name } = req.body;
        const updatedCategory = await Category.findByIdAndUpdate(
            req.params.id,
            { name, slug: slugify(name, { lower: true, strict: true }) },
            { new: true, runValidators: true }
        );

        if (!updatedCategory) {
            return res.status(404).json({ message: 'Category not found.' });
        }
        res.json({ message: 'Category updated successfully.', category: updatedCategory });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({ message: 'Category name already exists.' });
        }
        console.error("Error updating category:", error);
        res.status(500).json({ message: 'Error updating category' });
    }
});


adminRoutes.delete('/categories/:id', async (req, res) => {
    try {
        const categoryId = req.params.id;
        const category = await Category.findById(categoryId);

        if (!category) {
            return res.status(404).json({ message: 'Category not found' });
        }

        if (category.postCount > 0) {
            return res.status(400).json({ message: 'Cannot delete category with associated published posts.' });
        }

        await Category.deleteOne({ _id: categoryId });
        res.json({ message: 'Category deleted successfully' });
    } catch (error) {
        console.error("Error deleting category:", error);
        res.status(500).json({ message: 'Error deleting category' });
    }
});


adminRoutes.get('/settings', async (req, res) => {
    try {
        const settings = await Setting.find({});
        const settingsMap = settings.reduce((acc, item) => {
            acc[item.key] = item.value;
            return acc;
        }, {});

        res.json(settingsMap);
    } catch (error) {
        console.error("Error fetching settings:", error);
        res.status(500).json({ message: 'Error fetching settings' });
    }
});

adminRoutes.put('/settings', async (req, res) => {
    try {
        const updates = req.body;
        const bulkOps = Object.keys(updates).map(key => ({
            updateOne: {
                filter: { key: key },
                update: { $set: { value: updates[key] } },
                upsert: true // Insert if not found
            }
        }));

        await Setting.bulkWrite(bulkOps);

        res.json({ message: 'Settings updated successfully' });
    } catch (error) {
        console.error("Error updating settings:", error);
        res.status(500).json({ message: 'Error updating settings' });
    }
});

const getUsers = async (req, res) => {
    const users = await User.find({})
        .select('username email role createdAt'); 

    res.json(users);
};

adminRoutes.get('/users', getUsers);


module.exports = { adminRoutes, router };