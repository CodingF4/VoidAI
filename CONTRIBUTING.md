# Contributing to VOID CHAT

Thanks for helping out! VOID CHAT is a free, open source project and all skill levels are welcome, including first-time contributors.

## Ways to help

- Report a bug or suggest an idea by opening an [issue](https://github.com/CodingF4/VoidAI/issues)
- Fix a bug or improve the design with a pull request
- Improve the docs or fix typos
- Look for issues labeled `good first issue`

## Set up

1. Fork the repo and clone your fork.
2. `cp .env.example .env` and add your own free Gemini key from https://aistudio.google.com/apikey
3. `npm install`
4. `npm run dev` and open http://localhost:5000

## Before you open a pull request

- Run `npm run check` (type-check) and `npm run build`. Both must pass.
- Try your change in the browser, on a phone-sized screen and a desktop screen.
- Keep pull requests small and focused on one thing. Explain what changed and why.
- Use a clear commit message, for example `Fix chat not scrolling to the newest message`.

## Ground rules

- **Never commit secrets.** No API keys, passwords, tokens or real `.env` files. Use `.env.example` with placeholder values only.
- **VOID CHAT stays free.** Please do not add paid plans, paywalls or tracking.
- Do not rewrite or "clean up" AI reply text on the client. Show replies exactly as the server sends them.
- Be kind and respectful to everyone in issues and reviews.

## Project map

| Folder | What is in it |
|---|---|
| `client/src` | React app (pages, components, hooks) |
| `server` | Express API (auth, routes, Gemini calls, in-memory storage) |
| `shared` | Types and validation shared by client and server |
| `api` | Tiny Vercel entry that hands requests to the built server |
| `docs` | Audit and notes |

## License

By contributing, you agree your work is released under the [MIT License](LICENSE).
