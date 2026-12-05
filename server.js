const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const dotenv = require("dotenv");
const { randomBytes } = require("node:crypto");
const db = require("./database");
const http = require("http");
const { Server } = require("socket.io");

dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

// Create HTTP server
const httpServer = http.createServer(app);

// Initialize Socket.IO
const io = new Server(httpServer, {
    cors: {
        origin: [
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "https://expense-track-frontend-omega.vercel.app"
        ],
        methods: ["GET", "POST"]
    }
});

// Authenticate Socket.IO connections using JWT
io.use((socket, next) => {
    const token = socket.handshake.auth?.token;

    if (!token) {
        return next(new Error("Authentication required"));
    }

    jwt.verify(token, process.env.JWT_SECRET, (err, decoded) => {
        if (err) {
            return next(new Error("Invalid or expired token"));
        }

        socket.user = decoded;
        next();
    });
});

// Handle client connections
io.on("connection", (socket) => {
    const userId = socket.user.id;

    socket.join(`user:${userId}`);

    console.log(`User ${userId} connected through Socket.IO`);

    socket.on("disconnect", (reason) => {
        console.log(`User ${userId} disconnected: ${reason}`);
    });
});

// ===============================
// AUTHENTICATION MIDDLEWARE
// ===============================

function authenticateToken(req, res, next) {
    const authHeader = req.headers["authorization"];
    const token = authHeader && authHeader.split(" ")[1];

    if (!token) {
        return res.status(401).json({
            message: "Authentication token required"
        });
    }

    jwt.verify(token, process.env.JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(403).json({
                message: "Invalid or expired token"
            });
        }

        req.user = user;
        next();
    });
}

// ===============================
// HOME ROUTE
// ===============================

app.get("/", (req, res) => {
    res.json({
        message: "ExpenseTrack API is running"
    });
});

// ===============================
// REGISTER
// ===============================

app.post("/register", async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({
                message: "Name, email and password are required"
            });
        }

        if (password.length < 6) {
            return res.status(400).json({
                message: "Password must be at least 6 characters"
            });
        }

        db.get(
            "SELECT id FROM users WHERE email = ?",
            [email],
            async (err, user) => {
                if (err) {
                    console.error("Registration lookup error:", err.message);

                    return res.status(500).json({
                        message: "Database error"
                    });
                }

                if (user) {
                    return res.status(400).json({
                        message: "Email already registered"
                    });
                }

                try {
                    const hashedPassword = await bcrypt.hash(
                        password,
                        10
                    );

                    db.run(
                        `INSERT INTO users (
                            name, email, password, isVerified
                        ) VALUES (?, ?, ?, ?)`,
                        [
                            name,
                            email,
                            hashedPassword,
                            1
                        ],
                        function (err) {
                            if (err) {
                                console.log("Registration error:", err.message);

                                return res.status(500).json({
                                    message: "Failed to create user"
                                });
                            }

                            return res.status(201).json({
                                message: "Registration successful.",
                                userId: this.lastID
                            });
                        }
                    );
                } catch (error) {
                    console.log("Registration error:", error.message);

                    return res.status(500).json({
                        message: "Server error"
                    });
                }
            }
        );
    } catch (error) {
        console.log("Registration error:", error.message);

        return res.status(500).json({
            message: "Server error"
        });
    }
});

// ===============================
// LOGIN
// ===============================

app.post("/login", (req, res) => {
    const { email, password } = req.body;

    console.log("LOGIN ROUTE HIT");

    if (!email || !password) {
        return res.status(400).json({
            message: "Email and password are required"
        });
    }

    db.get(
        "SELECT * FROM users WHERE email = ?",
        [email],
        async (err, user) => {
            if (err) {
                return res.status(500).json({
                    message: "Database error"
                });
            }

            if (!user) {
                return res.status(401).json({
                    message: "Invalid email or password"
                });
            }

            const passwordMatch = await bcrypt.compare(
                password,
                user.password
            );

            if (!passwordMatch) {
                return res.status(401).json({
                    message: "Invalid email or password"
                });
            }

            const token = jwt.sign(
                {
                    id: user.id,
                    email: user.email
                },
                process.env.JWT_SECRET,
                {
                    expiresIn: "1h"
                }
            );

            res.status(200).json({
                message: "Login successful",
                token,
                user: {
                    id: user.id,
                    name: user.name,
                    email: user.email
                }
            });
        }
    );
});

