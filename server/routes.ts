import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { storage } from "./storage";
import { insertMessageSchema, insertPreferenceSchema, guestToFullAccountSchema, createConversationSchema, renameConversationSchema, conversationIdSchema, type Conversation } from "@shared/schema";
import { AIServiceError, generateResponse, generateSummary, generateSuggestions, analyzeTopicConnections, processFileWithAI } from "./gemini";
import { setupAuth } from "./auth";
import { hasDatabase, ensureSchema } from "./db";
import multer from "multer";
import path from "path";
import express from "express";
import crypto from 'crypto';
import { hashPassword, getUploadsDir, publicUser } from './utils';
import { rateLimit } from './rate-limit';
import fs from 'fs/promises'; // Promise-based file operations


// File types people can upload, and the file extension we store them with.
const ALLOWED_UPLOAD_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

// Configure multer for file uploads
const upload = multer({
  storage: multer.diskStorage({
    destination: async function (req, file, cb) {
      const uploadDir = getUploadsDir();
      try {
        // Make directory if it doesn't exist
        try {
          await fs.access(uploadDir);
        } catch {
          await fs.mkdir(uploadDir, { recursive: true });
        }
        cb(null, uploadDir);
      } catch (error) {
        cb(error as Error, uploadDir);
      }
    },
    filename: function (req, file, cb) {
      // Random, unguessable name. The extension comes from the checked file type, never from
      // the uploaded file's own name (so nobody can upload "evil.html" as an image).
      const ext = ALLOWED_UPLOAD_TYPES[file.mimetype] || "";
      cb(null, `file-${crypto.randomBytes(16).toString("hex")}${ext}`);
    }
  }),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype in ALLOWED_UPLOAD_TYPES) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only images, PDFs, and documents are allowed.'));
    }
  }
});

