import { scrypt, randomBytes, timingSafeEqual } from "crypto";
import { promisify } from "util";
import path from "path";
import type { User } from "@shared/schema";

const scryptAsync = promisify(scrypt);

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${buf.toString("hex")}.${salt}`;
}

export async function comparePasswords(supplied: string, stored: string): Promise<boolean> {
  const [hashed, salt] = stored.split(".");
  if (!hashed || !salt) return false;
  const hashedBuf = Buffer.from(hashed, "hex");
  const suppliedBuf = (await scryptAsync(supplied, salt, 64)) as Buffer;
  return hashedBuf.length === suppliedBuf.length && timingSafeEqual(hashedBuf, suppliedBuf);
}

/** Local disk in development; /tmp on Vercel (ephemeral, but writable). */
export function getUploadsDir(): string {
  if (process.env.VERCEL || process.env.UPLOADS_DIR) {
    return process.env.UPLOADS_DIR || path.join("/tmp", "uploads");
  }
  return path.join(process.cwd(), "uploads");
}

/** Never send the password hash to the browser. */
export function publicUser(user: User): Omit<User, "password"> {
  const { password: _password, ...rest } = user;
  return rest;
}

/** Compare two secrets without leaking timing information. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
