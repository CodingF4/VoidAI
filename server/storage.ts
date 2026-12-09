import { DEFAULT_CONVERSATION_TITLE, type Upload, type InsertUpload, type Conversation, type Message, type InsertMessage, type User, type InsertUser, type Preference, type InsertPreference } from "@shared/schema";
import { titleFromMessage } from "./conversation-utils";
import { hasDatabase } from "./db";
import { DbStorage } from "./db-storage";
import session from "express-session";
import createMemoryStore from "memorystore";

const MemoryStore = createMemoryStore(session);

export interface IStorage {
  getUser(id: number): Promise<User | undefined>;
  getUserByUsername(username: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  createUser(user: InsertUser & { isAdmin?: boolean }): Promise<User>;
  updateUser(id: number, updates: Partial<User>): Promise<User>;
  getMessages(userId: number): Promise<Message[]>;
  createMessage(message: InsertMessage): Promise<Message>;
  clearMessages(userId: number): Promise<void>;
  // Conversations (saved chats). Every method is scoped to the owning user.
  getConversations(userId: number): Promise<Conversation[]>;
  getConversation(userId: number, id: number): Promise<Conversation | undefined>;
  createConversation(userId: number, title?: string): Promise<Conversation>;
  renameConversation(userId: number, id: number, title: string): Promise<Conversation | undefined>;
  deleteConversation(userId: number, id: number): Promise<boolean>;
  getConversationMessages(userId: number, conversationId: number): Promise<Message[]>;
  clearConversationMessages(userId: number, conversationId: number): Promise<void>;
  /** The chat that old clients (no conversationId) use: the most recently updated one, created on demand. */
  getDefaultConversation(userId: number): Promise<Conversation>;
  getUserPreferences(userId: number): Promise<Preference>;
  updateUserPreferences(userId: number, preferences: InsertPreference): Promise<Preference>;
  // Uploaded files (bytes are stored in Postgres, or in memory without a database).
  createUpload(upload: InsertUpload): Promise<Upload>;
  /** The file, only if it belongs to this user. */
  getUpload(userId: number, id: string): Promise<Upload | undefined>;
  /** Housekeeping: delete uploads older than `olderThan`, and keep only this user's newest `keepNewest`. */
  pruneUploads(userId: number, olderThan: Date, keepNewest: number): Promise<void>;
  sessionStore: session.Store;
}

export class MemStorage implements IStorage {
  private messages: Map<number, Message>;
  private conversations: Map<number, Conversation>;
  private users: Map<number, User>;
  private preferences: Map<number, Preference>;
  private uploads: Map<string, Upload> = new Map();
  currentId: number;
  sessionStore: session.Store;

  constructor() {
    this.messages = new Map();
    this.conversations = new Map();
    this.users = new Map();
    this.preferences = new Map();
    this.currentId = 1;
    this.sessionStore = new MemoryStore({
      checkPeriod: 86400000, // Prune expired entries every 24h
    });
  }

  async getUser(id: number): Promise<User | undefined> {
    return this.users.get(id);
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    return Array.from(this.users.values()).find(
      (user) => user.username === username
    );
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    return Array.from(this.users.values()).find(
      (user) => user.email === email
    );
  }

  async createUser(insertUser: InsertUser & { isAdmin?: boolean }): Promise<User> {
    const id = this.currentId++;
    const user: User = {
      id,
      username: insertUser.username,
      email: insertUser.email || null,
      password: insertUser.password,
      isGuest: insertUser.isGuest !== undefined ? insertUser.isGuest : true,
      isAdmin: insertUser.isAdmin === true,
      createdAt: new Date(),
    };
    this.users.set(id, user);
    return user;
  }

  async updateUser(id: number, updates: Partial<User>): Promise<User> {
    const user = await this.getUser(id);
    if (!user) {
      throw new Error('User not found');
    }

    const updatedUser = {
      ...user,
      ...updates,
    };

    this.users.set(id, updatedUser);
    return updatedUser;
  }

  async getMessages(userId: number): Promise<Message[]> {
    // Filter messages by userId
    return Array.from(this.messages.values())
      .filter(message => message.userId === userId)
      .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  }

  async createMessage(insertMessage: InsertMessage): Promise<Message> {
    const id = this.currentId++;
    const userId = insertMessage.userId || 1; // Use provided userId or default to 1
    // Messages without a conversationId go to the user's default conversation.
    let conversationId = insertMessage.conversationId ?? undefined;
    if (conversationId === undefined) {
      conversationId = (await this.getDefaultConversation(userId)).id;
    } else if (!(await this.getConversation(userId, conversationId))) {
      throw new Error("Conversation not found");
    }
    const message: Message = {
      ...insertMessage,
      id,
      timestamp: new Date(),
      userId,
      conversationId,
    };
    this.messages.set(id, message);
    // Bump the chat so it sorts to the top of the list, and name it after the first user message.
    const conversation = this.conversations.get(conversationId)!;
    const isFirstUserMessage =
      message.role === "user" &&
      !Array.from(this.messages.values()).some(
        (m) => m.conversationId === conversationId && m.role === "user" && m.id !== id,
      );
    this.conversations.set(conversationId, {
      ...conversation,
      title:
        isFirstUserMessage && conversation.title === DEFAULT_CONVERSATION_TITLE
          ? titleFromMessage(message.content)
          : conversation.title,
      updatedAt: new Date(),
    });
    return message;
  }