export async function registerRoutes(app: Express): Promise<Server> {
  // Make sure the database tables exist before handling API or upload requests. A failure here is not
  // remembered (see ensureSchema), so the next request tries again. Static pages are not affected.
  if (hasDatabase) {
    app.use(["/api", "/uploads"], async (_req, res, next) => {
      try {
        await ensureSchema();
        next();
      } catch (error: any) {
        console.error("Database unavailable:", error?.message);
        res.setHeader("Retry-After", "2");
        res.status(503).json({ message: "The database is waking up. Please try again in a moment." });
      }
    });
  }

  // Set up authentication routes first
  setupAuth(app);

  // Limits (protect the shared Gemini key from abuse; everyone gets the same free limits)
  const guestLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 30, message: "Too many guest sessions from this network. Please try again later." });
  const chatLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    key: (req) => `u${req.user?.id ?? req.ip}`,
    message: "You're sending messages very quickly. Please wait a minute and try again.",
  });
  const aiLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    key: (req) => `u${req.user?.id ?? req.ip}`,
    message: "Too many AI requests. Please wait a minute and try again.",
  });

  // Guest login route - after auth setup
  app.post("/api/guest-login", guestLimiter, async (req, res) => {
    try {
      // Create a temporary guest user with isGuest flag
      const guestUser = await storage.createUser({
        username: `guest_${crypto.randomBytes(6).toString('hex')}`,
        password: await hashPassword(crypto.randomBytes(16).toString('hex')),
        isGuest: true
      });

      req.logIn(guestUser, async (err) => {
        if (err) {
          console.error("Error logging in guest:", err);
          return res.status(500).json({ message: "Failed to login as guest" });
        }

        // Clear any existing messages for this new guest user
        await storage.clearMessages(guestUser.id);
        res.status(200).json(publicUser(guestUser));
      });
    } catch (error) {
      console.error("Guest login error:", error);
      res.status(500).json({ message: "Failed to create guest account" });
    }
  });

  // Middleware to ensure user is authenticated
  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    if (!req.isAuthenticated()) {
      return res.status(401).json({ message: "Unauthorized" });
    }
    // At this point req.user is guaranteed to exist
    if (!req.user) {
      return res.status(500).json({ message: "User not properly attached to request" });
    }
    // TypeScript will now understand that req.user is not null after this middleware
    next();
  };

  // ---- Conversations (saved chats) ----
  const MAX_CONVERSATIONS_PER_USER = 200;

  /** Reads a conversation id from text/number. Returns null when it isn't a positive whole number. */
  const parseConversationId = (value: unknown): number | null => {
    const parsed = conversationIdSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  };

  const validationMessage = (error: any) =>
    error?.issues?.map((i: any) => i.message).join(". ") || "Invalid request.";

  /** Finds one of the signed-in user's chats, or sends the 400/404 reply and returns null. */
  async function ownedConversation(req: Request, res: Response, rawId: unknown): Promise<Conversation | null> {
    const id = parseConversationId(rawId);
    if (id === null) {
      res.status(400).json({ message: "Invalid conversation id." });
      return null;
    }
    // Other people's chats look exactly like missing ones.
    const conversation = await storage.getConversation(req.user!.id, id);
    if (!conversation) {
      res.status(404).json({ message: "Conversation not found." });
      return null;
    }
    return conversation;
  }

  app.get("/api/conversations", requireAuth, async (req, res) => {
    try {
      res.json(await storage.getConversations(req.user!.id));
    } catch (error) {
      console.error("Error listing conversations:", error);
      res.status(500).json({ message: "Failed to fetch conversations" });
    }
  });

  app.post("/api/conversations", requireAuth, async (req, res) => {
    try {
      const { title } = createConversationSchema.parse(req.body ?? {});
      const existing = await storage.getConversations(req.user!.id);
      if (existing.length >= MAX_CONVERSATIONS_PER_USER) {
        return res.status(400).json({ message: `You can keep up to ${MAX_CONVERSATIONS_PER_USER} chats. Please delete some old ones first.` });
      }
      res.status(201).json(await storage.createConversation(req.user!.id, title));
    } catch (error: any) {
      if (error?.issues?.length) return res.status(400).json({ message: validationMessage(error) });
      console.error("Error creating conversation:", error);
      res.status(500).json({ message: "Failed to create conversation" });
    }
  });

  app.patch("/api/conversations/:id", requireAuth, async (req, res) => {
    try {
      const conversation = await ownedConversation(req, res, req.params.id);
      if (!conversation) return;
      const { title } = renameConversationSchema.parse(req.body ?? {});
      const updated = await storage.renameConversation(req.user!.id, conversation.id, title);
      if (!updated) return res.status(404).json({ message: "Conversation not found." });
      res.json(updated);
    } catch (error: any) {
      if (error?.issues?.length) return res.status(400).json({ message: validationMessage(error) });
      console.error("Error renaming conversation:", error);
      res.status(500).json({ message: "Failed to rename conversation" });
    }
  });

  app.delete("/api/conversations/:id", requireAuth, async (req, res) => {
    try {
      const conversation = await ownedConversation(req, res, req.params.id);
      if (!conversation) return;
      await storage.deleteConversation(req.user!.id, conversation.id);
      res.status(204).end();
    } catch (error) {
      console.error("Error deleting conversation:", error);
      res.status(500).json({ message: "Failed to delete conversation" });
    }
  });

  app.get("/api/conversations/:id/messages", requireAuth, async (req, res) => {
    try {
      const conversation = await ownedConversation(req, res, req.params.id);
      if (!conversation) return;
      res.json(await storage.getConversationMessages(req.user!.id, conversation.id));
    } catch (error) {
      console.error("Error fetching conversation messages:", error);
      res.status(500).json({ message: "Failed to fetch messages" });
    }
  });

  /** Messages for ?conversationId=, or the default conversation when it's missing. Replies with an error and returns null if not allowed. */
  async function messagesForRequest(req: Request, res: Response) {
    if (req.query.conversationId === undefined) {
      const conversation = (await storage.getConversations(req.user!.id))[0];
      return conversation ? storage.getConversationMessages(req.user!.id, conversation.id) : [];
    }
    const conversation = await ownedConversation(req, res, req.query.conversationId);
    return conversation ? storage.getConversationMessages(req.user!.id, conversation.id) : null;
  }

  // Message endpoints
  // Old clients (no conversationId) read and write the user's default conversation:
  // their most recently active chat (created on demand).
  app.get("/api/messages", requireAuth, async (req, res) => {
    try {
      // Reading never creates a chat: no chats yet means no messages yet.
      const conversation = (await storage.getConversations(req.user!.id))[0];
      res.json(conversation ? await storage.getConversationMessages(req.user!.id, conversation.id) : []);
    } catch (error) {
      console.error("Error fetching messages:", error);
      res.status(500).json({ message: "Failed to fetch messages" });
    }
  });

  app.post("/api/messages", requireAuth, chatLimiter, async (req, res) => {
    try {
      // Only "user" messages can be posted by the browser; assistant replies are written by the server.
      // Optional: which chat to send into. Without it, the user's default conversation is used.
      let conversationId: number;
      if (req.body?.conversationId === undefined || req.body?.conversationId === null) {
        conversationId = (await storage.getDefaultConversation(req.user!.id)).id;
      } else {
        const owned = await ownedConversation(req, res, req.body.conversationId);
        if (!owned) return;
        conversationId = owned.id;
      }
      const data = insertMessageSchema.parse({
        content: req.body?.content,
        role: "user",
        userId: req.user!.id, // Add user ID to the message
        conversationId,
      });
      if (data.content.trim().length === 0 || data.content.length > 8000) {
        return res.status(400).json({ message: "Messages must be between 1 and 8000 characters." });
      }

      if (req.body.getResponse) {
        await storage.createMessage(data);
        const history = await storage.getConversationMessages(req.user!.id, conversationId); // this chat only
        const recentMessages = history.slice(-10);

        // Handle file attachments
        let messageContent = data.content;
        let aiResponse: string;
        
        if (req.body.attachment) {
          const { name, type, url } = req.body.attachment;
          console.log(`Processing file attachment: ${name} (${type})`);
          console.log(`File URL in request: ${url}`);
          
          try {
            // For debugging, let's list all files in the uploads directory
            try {
              const files = await fs.readdir(getUploadsDir());
              console.log("Available files in uploads directory:", files);
            } catch (dirError) {
              console.error("Error reading uploads directory:", dirError);
            }
            
            // Get the full path of the uploaded file from the URL
            // Important: The URL will be in the format "/uploads/file-12345678.pdf"
            // We need to extract just the filename from the URL
            const fileName = path.basename(url);
            console.log(`Extracted filename from URL: ${fileName}`);
            
            // Check if the file exists directly in the uploads directory
            const filePath = path.join(getUploadsDir(), fileName);
            console.log(`Full file path to be processed: ${filePath}`);
            
            // Verify file exists before processing
            try {
              await fs.access(filePath);
              console.log(`File exists and is accessible: ${filePath}`);
            } catch (error) {
              const errorMessage = error instanceof Error ? error.message : String(error);
              console.error(`File not accessible: ${filePath}`);
              throw new Error(`File not found or not accessible: ${errorMessage}`);
            }
            
            // Process the file with Gemini based on the user's query
            const fileAnalysis = await processFileWithAI(filePath, type, data.content);
            
            // Generate response that includes the file analysis
            aiResponse = `I've analyzed the file you uploaded (${name}). Here's what I found:\n\n${fileAnalysis}\n\nIs there anything specific about this file you'd like to know?`;
            
            console.log("File processed successfully");
          } catch (fileError: any) {
            console.error("Error processing file:", fileError);
            aiResponse = `I'm having trouble analyzing the file you uploaded (${name}). Could you try uploading it again or perhaps in a different format?`;
          }
        } else {
          // Standard message processing without attachment
          console.log("Generating AI response for standard message...");
          aiResponse = await generateResponse(
            recentMessages.map(m => ({
              role: m.role,
              content: m.content
            }))
          );
        }

        // Keep the raw model response (older text post-processing introduced spacing errors)
        // Our text processor was causing problems by adding spaces
        const cleanedResponse = aiResponse;

        const assistantMessage = await storage.createMessage({
          content: cleanedResponse,
          role: "assistant",
          userId: req.user!.id, // Add userId to assistant message
          conversationId,
        });

        // Send JSON response regardless of the Accept header
        // We're handling the streaming in the client now
        // `conversation` is the updated chat (its title is set from the first message).
        const conversation = await storage.getConversation(req.user!.id, conversationId);
        res.json({ aiMessage: assistantMessage, conversation });
      } else {
        const message = await storage.createMessage(data);
        res.json(message);
      }
    } catch (error: any) {
      console.error("Error processing message:", error);
      if (error?.issues?.length) {
        return res.status(400).json({ message: "That message could not be sent. Please check it and try again." });
      }
      if (error instanceof AIServiceError) {
        // Gemini failed: send a real error status with a friendly message (no internal details).
        return res.status(error.status).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to process message" });
    }
  });

  // Preferences endpoints
  app.get("/api/preferences", requireAuth, async (req, res) => {
    try {
      const preferences = await storage.getUserPreferences(req.user!.id);
      res.json(preferences);
    } catch (error: any) {
      console.error("Error fetching preferences:", error);
      res.status(500).json({ message: "Failed to fetch preferences" });
    }
  });

  app.post("/api/preferences", requireAuth, async (req, res) => {
    try {
      const validatedData = insertPreferenceSchema.parse({
        ...req.body,
        userId: req.user!.id
      });

      const preferences = await storage.updateUserPreferences(req.user!.id, validatedData);
      res.json(preferences);
    } catch (error: any) {
      console.error("Error updating preferences:", error);
      if (error?.issues?.length) {
        return res.status(400).json({ message: "Invalid preferences." });
      }
      res.status(500).json({ message: "Failed to update preferences" });
    }
  });

  // File upload endpoint
  app.post("/api/upload", requireAuth, aiLimiter, (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: any) => {
      if (err) {
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return res.status(400).json({ message: tooBig ? "That file is too large (10 MB max)." : err.message || "Upload failed" });
      }
      next();
    });
  }, async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file uploaded" });
      }

      // Create public URL for the file
      const fileUrl = `/uploads/${req.file.filename}`;

      res.json({
        message: "File uploaded successfully",
        url: fileUrl,
        filename: req.file.filename
      });
    } catch (error: any) {
      console.error("Error uploading file:", error);
      res.status(500).json({ message: "Failed to upload file" });
    }
  });

  // Serve uploaded files
  // Only signed-in people can open uploaded files, and browsers are told to download them
  // (never to run them), so an uploaded file can't act as a web page.
  app.use('/uploads', requireAuth, express.static(getUploadsDir(), {
    index: false,
    setHeaders: (res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', 'attachment');
    },
  }));

  // Add route for converting guest account to full account
  app.post("/api/guest-to-full", requireAuth, async (req, res) => {
    try {
      if (!req.user!.isGuest) {
        return res.status(400).json({ message: "This account is already a full account." });
      }
      const { username, email, password } = guestToFullAccountSchema.parse(req.body);

      // Check if username or email already exists
      const existingUser = await storage.getUserByUsername(username);
      if (existingUser) {
        return res.status(400).json({ message: "Username already exists" });
      }

      const existingEmail = await storage.getUserByEmail(email);
      if (existingEmail) {
        return res.status(400).json({ message: "Email already exists" });
      }

      // Update the guest user with new information
      const user = req.user;
      const updatedUser = await storage.updateUser(user!.id, {
        username,
        email,
        password: await hashPassword(password),
        isGuest: false
      });

      res.json(publicUser(updatedUser));
    } catch (error: any) {
      console.error("Error converting guest account:", error);
      if (error?.issues?.length) {
        return res.status(400).json({ message: error.issues.map((i: any) => i.message).join(". ") });
      }
      res.status(500).json({ message: "Failed to convert guest account" });
    }
  });
  
  // Add route for analyzing uploaded files with AI
  app.post("/api/analyze-file", requireAuth, aiLimiter, async (req, res) => {
    try {
      const { filePath, fileType, userQuery } = req.body;
      
      if (!filePath || !fileType) {
        return res.status(400).json({ message: "File path and type are required" });
      }
      
      // The full path should include the uploads directory
      // Extract just the filename regardless of how the path was sent
      const fileName = path.basename(filePath);
      const fullPath = path.join(getUploadsDir(), fileName);
      
      console.log(`Analyzing file: ${fullPath}`);
      
      // Verify file exists before processing
      try {
        await fs.access(fullPath);
        console.log(`File exists check passed: ${fullPath}`);
      } catch (error) {
        console.error(`File not accessible: ${fullPath}`, error);
        return res.status(404).json({ message: "File not found or not accessible" });
      }
      
      // Process the file with Gemini
      const analysis = await processFileWithAI(fullPath, fileType, userQuery || '');
      
      res.json({ 
        message: "File analyzed successfully",
        analysis
      });
    } catch (error: any) {
      console.error("Error analyzing file:", error);
      res.status(500).json({ message: "Failed to analyze file" });
    }
  });

  // Add email update endpoint
  app.post("/api/user/update-email", requireAuth, async (req, res) => {
    try {
      const { email } = req.body;

      if (!email || !email.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
        return res.status(400).json({ message: "Please provide a valid email address" });
      }

      // Check if email is already in use
      const existingUser = await storage.getUserByEmail(email);
      if (existingUser && existingUser.id !== req.user?.id) {
        return res.status(400).json({ message: "This email address is already in use" });
      }

      const user = req.user;
      const updatedUser = await storage.updateUser(user!.id, {
        email
      });

      res.json(publicUser(updatedUser));
    } catch (error: any) {
      console.error("Error updating email:", error);
      res.status(500).json({ message: "Failed to update email address" });
    }
  });

  // Existing message endpoints (removed GPT-4o checks)
  app.get("/api/suggestions", requireAuth, aiLimiter, async (_req, res) => {
    try {
      const suggestions = await generateSuggestions();
      res.json(suggestions);
    } catch (error) {
      console.error("Error generating suggestions:", error);
      res.status(500).json({ message: "Failed to generate suggestions" });
    }
  });

  app.get("/api/summary", requireAuth, aiLimiter, async (req, res) => {
    try {
      const messages = await messagesForRequest(req, res); // this user's chat only
      if (!messages) return;
      const formattedMessages = messages.map(m => ({
        role: m.role,
        content: m.content
      }));

      if (formattedMessages.length === 0) {
        // Nothing to summarize yet: skip the AI call.
        return res.json({ summary: "Start chatting and a summary will appear here.", keyInsights: [] });
      }

      const summary = await generateSummary(formattedMessages);
      res.json(summary);
    } catch (error: any) {
      console.error("Error generating summary:", error);
      res.status(500).json({ message: "Failed to generate summary" });
    }
  });

  app.get("/api/topic-connections", requireAuth, aiLimiter, async (req, res) => {
    try {
      const messages = await messagesForRequest(req, res); // this user's chat only
      if (!messages) return;
      const formattedMessages = messages.map(m => ({
        role: m.role,
        content: m.content
      }));

      const analysis = await analyzeTopicConnections(formattedMessages);
      res.json(analysis);
    } catch (error: any) {
      console.error("Error analyzing topic connections:", error);
      res.status(500).json({ message: "Failed to analyze topic connections" });
    }
  });

  app.delete("/api/messages", requireAuth, async (req, res) => {
    try {
      // Clear the messages of the default conversation (or ?conversationId=). The chat itself stays.
      const conversation = req.query.conversationId === undefined
        ? (await storage.getConversations(req.user!.id))[0]
        : await ownedConversation(req, res, req.query.conversationId);
      if (req.query.conversationId !== undefined && !conversation) return;
      if (conversation) await storage.clearConversationMessages(req.user!.id, conversation.id);
      res.sendStatus(200);
    } catch (error) {
      console.error("Error clearing messages:", error);
      res.status(500).json({ message: "Failed to clear messages" });
    }
  });

  // Unknown API paths get a clear JSON 404 (instead of the web page).
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ message: "Not found" });
  });

  const httpServer = createServer(app);
  return httpServer;
}