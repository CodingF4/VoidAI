import { DEFAULT_CONVERSATION_TITLE, type Conversation, type Message, type InsertMessage, type User, type InsertUser, type Preference, type InsertPreference } from "@shared/schema";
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
  sessionStore: session.Store;
}

/** Chat title from the first user message: whitespace tidied, cut at ~40 characters. */
export function titleFromMessage(content: string): string {
  const text = content.replace(/\s+/g, " ").trim();
  if (!text) return DEFAULT_CONVERSATION_TITLE;
  if (text.length <= 40) return text;
  const cut = text.slice(0, 40);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 20 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

export class MemStorage implements IStorage {
  private messages: Map<number, Message>;
  private conversations: Map<number, Conversation>;
  private users: Map<number, User>;
  private preferences: Map<number, Preference>;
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
}

export const storage = new MemStorage();