// ===============================
// FORGOT PASSWORD
// ===============================

app.post("/forgot-password", (req, res) => {
    const { email } = req.body;

    if (!email) {
        return res.status(400).json({
            message: "Email is required"
        });
    }

    db.get(
        "SELECT id FROM users WHERE email = ?",
        [email],
        (err, user) => {
            if (err) {
                return res.status(500).json({
                    message: "Database error"
                });
            }

            if (!user) {
                return res.status(200).json({
                    message: "If the account exists, a reset link has been generated"
                });
            }

            const resetToken = randomBytes(32).toString("hex");
            const resetTokenExpires = Date.now() + 15 * 60 * 1000;

            db.run(
                `UPDATE users
                 SET resetToken = ?,
                     resetTokenExpires = ?
                 WHERE id = ?`,
                [resetToken, resetTokenExpires, user.id],
                function (err) {
                    if (err) {
                        return res.status(500).json({
                            message: "Failed to generate reset token"
                        });
                    }

                    const resetLink =
                        `https://expense-track-frontend-omega.vercel.app/reset-password?token=${resetToken}`;

                    console.log("PASSWORD RESET LINK:");
                    console.log(resetLink);

                    return res.status(200).json({
                        message: "If the account exists, a reset link has been generated"
                    });
                }
            );
        }
    );
});

// ===============================
// RESET PASSWORD
// ===============================

app.post("/reset-password", (req, res) => {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
        return res.status(400).json({
            message: "Token and new password are required"
        });
    }

    if (newPassword.length < 6) {
        return res.status(400).json({
            message: "Password must be at least 6 characters"
        });
    }

    db.get(
        `SELECT id, resetTokenExpires
         FROM users
         WHERE resetToken = ?`,
        [token],
        async (err, user) => {
            if (err) {
                return res.status(500).json({
                    message: "Database error"
                });
            }

            if (!user) {
                return res.status(400).json({
                    message: "Invalid reset token"
                });
            }

            if (
                !user.resetTokenExpires ||
                Date.now() > user.resetTokenExpires
            ) {
                return res.status(400).json({
                    message: "Reset token has expired"
                });
            }

            try {
                const hashedPassword = await bcrypt.hash(
                    newPassword,
                    10
                );

                db.run(
                    `UPDATE users
                     SET password = ?,
                         resetToken = NULL,
                         resetTokenExpires = NULL
                     WHERE id = ?`,
                    [hashedPassword, user.id],
                    function (err) {
                        if (err) {
                            return res.status(500).json({
                                message: "Failed to reset password"
                            });
                        }

                        return res.status(200).json({
                            message: "Password reset successful"
                        });
                    }
                );
            } catch (error) {
                return res.status(500).json({
                    message: "Server error"
                });
            }
        }
    );
});

// ===============================
// CREATE CATEGORY
// ===============================

app.post("/categories", authenticateToken, (req, res) => {
    console.log("CATEGORY BODY:", req.body);

    const { name } = req.body;

    if (!name || name.trim() === "") {
        return res.status(400).json({
            message: "Category name is required"
        });
    }

    db.run(
        `INSERT INTO categories (name, userId)
         VALUES (?, ?)`,
        [name.trim(), req.user.id],
        function (err) {
            if (err) {
                return res.status(500).json({
                    message: "Failed to create category"
                });
            }

            res.status(201).json({
                message: "Category created successfully",
                category: {
                    id: this.lastID,
                    name: name.trim(),
                    userId: req.user.id
                }
            });
        }
    );
});

// ===============================
// GET ALL CATEGORIES
// ===============================

