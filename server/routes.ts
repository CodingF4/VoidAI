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
import { hashPassword, publicUser } from './utils';
import { rateLimit, LimitError } from './rate-limit';


// File types people can upload, and the file extension used in their download link.
// Images and PDFs are sent to Gemini as-is; text files are sent as text.
const ALLOWED_UPLOAD_TYPES: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
};

// Vercel functions accept request bodies up to 4.5 MB, so 4 MB (plus form overhead) is the real ceiling.
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
// Uploaded files are kept for a week, and each person keeps their newest 20.
const UPLOAD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const UPLOADS_PER_USER = 20;

// Files are held in memory just long enough to save them in the database (nothing is written to disk).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype in ALLOWED_UPLOAD_TYPES) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only images (PNG, JPG, GIF, WebP), PDFs and text files (.txt, .md, .csv) are allowed.'));
    }
  }
});

/** Check the file's first bytes really match what it claims to be (so a renamed file can't pose as an image). */
function looksLikeClaimedType(mimeType: string, data: Buffer): boolean {
  const starts = (...bytes: number[]) => bytes.every((b, i) => data[i] === b);
  switch (mimeType) {
    case 'image/png': return starts(0x89, 0x50, 0x4e, 0x47);
    case 'image/jpeg': return starts(0xff, 0xd8, 0xff);
    case 'image/gif': return starts(0x47, 0x49, 0x46, 0x38);
    case 'image/webp': return data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP';
    case 'application/pdf': return data.subarray(0, 5).toString('latin1') === '%PDF-';
    default: return !data.includes(0); // text files must not contain binary zero bytes
  }
}

