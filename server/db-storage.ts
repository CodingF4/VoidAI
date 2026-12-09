import { and, asc, desc, eq, lt, notInArray } from "drizzle-orm";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import {
  conversations,
  messages,
  preferences,
  uploads,
  users,
  DEFAULT_CONVERSATION_TITLE,
  type Conversation,
  type InsertMessage,
  type InsertPreference,
  type InsertUser,
  type Message,
  type InsertUpload,
  type Preference,
  type Upload,
  type User,
} from "@shared/schema";
import { getDb, getPool, isTransientDbError } from "./db";
import { titleFromMessage } from "./conversation-utils";
import type { IStorage } from "./storage";

const PgSessionStore = connectPgSimple(session);

/** IStorage backed by Postgres (Neon). Same behavior as MemStorage, but shared by every instance. */
export class DbStorage implements IStorage {
  private db = getDb();
  sessionStore: session.Store;

  constructor() {
    this.sessionStore = new PgSessionStore({
      pool: getPool(),
      tableName: "session",
      // The table comes from our migrations (see ensureSchema in db.ts).
      createTableIfMissing: false,
      // No background timer in serverless: expired sessions are cleaned up on startup (see ensureSchema).
      pruneSessionInterval: false,
    });
    makeSessionStoreResilient(this.sessionStore);
  }

  async getUser(id: number): Promise<User | undefined> {
    const [user] = await this.db.select().from(users).where(eq(users.id, id));
    return user;
  }

  async getUserByUsername(username: string): Promise<User | undefined> {
    const [user] = await this.db.select().from(users).where(eq(users.username, username));
    return user;
  }

  async getUserByEmail(email: string): Promise<User | undefined> {
    const [user] = await this.db.select().from(users).where(eq(users.email, email));
    return user;
  }

  async createUser(insertUser: InsertUser & { isAdmin?: boolean }): Promise<User> {
    const [user] = await this.db
      .insert(users)
      .values({
        username: insertUser.username,
        email: insertUser.email || null,
        password: insertUser.password,
        isGuest: insertUser.isGuest !== undefined ? insertUser.isGuest : true,
        isAdmin: insertUser.isAdmin === true,
        createdAt: new Date(), // explicit, so it never depends on the database server's time zone
      })
      .returning();
    return user;
  }

  async updateUser(id: number, updates: Partial<User>): Promise<User> {
    const { id: _id, ...changes } = updates;
    const [user] = await this.db.update(users).set(changes).where(eq(users.id, id)).returning();
    if (!user) throw new Error("User not found");
    return user;
  }

  async getMessages(userId: number): Promise<Message[]> {
    return this.db
      .select()
      .from(messages)
      .where(eq(messages.userId, userId))
      .orderBy(asc(messages.timestamp), asc(messages.id));
  }