app.get("/categories", authenticateToken, (req, res) => {
    db.all(
        `SELECT * FROM categories
         WHERE userId = ?
         ORDER BY id DESC`,
        [req.user.id],
        (err, categories) => {
            if (err) {
                console.error("FETCH CATEGORIES ERROR:", err.message);

                return res.status(500).json({
                    message: "Failed to fetch categories"
                });
            }

            res.status(200).json(categories);
        }
    );
});

// ===============================
// GET SINGLE CATEGORY
// ===============================

app.get("/categories/:id", authenticateToken, (req, res) => {
    db.get(
        `SELECT * FROM categories
         WHERE id = ? AND userId = ?`,
        [req.params.id, req.user.id],
        (err, category) => {
            if (err) {
                return res.status(500).json({
                    message: "Failed to fetch category"
                });
            }

            if (!category) {
                return res.status(404).json({
                    message: "Category not found"
                });
            }

            res.status(200).json(category);
        }
    );
});

// ===============================
// UPDATE CATEGORY
// ===============================

app.put("/categories/:id", authenticateToken, (req, res) => {
    const { name } = req.body;

    if (!name || name.trim() === "") {
        return res.status(400).json({
            message: "Category name is required"
        });
    }

    db.run(
        `UPDATE categories
         SET name = ?
         WHERE id = ? AND userId = ?`,
        [name.trim(), req.params.id, req.user.id],
        function (err) {
            if (err) {
                return res.status(500).json({
                    message: "Failed to update category"
                });
            }

            if (this.changes === 0) {
                return res.status(404).json({
                    message: "Category not found"
                });
            }

            res.status(200).json({
                message: "Category updated successfully"
            });
        }
    );
});

// ===============================
// DELETE CATEGORY
// ===============================

app.delete("/categories/:id", authenticateToken, (req, res) => {
    db.run(
        `DELETE FROM categories
         WHERE id = ? AND userId = ?`,
        [req.params.id, req.user.id],
        function (err) {
            if (err) {
                return res.status(500).json({
                    message: "Failed to delete category"
                });
            }

            if (this.changes === 0) {
                return res.status(404).json({
                    message: "Category not found"
                });
            }

            res.status(200).json({
                message: "Category deleted successfully"
            });
        }
    );
});

// ===============================
// CREATE EXPENSE
// ===============================

