import { pgTable, text, serial, timestamp, integer, boolean, index, varchar, json, customType } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  email: text("email").unique(),
  password: text("password").notNull(),
  isGuest: boolean("is_guest").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  isAdmin: boolean("is_admin").default(false).notNull(),
});

// A saved chat ("conversation"). Every message belongs to one conversation.
export const conversations = pgTable("conversations", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull(),
  title: text("title").default("New chat").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [index("conversations_user_updated_idx").on(table.userId, table.updatedAt)]);

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  content: text("content").notNull(),
  role: text("role", { enum: ["user", "assistant"] }).notNull(),
  timestamp: timestamp("timestamp").defaultNow().notNull(),
  userId: integer("user_id").references(() => users.id).notNull(),
  // Which chat this message belongs to (null only for very old rows saved before multi-chat).
  // Deleting a chat deletes its messages.
  conversationId: integer("conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
}, (table) => [index("messages_conversation_idx").on(table.conversationId, table.timestamp)]);

// Raw bytes (Postgres "bytea"), returned as a Node Buffer.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// Files people upload to analyze. The bytes live in Postgres (not on disk) because each Vercel
// request can run on a different server, and a server's disk is not shared or permanent.
export const uploads = pgTable("uploads", {
  id: text("id").primaryKey(), // random, unguessable ("file-" + 32 hex characters)
  userId: integer("user_id").references(() => users.id).notNull(),
  filename: text("filename").notNull(), // the name the person gave the file
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [index("uploads_user_created_idx").on(table.userId, table.createdAt)]);

// Login sessions (used by connect-pg-simple, so logins survive across Vercel instances).
export const sessions = pgTable("session", {
  sid: varchar("sid").primaryKey(),
  sess: json("sess").notNull(),
  expire: timestamp("expire", { precision: 6 }).notNull(),
}, (table) => [index("session_expire_idx").on(table.expire)]);

// User preferences table
export const preferences = pgTable("preferences", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id).notNull().unique(),
  colorScheme: text("color_scheme", { enum: ["default", "professional", "vibrant"] }).default("default").notNull(),
  fontSize: text("font_size", { enum: ["small", "medium", "large"] }).default("medium").notNull(),
  spacing: text("spacing", { enum: ["compact", "comfortable", "spacious"] }).default("comfortable").notNull(),
  messageLayout: text("message_layout", { enum: ["modern", "classic"] }).default("modern").notNull(),
  sidebarVisible: boolean("sidebar_visible").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// User schemas
export const insertUserSchema = createInsertSchema(users)
  .extend({
    password: z.string().min(6, "Password must be at least 6 characters"),
    username: z.string().min(3, "Username must be at least 3 characters"),
    email: z.string().email("Please enter a valid email address").optional(),
    isGuest: z.boolean().optional(),
  })
  .omit({
    id: true,
    createdAt: true,
    isAdmin: true,
  });

// Special admin registration schema with admin code
export const adminRegistrationSchema = insertUserSchema.extend({
  adminCode: z.string().min(1, "Admin code is required"),
});

// Message schemas
export const insertMessageSchema = createInsertSchema(messages).pick({
  content: true,
  role: true,
  userId: true,
  conversationId: true,
});

// Conversation schemas
export const DEFAULT_CONVERSATION_TITLE = "New chat";
export const MAX_CONVERSATION_TITLE_LENGTH = 100;
const conversationTitleSchema = z
  .string({ error: "Title must be text" })
  .trim()
  .min(1, "Title can't be empty")
  .max(MAX_CONVERSATION_TITLE_LENGTH, `Title must be at most ${MAX_CONVERSATION_TITLE_LENGTH} characters`);
export const createConversationSchema = z.object({ title: conversationTitleSchema.optional() });
export const renameConversationSchema = z.object({ title: conversationTitleSchema });
export const conversationIdSchema = z.coerce.number().int().positive();

// Preference schemas
export const insertPreferenceSchema = createInsertSchema(preferences)
  .omit({
    id: true,
    createdAt: true,
    updatedAt: true
  });

// Export types
export type InsertUser = z.infer<typeof insertUserSchema>;
export type AdminRegistration = z.infer<typeof adminRegistrationSchema>;
export type User = typeof users.$inferSelect;
export type InsertMessage = z.infer<typeof insertMessageSchema>;
export type Message = typeof messages.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Upload = typeof uploads.$inferSelect;
export type InsertUpload = typeof uploads.$inferInsert;
export type InsertPreference = z.infer<typeof insertPreferenceSchema>;
export type Preference = typeof preferences.$inferSelect;

// Schema for converting guest account to full account
export const guestToFullAccountSchema = z.object({
  username: z.string().min(3, "Username must be at least 3 characters"),
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});
export const requestLimits = pgTable("request_limits", {
  bucket: text("bucket").primaryKey(),
  hits: integer("hits").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, table => [index("request_limits_expiry_idx").on(table.expiresAt)]);