  async clearMessages(userId: number): Promise<void> {
    // Only clear messages for the specific user
    const messageEntries = Array.from(this.messages.entries());
    for (const [id, message] of messageEntries) {
      if (message.userId === userId) {
        this.messages.delete(id);
      }
    }
  }

  async getConversations(userId: number): Promise<Conversation[]> {
    // Newest activity first (ids break ties: later chats first).
    return Array.from(this.conversations.values())
      .filter((c) => c.userId === userId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.id - a.id);
  }

  async getConversation(userId: number, id: number): Promise<Conversation | undefined> {
    const conversation = this.conversations.get(id);
    // Someone else's chat looks exactly like a chat that doesn't exist.
    return conversation && conversation.userId === userId ? conversation : undefined;
  }

  async createConversation(userId: number, title?: string): Promise<Conversation> {
    const now = new Date();
    const conversation: Conversation = {
      id: this.currentId++,
      userId,
      title: title?.trim() || DEFAULT_CONVERSATION_TITLE,
      createdAt: now,
      updatedAt: now,
    };
    this.conversations.set(conversation.id, conversation);
    return conversation;
  }

  async renameConversation(userId: number, id: number, title: string): Promise<Conversation | undefined> {
    const conversation = await this.getConversation(userId, id);
    if (!conversation) return undefined;
    const updated = { ...conversation, title, updatedAt: new Date() };
    this.conversations.set(id, updated);
    return updated;
  }

  async deleteConversation(userId: number, id: number): Promise<boolean> {
    if (!(await this.getConversation(userId, id))) return false;
    await this.clearConversationMessages(userId, id);
    this.conversations.delete(id);
    return true;
  }

  async getConversationMessages(userId: number, conversationId: number): Promise<Message[]> {
    return Array.from(this.messages.values())
      .filter((m) => m.userId === userId && m.conversationId === conversationId)
      .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime() || a.id - b.id);
  }

  async clearConversationMessages(userId: number, conversationId: number): Promise<void> {
    for (const [id, message] of Array.from(this.messages.entries())) {
      if (message.userId === userId && message.conversationId === conversationId) {
        this.messages.delete(id);
      }
    }
  }

  async getDefaultConversation(userId: number): Promise<Conversation> {
    const existing = (await this.getConversations(userId))[0];
    return existing ?? (await this.createConversation(userId));
  }

  async getUserPreferences(userId: number): Promise<Preference> {
    const existingPrefs = this.preferences.get(userId);
    if (existingPrefs) {
      return existingPrefs;
    }

    // Create default preferences for new users 
    const defaultPrefs: Preference = {
      id: this.currentId++,
      userId,
      colorScheme: "default",
      fontSize: "medium",
      spacing: "comfortable",
      messageLayout: "modern",
      sidebarVisible: true,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    this.preferences.set(userId, defaultPrefs);
    return defaultPrefs;
  }

  async updateUserPreferences(userId: number, newPrefs: InsertPreference): Promise<Preference> {
    const existingPrefs = await this.getUserPreferences(userId);

    const updatedPrefs: Preference = {
      ...existingPrefs,
      ...newPrefs,
      updatedAt: new Date()
    };

    this.preferences.set(userId, updatedPrefs);
    return updatedPrefs;
  }

  async createUpload(upload: InsertUpload): Promise<Upload> {
    const row: Upload = { ...upload, createdAt: upload.createdAt ?? new Date() };
    this.uploads.set(row.id, row);
    return row;
  }

  async getUpload(userId: number, id: string): Promise<Upload | undefined> {
    const row = this.uploads.get(id);
    return row && row.userId === userId ? row : undefined;
  }

  async pruneUploads(userId: number, olderThan: Date, keepNewest: number): Promise<void> {
    const mine = Array.from(this.uploads.values()).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    let kept = 0;
    for (const row of mine) {
      if (row.createdAt < olderThan) {
        this.uploads.delete(row.id);
      } else if (row.userId === userId && ++kept > keepNewest) {
        this.uploads.delete(row.id);
      }
    }
  }
}

// Postgres (Neon) when DATABASE_URL is set; in-memory otherwise (local dev, or no database yet).
export const storage: IStorage = hasDatabase ? new DbStorage() : new MemStorage();