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
  const failure = await request("/api/messages", alice, {...message, getResponse:true});
  assert.equal(failure.status, 502);
  assert.doesNotMatch(await failure.text(), /GEMINI_API_KEY|stack/);
  assert.equal((await request(path, bob, undefined, "DELETE")).status, 404);
  assert.equal((await request(path, alice, undefined, "DELETE")).status, 204);
  assert.equal((await request(path + "/messages", alice)).status, 404);
});
