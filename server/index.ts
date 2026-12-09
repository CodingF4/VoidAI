import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { setupVite, serveStatic, log } from "./vite";
import session from "express-session";
import { storage } from "./storage";
import { hasDatabase, ensureSchema } from "./db";
import { AIServiceError } from "./gemini";

// Vercel does not always set NODE_ENV for functions, so treat Vercel as production
const isVercel = Boolean(process.env.VERCEL);
if (isVercel && !process.env.NODE_ENV) {
  process.env.NODE_ENV = "production";
}

// Verify required environment variables
if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET environment variable is not set");
}

if (!process.env.ADMIN_CODE) {
  throw new Error("ADMIN_CODE environment variable is required");
}

log("Initializing Express application...");
const app = express();

if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

// Chat messages and file text can be long, but 1 MB is plenty for JSON bodies.
app.use(express.json({ limit: "1mb" }));
app.disable("x-powered-by");
app.use(express.urlencoded({ extended: false }));

// Configure session middleware
const sessionSettings = {
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: storage.sessionStore,
  name: "void_chat_sid",
  cookie: {
    secure: process.env.NODE_ENV === "production",
    httpOnly: true,
    sameSite: "lax" as const,
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
  },
};

log("Setting up session middleware...");
app.use(session(sessionSettings));

// Request logging middleware
app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      let logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      // Never log response bodies: they contain people's chats and account details.
      log(logLine);
    }
  });

  next();
});

const port = Number(process.env.PORT) || 5000;

async function initialize() {
  log("Starting server initialization...");

  if (hasDatabase) {
    // Warm up in the background. Do NOT await and do NOT fail startup: if the database is asleep
    // or briefly unreachable, requests still get through and the schema check is retried per request.
    log("Connecting to the database and checking tables...");
    ensureSchema().then(
      () => log("Database ready."),
      (error) => console.error("Database warm-up failed (will retry on the next request):", error?.message),
    );
  } else {
    log("DATABASE_URL is not set: using in-memory storage (data is lost on restart).");
  }

  log("Registering routes...");
  const server = await registerRoutes(app);

  // Global error handler (used when a route calls next(err))
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    console.error("Error:", err);
    if (res.headersSent) return;
    // Errors we created on purpose carry a safe, friendly message. Anything else
    // (crashes, library errors) gets a generic message so internal details stay in the logs.
    if (err instanceof AIServiceError) {
      return res.status(err.status).json({ message: err.message });
    }
    const status = err.status || err.statusCode || 500;
    const safeMessage = status >= 400 && status < 500 && typeof err.expose === "boolean" && err.expose ? err.message : null;
    res.status(status).json({ message: safeMessage || "Something went wrong. Please try again." });
  });

  // Setup Vite only in development
  if (!isVercel && app.get("env") === "development") {
    log("Setting up Vite middleware for development...");
    await setupVite(app, server);
    log("Vite middleware setup complete");
  } else if (!isVercel) {
    // On Vercel the built files in dist/public are served by Vercel itself
    log("Setting up static file serving for production...");
    serveStatic(app);
  }

  if (!isVercel) {
    log(`Attempting to start server on port ${port}...`);

    server.listen(port, "0.0.0.0", () => {
      log(`Server is running on port ${port}`);
      log(`Mode: ${app.get("env")}`);
      log("Ready to accept connections");
    });

    server.on("error", (error: any) => {
      if (error.syscall !== "listen") {
        throw error;
      }

      switch (error.code) {
        case "EACCES":
          console.error(`Port ${port} requires elevated privileges`);
          process.exit(1);
          break;
        case "EADDRINUSE":
          console.error(`Port ${port} is already in use`);
          process.exit(1);
          break;
        default:
          throw error;
      }
    });
  }

  return app;
}

// Never cache a failed start-up: if initialize() fails, forget it so the next request tries again.
let initPromise: Promise<typeof app> | undefined;
function getReadyApp(): Promise<typeof app> {
  if (!initPromise) {
    initPromise = initialize().catch((error) => {
      initPromise = undefined;
      console.error("Failed to start server:", error);
      if (!isVercel) {
        process.exit(1);
      }
      throw error;
    });
  }
  return initPromise;
}

// Start right away (local server, and warm-up on Vercel), exactly as before.
void getReadyApp().catch(() => {});

export default async function handler(req: Request, res: Response) {
  const ready = await getReadyApp();
  return ready(req, res);
}

export { app };