  async createMessage(insertMessage: InsertMessage): Promise<Message> {
    const userId = insertMessage.userId || 1;
    // Messages without a conversationId go to the user's default conversation.
    const conversationId = insertMessage.conversationId ?? (await this.getDefaultConversation(userId)).id;
    return this.db.transaction(async (tx) => {
      const [conversation] = await tx
        .select()
        .from(conversations)
        .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
        .for("update");
      if (!conversation) throw new Error("Conversation not found");

      const now = new Date();
      const [message] = await tx
        .insert(messages)
        .values({
          content: insertMessage.content,
          role: insertMessage.role,
          userId,
          conversationId,
          timestamp: now,
        })
        .returning();

      // Bump the chat to the top of the list, and name it after the first user message.
      let title = conversation.title;
      if (message.role === "user" && title === DEFAULT_CONVERSATION_TITLE) {
        const earlier = await tx
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.conversationId, conversationId), eq(messages.role, "user")))
          .limit(2);
        if (earlier.length === 1) title = titleFromMessage(message.content);
      }
      await tx.update(conversations).set({ title, updatedAt: now }).where(eq(conversations.id, conversationId));
      return message;
    });
  }

  async createUpload(upload: InsertUpload): Promise<Upload> {
    const [row] = await this.db.insert(uploads).values(upload).returning();
    return row;
  }

  async getUpload(userId: number, id: string): Promise<Upload | undefined> {
    const [row] = await this.db.select().from(uploads).where(and(eq(uploads.id, id), eq(uploads.userId, userId))).limit(1);
    return row;
  }

  async pruneUploads(userId: number, olderThan: Date, keepNewest: number): Promise<void> {
    // Everyone's expired files, then anything beyond this user's newest `keepNewest`.
    await this.db.delete(uploads).where(lt(uploads.createdAt, olderThan));
    const newest = await this.db
      .select({ id: uploads.id })
      .from(uploads)
      .where(eq(uploads.userId, userId))
      .orderBy(desc(uploads.createdAt), desc(uploads.id))
      .limit(keepNewest);
    if (newest.length < keepNewest) return;
    await this.db.delete(uploads).where(and(eq(uploads.userId, userId), notInArray(uploads.id, newest.map((r) => r.id))));
  }

  async clearMessages(userId: number): Promise<void> {
    await this.db.delete(messages).where(eq(messages.userId, userId));
  }

  async getConversations(userId: number): Promise<Conversation[]> {
    return this.db
      .select()
      .from(conversations)
      .where(eq(conversations.userId, userId))
      .orderBy(desc(conversations.updatedAt), desc(conversations.id));
  }

  async getConversation(userId: number, id: number): Promise<Conversation | undefined> {
    // Someone else's chat looks exactly like a chat that doesn't exist.
    const [conversation] = await this.db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
    return conversation;
  }

  async createConversation(userId: number, title?: string): Promise<Conversation> {
    const now = new Date();
    const [conversation] = await this.db
      .insert(conversations)
      .values({ userId, title: title?.trim() || DEFAULT_CONVERSATION_TITLE, createdAt: now, updatedAt: now })
      .returning();
    return conversation;
  }

  async renameConversation(userId: number, id: number, title: string): Promise<Conversation | undefined> {
    const [conversation] = await this.db
      .update(conversations)
      .set({ title, updatedAt: new Date() })
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
      .returning();
    return conversation;
  }

  async deleteConversation(userId: number, id: number): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [conversation] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
      if (!conversation) return false;
      await tx.delete(messages).where(eq(messages.conversationId, id));
      await tx.delete(conversations).where(eq(conversations.id, id));
      return true;
    });
  }

  async getConversationMessages(userId: number, conversationId: number): Promise<Message[]> {
    return this.db
      .select()
      .from(messages)
      .where(and(eq(messages.userId, userId), eq(messages.conversationId, conversationId)))
      .orderBy(asc(messages.timestamp), asc(messages.id));
  }

  async clearConversationMessages(userId: number, conversationId: number): Promise<void> {
    await this.db
      .delete(messages)
      .where(and(eq(messages.userId, userId), eq(messages.conversationId, conversationId)));
  }

  async getDefaultConversation(userId: number): Promise<Conversation> {
    const existing = (await this.getConversations(userId))[0];
    return existing ?? (await this.createConversation(userId));
  }

  async getUserPreferences(userId: number): Promise<Preference> {
    const [existing] = await this.db.select().from(preferences).where(eq(preferences.userId, userId));
    if (existing) return existing;
    // Create default preferences for new users (two requests at once can't create two rows).
    await this.db.insert(preferences).values({ userId, createdAt: new Date(), updatedAt: new Date() }).onConflictDoNothing({ target: preferences.userId });
    const [created] = await this.db.select().from(preferences).where(eq(preferences.userId, userId));
    return created;
  }

  async updateUserPreferences(userId: number, newPrefs: InsertPreference): Promise<Preference> {
    await this.getUserPreferences(userId);
    const { userId: _userId, ...changes } = newPrefs;
    const [updated] = await this.db
      .update(preferences)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(preferences.userId, userId))
      .returning();
    return updated;
  }
}

/**
 * Retries session-store reads/writes a few times when the failure looks transient (database waking up,
 * dropped connection). The pool itself also retries opening connections, so this is a second layer.
 * A failure that survives the retries is passed on (the request fails) rather than silently treated
 * as "logged out", which could log people out by mistake.
 */
function makeSessionStoreResilient(store: session.Store) {
  const delays = [300, 900, 2000];
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  for (const method of ["get", "set", "destroy", "touch"] as const) {
    const original = (store as any)[method];
    if (typeof original !== "function") continue;
    (store as any)[method] = function (this: unknown, ...args: any[]) {
      const callback = typeof args[args.length - 1] === "function" ? args.pop() : undefined;
      const attempt = async (n: number): Promise<void> => {
        try {
          const result = await new Promise((resolve, reject) => {
            original.call(this, ...args, (err: unknown, value: unknown) => (err ? reject(err) : resolve(value)));
          });
          callback?.(null, result);
        } catch (error) {
          if (n < delays.length && isTransientDbError(error)) {
            await sleep(delays[n]);
            return attempt(n + 1);
          }
          console.error(`Session store ${method} failed:`, (error as Error)?.message);
          callback?.(error);
        }
      };
      void attempt(0);
    };
  }
}