/** "/uploads/file-abc123.png" (or just the name) -> "file-abc123", or null if it isn't one of our names. */
function uploadIdFromUrl(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  const id = path.parse(path.basename(url.split('?')[0])).name;
  return /^file-[0-9a-f]{32}$/.test(id) ? id : null;
}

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
  const guestLimiter = rateLimit({ scope: "guest", windowMs: 60 * 60 * 1000, max: 30, message: "Too many guest sessions from this network. Please try again later." });
  const chatLimiter = rateLimit({ scope: "chat",
    windowMs: 10 * 60 * 1000,
    max: 60,
    key: (req) => `u${req.user?.id ?? req.ip}`,
    message: "You're sending messages very quickly. Please wait a minute and try again.",
  });
  const aiLimiter = rateLimit({ scope: "ai",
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
          const { name, url } = req.body.attachment;
          console.log(`Processing file attachment: ${typeof name === 'string' ? name.slice(0, 100) : '(no name)'}`);

          try {
            // The file lives in the database, and only its owner can use it. The file type comes from
            // what we saved at upload time, not from what the browser says now.
            const id = uploadIdFromUrl(url);
            const file = id ? await storage.getUpload(req.user!.id, id) : undefined;
            if (!file) {
              throw new Error("Uploaded file not found for this user");
            }

            const fileAnalysis = await processFileWithAI({ data: file.data, mimeType: file.mimeType, filename: file.filename }, data.content);

            // Generate response that includes the file analysis
            aiResponse = `I've analyzed the file you uploaded (${file.filename}). Here's what I found:\n\n${fileAnalysis}\n\nIs there anything specific about this file you'd like to know?`;

            console.log("File processed successfully");
          } catch (fileError: any) {
            if (fileError instanceof LimitError) throw fileError;
            console.error("Error processing file:", fileError);
            aiResponse = `I'm having trouble analyzing the file you uploaded (${typeof name === 'string' ? name.slice(0, 100) : 'file'}). Could you try uploading it again or perhaps in a different format?`;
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
      if (error instanceof LimitError) return error.send(res);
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

  // File upload endpoint: the file's bytes are saved in the database (not on the server's disk).
  app.post("/api/upload", requireAuth, aiLimiter, (req: Request, res: Response, next: NextFunction) => {
    upload.single('file')(req, res, (err: any) => {
      if (err) {
        const tooBig = err.code === 'LIMIT_FILE_SIZE';
        return res.status(tooBig ? 413 : 400).json({ message: tooBig ? "That file is too large (4 MB max)." : err.message || "Upload failed" });
      }
      next();
    });
  }, async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file uploaded" });
      }
      if (req.file.size === 0) {
        return res.status(400).json({ message: "That file is empty." });
      }
      if (!looksLikeClaimedType(req.file.mimetype, req.file.buffer)) {
        return res.status(400).json({ message: "That file doesn't look like the type it claims to be." });
      }

      const id = `file-${crypto.randomBytes(16).toString("hex")}`;
      const filename = `${id}${ALLOWED_UPLOAD_TYPES[req.file.mimetype]}`;
      // Browsers send non-ASCII names as latin1 bytes inside multipart: turn them back into text.
      const originalName = Buffer.from(req.file.originalname || "file", "latin1").toString("utf8").slice(0, 200) || "file";
      await storage.createUpload({
        id,
        userId: req.user!.id,
        filename: originalName,
        mimeType: req.file.mimetype,
        size: req.file.size,
        data: req.file.buffer,
      });

      // Housekeeping (best effort): drop week-old files and keep each person's newest 20.
      storage.pruneUploads(req.user!.id, new Date(Date.now() - UPLOAD_MAX_AGE_MS), UPLOADS_PER_USER)
        .catch((e) => console.error("Upload cleanup failed:", e?.message));

      res.json({
        message: "File uploaded successfully",
        url: `/uploads/${filename}`,
        filename,
      });
    } catch (error: any) {
      console.error("Error uploading file:", error);
      res.status(500).json({ message: "Failed to upload file" });
    }
  });

  // Download an uploaded file. Only its owner can open it, and browsers are told to download it
  // (never to run it), so an uploaded file can't act as a web page.
  app.get('/uploads/:name', requireAuth, async (req, res) => {
    try {
      const id = uploadIdFromUrl(req.params.name);
      const file = id ? await storage.getUpload(req.user!.id, id) : undefined;
      if (!file) return res.status(404).json({ message: "File not found" });
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Length', String(file.data.length));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(file.data);
    } catch (error) {
      console.error("Error reading upload:", error);
      res.status(500).json({ message: "Failed to read file" });
    }
  });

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
      const { filePath, userQuery } = req.body;
      const id = uploadIdFromUrl(filePath);
      if (!id) {
        return res.status(400).json({ message: "File path is required" });
      }
      const file = await storage.getUpload(req.user!.id, id);
      if (!file) {
        return res.status(404).json({ message: "File not found or not accessible" });
      }

      const analysis = await processFileWithAI({ data: file.data, mimeType: file.mimeType, filename: file.filename }, typeof userQuery === 'string' ? userQuery : '');

      res.json({
        message: "File analyzed successfully",
        analysis
      });
    } catch (error: any) {
      if (error instanceof LimitError) return error.send(res);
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
      if (error instanceof LimitError) return error.send(res);
      console.error("Error generating suggestions:", error);
      res.status(500).json({ message: "Failed to generate suggestions" });
    }
  });

  // Summaries are remembered per chat until a new message arrives, so reopening the sidebar (or a
  // quick retry) doesn't ask Gemini again. Only successes are remembered.
  const summaryCache = new Map<string, { summary: string; keyInsights: string[] }>();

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

      const last = messages[messages.length - 1];
      const cacheKey = `${req.user!.id}:${last.conversationId ?? 0}:${last.id}:${messages.length}`;
      const cached = summaryCache.get(cacheKey);
      if (cached) return res.json(cached);

      const summary = await generateSummary(formattedMessages);
      if (summaryCache.size >= 200) summaryCache.delete(summaryCache.keys().next().value as string);
      summaryCache.set(cacheKey, summary);
      res.json(summary);
    } catch (error: any) {
      if (error instanceof LimitError) return error.send(res);
      console.error("Error generating summary:", error);
      if (error instanceof AIServiceError) {
        return res.status(error.status).json({ message: error.message });
      }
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
      if (error instanceof LimitError) return error.send(res);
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