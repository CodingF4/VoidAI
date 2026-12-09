# VOID CHAT

**A free, open source AI chat assistant.** Talk to VOID, upload files for it to look at, and get conversation summaries. No paid plans, no limits tied to a subscription, and nothing to pay for.

**Live demo:** https://voidai-swart.vercel.app  
(`voidchat.live` is coming soon.)

> **Heads up:** the demo keeps accounts and chats in server memory, so they can reset at any time. See [Known limitations](#known-limitations) and the [audit](docs/AUDIT.md).

![VOID CHAT on a phone](docs/screenshots/void-chat-iphone-reply-with-normal-spacing.png)

## Features

- Chat with **VOID**, an assistant powered by Google Gemini
- Start instantly as a **guest**, or create an account
- **Upload files** (images, PDFs, text) and ask questions about them
- **Conversation summary** with key insights, and conversation starters
- **Share** a conversation (copy to clipboard or use your phone's share sheet)
- **Personalization**: theme, font size, spacing and layout
- Dark and light mode, works on phones and desktops
- 100% free for everyone. No Pro or Elite plans.

## Tech stack

- **Frontend:** TypeScript, React 18, Vite, Tailwind CSS, shadcn/ui (Radix), Wouter, TanStack Query
- **Backend:** Node.js, Express, Passport (username and password sessions)
- **AI:** Google Gemini via `@google/generative-ai` (default model `gemini-3.5-flash-lite`)
- **Storage:** in memory for now. A Drizzle + Postgres schema is already in `shared/schema.ts` for a future database.
- **Hosting:** Vercel (static site + one Express serverless function)

## Run it on your computer

You need [Node.js](https://nodejs.org/) 20 or newer.

```bash
git clone https://github.com/CodingF4/VoidAI.git
cd VoidAI
cp .env.example .env      # then open .env and fill in the values
npm install
npm run dev
```

Open http://localhost:5000.

Useful commands:

| Command | What it does |
|---|---|
| `npm run dev` | Start the app with live reload |
| `npm run check` | Type-check the whole project |
| `npm run build` | Build for production |
| `npm start` | Run the production build |

## Environment variables

| Name | Required | What it is |
|---|---|---|
| `GEMINI_API_KEY` | Yes | Free key from [Google AI Studio](https://aistudio.google.com/apikey) |
| `SESSION_SECRET` | Yes | Long random string that signs login cookies (`openssl rand -hex 32`) |
| `ADMIN_CODE` | Yes | Private code needed to register an admin account |
| `GEMINI_MODEL` | No | Gemini model name. Default: `gemini-3.5-flash-lite` |
| `PORT` | No | Local server port. Default: `5000` |
| `DATABASE_URL` | No | Not used yet (reserved for future Postgres storage) |

Never commit your real `.env` file. It is already in `.gitignore`.

## Deploy your own copy to Vercel

1. Fork this repo on GitHub.
2. In [Vercel](https://vercel.com/new), click **Add New, Project**, and import your fork.
3. Leave the framework as **Other**. The settings in `vercel.json` handle the rest (build command `npm run build`, output folder `dist/public`).
4. Under **Environment Variables**, add `GEMINI_API_KEY`, `SESSION_SECRET` and `ADMIN_CODE` (mark them **Sensitive**).
5. Click **Deploy**. Every push to `main` deploys again automatically.
6. Optional: add your own domain in **Settings, Domains** and follow the DNS steps Vercel shows.

## Known limitations

- **Data is temporary.** Accounts, chats and sessions live in server memory. On Vercel, the server can restart or run as several copies at once, so people can get signed out and chats can disappear. Adding a real database is the top item in [docs/AUDIT.md](docs/AUDIT.md).
- **Uploaded files are temporary** (stored in `/tmp` on Vercel).
- **Replies are plain text.** Markdown (bold, lists, code blocks) is not rendered yet.

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md). Found a bug or have an idea? Open an [issue](https://github.com/CodingF4/VoidAI/issues).

## Security

Please do not post secrets or security problems in public issues. Open a private security advisory on GitHub instead (Security tab, "Report a vulnerability").

## License

[MIT](LICENSE), copyright 2026 David Tavera Delgado.
