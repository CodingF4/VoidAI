import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import session from "express-session";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

// Never inherit production credentials. Only use a disposable test database.
delete process.env.DATABASE_URL_UNPOOLED;
delete process.env.DATABASE_URL;
delete process.env.GEMINI_API_KEY;
delete process.env.VERCEL;
process.env.NODE_ENV = "test";
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.SESSION_SECRET = randomUUID();
process.env.ADMIN_CODE = randomUUID();
const { registerRoutes } = await import("../server/routes");
const { storage } = await import("../server/storage");

test("sessions, conversation isolation, uploads and safe AI failure", async t => {
  const app = express();
  app.use(express.json(), session({ secret: process.env.SESSION_SECRET!, store: storage.sessionStore,
    resave: false, saveUninitialized: false }));
  const server = (await registerRoutes(app)).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const request = (path: string, cookie = "", body?: object, method = body ? "POST" : "GET") =>
    fetch("http://127.0.0.1:" + addr.port + path, { method,
      headers: { cookie, ...(body instanceof FormData ? {} : {"Content-Type":"application/json"}) },
      body: body instanceof FormData ? body : JSON.stringify(body) });
  const cookieOf = (res: Response) => {
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie")!.split(";")[0];
  };
  assert.equal((await request("/api/messages")).status, 401);
  const guest = await request("/api/guest-login", "", {});
  const alice = cookieOf(guest);
  const user = await guest.json();
  assert(!("password" in user));
  assert.equal((await (await request("/api/user", alice)).json()).id, user.id);
  const bob = cookieOf(await request("/api/guest-login", "", {}));
  const chat = await (await request("/api/conversations", alice, {title:"first"})).json();
  const path = "/api/conversations/" + chat.id;
  const message = { conversationId:chat.id, content:"hello" };
  assert.equal((await request("/api/messages", alice, message)).status, 200);
  assert.equal((await request("/api/messages", bob, message)).status, 404);
  assert.equal((await request(path + "/messages", bob)).status, 404);
  assert.equal((await (await request(path + "/messages", alice)).json())[0].content, "hello");
  assert.equal((await request(path, alice, {title:"second"}, "PATCH")).status, 200);
  const form = new FormData();
  form.append("file", new Blob(["hello"], {type:"text/plain"}), "example.txt");
  const {url} = await (await request("/api/upload", alice, form)).json();
  assert.match(url, /^\/uploads\//);
  assert.equal(await (await request(url, alice)).text(), "hello");
  assert.equal((await request(url, bob)).status, 404);
  assert.equal((await request("/api/analyze-file", bob, {filePath:url})).status, 404);
  if (hasDatabase) {
    const key = randomUUID();
    const now = Date.now();
    assert((await consume("worker", key, 60000, 1, now)).allowed);
    const sid = decodeURIComponent(alice.split("=")[1]).slice(2).split(".")[0];
    execFileSync(process.execPath, ["--import", "tsx", "tests/second-worker.ts",
      sid, String(user.id), String(chat.id), url.split("/").pop().split(".")[0], key, String(now)],
      {timeout:15000});
  }
  const failure = await request("/api/messages", alice, {...message, getResponse:true});
  assert.equal(failure.status, 502);
  assert.doesNotMatch(await failure.text(), /GEMINI_API_KEY|stack/);
  assert.equal((await request(path, bob, undefined, "DELETE")).status, 404);
  assert.equal((await request(path, alice, undefined, "DELETE")).status, 204);
  assert.equal((await request(path + "/messages", alice)).status, 404);
});

const { consume, reserveGeminiAttempt, LimitError } = await import("../server/rate-limit");
const { ensureSchema, hasDatabase } = await import("../server/db");

test("concurrent increments, separate scopes, windows and expiry", async () => {
  if (hasDatabase) await ensureSchema();
  const key = randomUUID();
  const now = Math.floor(Date.now()/60000)*60000;
  const attempts = await Promise.all(Array.from({length: 24}, () => consume("chat", key, 60000, 5, now)));
  assert.equal(attempts.filter(a => a.allowed).length, 5);
  assert.equal((await consume("chat", key, 60000, 5, now+59000)).retry, 1);
  assert((await consume("ai", key, 60000, 5, now)).allowed);
  assert((await consume("chat", key, 60000, 5, now+60000)).allowed);
});

test("daily quota counts retries and returns a safe 429 before another call", async t => {
  process.env.GEMINI_API_KEY = "mock";
  process.env.GEMINI_DAILY_REQUEST_LIMIT = "1";
  const { generateResponse } = await import("../server/gemini");
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json({error:{message:"unavailable"}}, {status:503}));
  await assert.rejects(generateResponse([{role:"user",content:"hi"}]),
    e => e instanceof LimitError && e.status === 429 && e.retry > 0);
  assert.equal(mock.mock.callCount(), 1);
  process.env.GEMINI_DAILY_REQUEST_LIMIT = "invalid";
  await assert.rejects(reserveGeminiAttempt(), e => e instanceof LimitError && e.status === 503);
  delete process.env.GEMINI_DAILY_REQUEST_LIMIT;
  delete process.env.GEMINI_API_KEY;
});

test("production refuses to use process-local counters", {skip:hasDatabase}, async () => {
  process.env.NODE_ENV = "production";
  try {
    await assert.rejects(consume("auth", "test", 1000, 1), /Shared counters/);
  } finally {
    process.env.NODE_ENV = "test";
  }
});