app.post("/expenses", authenticateToken, (req, res) => {
    const {
        title,
        amount,
        categoryId,
        date,
        description
    } = req.body;

    if (!title || amount === undefined || !categoryId || !date) {
        return res.status(400).json({
            message: "Title, amount, categoryId and date are required"
        });
    }

    if (Number(amount) <= 0) {
        return res.status(400).json({
            message: "Amount must be greater than 0"
        });
    }

    db.get(
        `SELECT id FROM categories
         WHERE id = ? AND userId = ?`,
        [categoryId, req.user.id],
        (err, category) => {
            if (err) {
                return res.status(500).json({
                    message: "Database error"
                });
            }

            if (!category) {
                return res.status(404).json({
                    message: "Category not found"
                });
            }

            db.run(
                `INSERT INTO expenses
                (title, amount, categoryId, date, description, userId)
                VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    title.trim(),
                    Number(amount),
                    categoryId,
                    date,
                    description || "",
                    req.user.id
                ],
                function (err) {
                    if (err) {
                        return res.status(500).json({
                            message: "Failed to create expense"
                        });
                    }

                    // Notify this user's connected clients
                    io.to(`user:${req.user.id}`).emit("expenses:changed");

                    res.status(201).json({
                        message: "Expense created successfully",
                        expense: {
                            id: this.lastID,
                            title: title.trim(),
                            amount: Number(amount),
                            categoryId,
                            date,
                            description: description || "",
                            userId: req.user.id
                        }
                    });
                }
            );
        }
    );
});

// ===============================
// GET ALL EXPENSES
// ===============================

app.get("/expenses", authenticateToken, (req, res) => {
    db.all(
        `SELECT
            expenses.id,
            expenses.title,
            expenses.amount,
            expenses.categoryId,
            categories.name AS categoryName,
            expenses.date,
            expenses.description
         FROM expenses
         JOIN categories
         ON expenses.categoryId = categories.id
         WHERE expenses.userId = ?
         ORDER BY expenses.date DESC, expenses.id DESC`,
        [req.user.id],
        (err, expenses) => {
            if (err) {
                console.error("FETCH EXPENSES ERROR:", err.message);

                return res.status(500).json({
                    message: "Failed to fetch expenses"
                });
            }

            res.status(200).json(expenses);
        }
    );
});

// ===============================
// GET SINGLE EXPENSE
// ===============================

app.get("/expenses/:id", authenticateToken, (req, res) => {
    db.get(
        `SELECT
            expenses.id,
            expenses.title,
            expenses.amount,
            expenses.categoryId,
            categories.name AS categoryName,
            expenses.date,
            expenses.description
         FROM expenses
         JOIN categories
         ON expenses.categoryId = categories.id
         WHERE expenses.id = ?
         AND expenses.userId = ?`,
        [req.params.id, req.user.id],
        (err, expense) => {
            if (err) {
                return res.status(500).json({
                    message: "Failed to fetch expense"
                });
            }

            if (!expense) {
                return res.status(404).json({
                    message: "Expense not found"
                });
            }

            res.status(200).json(expense);
        }
    );
});

// ===============================
// UPDATE EXPENSE
// ===============================

app.put("/expenses/:id", authenticateToken, (req, res) => {
    const {
        title,
        amount,
        categoryId,
        date,
        description
    } = req.body;

    if (!title || amount === undefined || !categoryId || !date) {
        return res.status(400).json({
            message: "Title, amount, categoryId and date are required"
        });
    }

    if (Number(amount) <= 0) {
        return res.status(400).json({
            message: "Amount must be greater than 0"
        });
    }

    db.get(
        `SELECT id FROM categories
         WHERE id = ? AND userId = ?`,
        [categoryId, req.user.id],
        (err, category) => {
            if (err) {
                return res.status(500).json({
                    message: "Database error"
                });
            }

            if (!category) {
                return res.status(404).json({
                    message: "Category not found"
                });
            }

            db.run(
                `UPDATE expenses
                 SET title = ?,
                     amount = ?,
                     categoryId = ?,
                     date = ?,
                     description = ?
                 WHERE id = ?
                 AND userId = ?`,
                [
                    title.trim(),
                    Number(amount),
                    categoryId,
                    date,
                    description || "",
                    req.params.id,
                    req.user.id
                ],
                function (err) {
                    if (err) {
                        return res.status(500).json({
                            message: "Failed to update expense"
                        });
                    }

                    if (this.changes === 0) {
                        return res.status(404).json({
                            message: "Expense not found"
                        });
                    }

                    // Notify this user's connected clients
                    io.to(`user:${req.user.id}`).emit("expenses:changed");

                    res.status(200).json({
                        message: "Expense updated successfully"
                    });
                }
            );
        }
    );
});

// ===============================
// DELETE EXPENSE
// ===============================

app.delete("/expenses/:id", authenticateToken, (req, res) => {
    db.run(
        `DELETE FROM expenses
         WHERE id = ?
         AND userId = ?`,
        [req.params.id, req.user.id],
        function (err) {
            if (err) {
                return res.status(500).json({
                    message: "Failed to delete expense"
                });
            }

            if (this.changes === 0) {
                return res.status(404).json({
                    message: "Expense not found"
                });
            }

            // Notify this user's connected clients
            io.to(`user:${req.user.id}`).emit("expenses:changed");

            res.status(200).json({
                message: "Expense deleted successfully"
            });
        }
    );
});

// ===============================
// SERVER
// ===============================

const PORT = process.env.PORT || 3000;

if (require.main === module) {
    httpServer.listen(PORT, "0.0.0.0", () => {
        console.log(`ExpenseTrack API running on port ${PORT}`);
        console.log("Socket.IO server is ready");
    });
}

module.exports = app;
