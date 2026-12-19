import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import { Express } from "express";
import session from "express-session";
import { storage } from "./storage";
import { User as SelectUser, adminRegistrationSchema, insertUserSchema } from "@shared/schema";
import { hashPassword, comparePasswords, publicUser, safeEqual } from "./utils";
import { rateLimit } from "./rate-limit";

declare global {
  namespace Express {
    interface User extends SelectUser {}
  }
}

export function setupAuth(app: Express) {
  // Slow down password guessing / signup spam: 20 attempts per 10 minutes per IP.
  const authLimiter = rateLimit({ scope: "auth", windowMs: 10 * 60 * 1000, max: 20, message: "Too many attempts. Please wait a few minutes and try again." });

  if (!process.env.SESSION_SECRET) {
    throw new Error("SESSION_SECRET environment variable is required");
  }

  if (!process.env.ADMIN_CODE) {
    throw new Error("ADMIN_CODE environment variable is required for admin registration");
  }

  // Session middleware is configured once in server/index.ts (so it can share the session store).

  passport.use(
    new LocalStrategy(async (username, password, done) => {
      try {
        const user = await storage.getUserByUsername(username);
        if (!user || !(await comparePasswords(password, user.password))) {
          return done(null, false, { message: "Invalid username or password" });
        }
        return done(null, user);
      } catch (err) {
        return done(err);
      }
    }),
  );

  passport.serializeUser((user: Express.User, done) => {
    done(null, user.id);
  });

  passport.deserializeUser(async (id: number, done) => {
    try {
      const user = await storage.getUser(id);
      if (!user) {
        return done(null, false);
      }
      done(null, user);
    } catch (err) {
      done(err);
    }
  });

  app.use(passport.initialize());
  app.use(passport.session());

  // Admin registration endpoint
  app.post("/api/admin/register", authLimiter, async (req, res, next) => {
    try {
      const data = adminRegistrationSchema.parse(req.body);

      // Verify admin code
      if (!safeEqual(data.adminCode, process.env.ADMIN_CODE!)) {
        return res.status(403).json({ message: "Invalid admin code" });
      }

      const existingUser = await storage.getUserByUsername(data.username);
      if (existingUser) {
        return res.status(400).json({ message: "Username already exists" });
      }

      const hashedPassword = await hashPassword(data.password);
      const user = await storage.createUser({
        username: data.username,
        password: hashedPassword,
        isAdmin: true,
        isGuest: false,
      });

      req.login(user, (err) => {
        if (err) return next(err);
        res.status(201).json(publicUser(user));
      });
    } catch (error: any) {
      console.error("Admin registration error:", error);
      res.status(400).json({ message: friendlyError(error) });
    }
  });

  // Regular registration endpoint
  app.post("/api/register", authLimiter, async (req, res, next) => {
    try {
      const parsed = insertUserSchema.parse({
        username: typeof req.body?.username === "string" ? req.body.username.trim() : req.body?.username,
        password: req.body?.password,
      });
      const existingUser = await storage.getUserByUsername(parsed.username);
      if (existingUser) {
        return res.status(400).json({ message: "Username already exists" });
      }

      const hashedPassword = await hashPassword(parsed.password);
      const user = await storage.createUser({
        username: parsed.username,
        password: hashedPassword,
        isGuest: false,
      });

      req.login(user, (err) => {
        if (err) return next(err);
        res.status(201).json(publicUser(user));
      });
    } catch (error: any) {
      console.error("Registration error:", error);
      res.status(400).json({ message: friendlyError(error) });
    }
  });

  app.post("/api/login", authLimiter, (req, res, next) => {
    passport.authenticate("local", (err: unknown, user: Express.User | false, info?: { message?: string }) => {
      if (err) return next(err);
      if (!user) {
        return res.status(401).json({ message: info?.message || "Invalid username or password" });
      }
      req.login(user, (err) => {
        if (err) return next(err);
        res.status(200).json(publicUser(user));
      });
    })(req, res, next);
  });

  app.post("/api/logout", (req, res, next) => {
    req.logout((err) => {
      if (err) return next(err);
      res.sendStatus(200);
    });
  });

  app.get("/api/user", (req, res) => {
    // Signed out is a normal answer, not an error: reply 200 with null so the browser console stays clean.
    res.setHeader("Cache-Control", "no-store");
    if (!req.isAuthenticated()) return res.json(null);
    res.json(publicUser(req.user!));
  });
}

/** Turn zod validation errors into one readable sentence; hide anything unexpected. */
function friendlyError(error: any): string {
  if (error?.issues?.length) {
    return error.issues
      .map((i: any) => {
        const field = i.path?.[i.path.length - 1];
        // Zod's default for a missing field is just "Required"; say which one.
        if ((i.message === "Required" || (i.code === "invalid_type" && i.message.includes("received undefined"))) && typeof field === "string") {
          return `${field.charAt(0).toUpperCase()}${field.slice(1)} is required`;
        }
        return i.message;
      })
      .join(". ");
  }
  return "Something went wrong. Please try again.";
}
