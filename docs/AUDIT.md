# VOID CHAT audit (December 8, 2026)

This is a hands-on review of VOID CHAT (the code in this repo and the live site at https://voidai-swart.vercel.app). It was done by clicking through the live site on an iPhone-sized and a desktop-sized browser, and by reading the code.

**Scope covered:** guest login, register / login / logout, admin sign-up, chatting, history after refresh, clearing a chat, sharing, file upload, the summary sidebar and drawer, personalization, the profile page, error states, the 404 page, mobile and desktop layouts, plus a code and dependency security review.

## Summary in plain words

- The worst bug, **squished words** in AI replies (`mostpeoplemightthink...`), is **fixed**. The cause was the web page itself: it ran every reply through about 50 text "cleanup" rules that deleted real spaces.
- VOID CHAT is now **100% free**. The Pro/Elite plans, subscription page, Stripe code and upgrade buttons are gone.
- The project is now **open source** (MIT license, README, contributing guide).
- Several **security problems were fixed** (the server was sending password hashes to the browser, uploaded files were public and could run as web pages, and more).
- **The biggest problem still open: data lives in server memory.** On Vercel, the app runs as several copies at once, and each copy has its own memory. In testing, 6 requests sent at the same moment right after logging in were answered with "not signed in" about two thirds of the time (12 of 18). Real users will be randomly signed out and lose chats. A real database fixes this (already being built in PR #3, Neon Postgres).

## What was fixed in this pass

| # | Problem | Fix |
|---|---|---|
| 1 | Words run together in AI replies | Removed the client-side regex "spacing fixes". Replies now show exactly as the server sends them. |
| 2 | Paid plans, Stripe, upgrade prompts, Pro/Elite badges | Removed (pages, components, routes, Stripe packages, database plan fields, docs). |
| 3 | Password hashes sent to the browser on login / register / profile | Responses now leave the password out. |
| 4 | Registered users were saved as "guests"; admin sign-up never made an admin | Both fixed. |
| 5 | Uploaded files were public, with names guessable and the extension taken from the uploaded name (an uploaded `.html` could run as a page) | Random names, extension chosen from the checked file type, sign-in required, served as a download with `nosniff`. |
| 6 | Server logs contained full chat replies and account data | Bodies are no longer logged. |
| 7 | No input checks, no rate limits, browser could post fake "assistant" messages | Registration validated, message length capped (8000), only `user` messages accepted, rate limits on login/signup/guest/AI endpoints, admin code compared safely. |
| 8 | A failed AI call was saved as a fake assistant reply | Real error status and message instead. |
| 9 | Replies cut off after 300 tokens; PDFs "read" as garbled text | Longer answers; PDFs sent to Gemini natively. |
| 10 | Summary called the AI even for an empty chat | Skipped when there are no messages. |
| 11 | Chat did not scroll to the newest message; assistant text was dim grey on dark grey | Auto-scroll and readable text color. |
| 12 | "Clear chat" deleted everything with one tap | Asks first. |
| 13 | Upload dialog stayed open after choosing a file; sizes showed "0KB" | Closes on choose; sizes show B / KB / MB. |
| 14 | Errors said "HTTP error! status: 401"; no way back when logged out | Shows the server's message; sends you to the login page when the session is gone. |
| 15 | Browser tab had no title; 404 page said "Did you forget to add the page to the router?" | Title, description, friendly 404. |
| 16 | `npm audit`: 34 known vulnerabilities (2 critical) | `npm audit fix`: 14 left, none critical (the rest need major upgrades, see below). |
| 17 | Leftovers: broken `fix_errors.sh`, unused sample files, fake fine-tune endpoints | Deleted. |
| 18 | Punctuation helper broke decimals and web addresses (`3.5` became `3. 5`) | Gentler rules. |

## Prioritized issue list (still open)

### Critical

1. **In-memory storage breaks on Vercel (random sign-outs, lost chats).**
   Users, chats, preferences and sessions are kept in memory. Vercel runs several copies of the server, so a request can land on a copy that has never heard of you. Seen live: login works, then the next request returns 401. *Fix:* a database for users, messages and sessions. In progress: PR #3 (Neon Postgres). Use a Postgres-backed session store (`connect-pg-simple` is already installed).

### High

2. **Replies are shown as plain text but the AI is now allowed to use Markdown** (PR #2 changed the persona). Bold, lists and code blocks will show as `**` and `-` symbols until a Markdown renderer (for example `react-markdown` with `remark-gfm`, with raw HTML turned off) is added to the message bubble.
3. **Uploads do not survive on Vercel.** Files go to `/tmp` of one server copy, so the file may be missing on the next request. Also there is no check that a file belongs to the person asking about it (filenames are random now, which makes this hard to abuse). *Fix:* Vercel Blob (or any object storage) with the file's owner saved in the database.
4. **One endless chat per person.** There is no chat list, no new chat button, no rename or delete of a single chat, and "history" is just the last 10 messages. PR #1 starts the conversations API; the UI is still needed.
5. **No streaming.** The user waits for the whole answer and sees only a spinner. Streaming the reply (server-sent events) feels much faster. If it is added, append chunks exactly as received. Never trim or re-join them, or the squished-words bug returns.
6. **Rate limits are per server copy.** They help, but a determined person can get around them on Vercel. A shared counter (database or Upstash Redis) makes them exact. Also set a daily quota on the Gemini key in Google AI Studio so a flood cannot cost money.
7. **Remaining dependency vulnerabilities (14).** They need major upgrades: `zod` 3 to 4, `vite` 5 to 6+, `drizzle-orm`. Do these as separate pull requests, one at a time, running the app after each.

### Medium

8. **The summary re-runs the AI after every message** on desktop (the sidebar refetches). That is slow and wastes quota. Make it a "Refresh summary" button, or only update after every few messages and cache the result. In the live test the desktop sidebar also stayed on "Start chatting and a summary will appear here" after a reply was shown (it updates late or not at all).
9. **Several settings do nothing.** Color scheme, message layout and "sidebar visible" are saved but never used by the page. "Remember me" on login does nothing either (the cookie lasts 24 hours always). Remove them or make them work.
10. **Guest accounts pile up forever** in memory (and would in a database). Delete guests after a few days of inactivity.
11. **No account tools:** no change password, delete account, forgot password, or way for a guest to turn into a full account (the old screen was part of the paid flow and was removed; `/api/guest-to-full` still exists on the server).
12. **The "Admin" tab on the public sign-in page.** Admins have no admin features at all today (no dashboard, no user list). Remove the tab, or build an admin page and move registration out of the public page.
13. **No automated tests or CI.** Add a GitHub Action that runs `npm run check` and `npm run build` on every pull request, and a few tests for auth, messages and uploads.
14. **No CSRF token.** Cookies are `SameSite=Lax` and JSON-only, which covers most cases today. Add a CSRF check if forms or cross-site use are added.
15. **Share only copies text.** Great for now. A public read-only share link would be a nicer feature (needs the database).

### Low

16. Page title and meta are in place, but there is no social preview image or proper favicon set (PR #2 added a favicon).
17. About 20 unused shadcn/ui components and several unused packages (`recharts`, `react-day-picker`, `embla-carousel-react`, `ws`, `@neondatabase/serverless` until PR #3 lands, and others) inflate the build (the main script is about 560 KB). Prune them.
18. Dead code: `analyzeTrends`, `conversation-trends.tsx`, `conversation-memory.tsx`, the topic-connections endpoint.
19. Replit leftovers: `.replit`, `replit.nix`, the Replit theme plugin, and `generated-icon.png` (600 KB).
20. Accessibility: the page title (`VOID CHAT ASSISTANT`) and some labels are dark blue on a near-black background (low contrast); buttons are icon-only on mobile; check keyboard focus order.
21. Error text from the AI service is generic. Add a "Retry" button on a failed message.

## Redesign recommendations

The current look is functional but plain, and a few things hurt first impressions. In order of impact:

1. **Make the chat the star.** On mobile the header, three icon buttons and a boxed card use up a lot of space. Go full screen: a slim top bar (menu, title, new chat), the conversation filling the page, and the message box pinned to the bottom with a large Send button.
2. **A real conversation sidebar** (drawer on mobile): New chat, a list of past chats with titles, rename and delete. This is the single biggest feature gap versus other chat apps.
3. **Better message design:** different colors for you and VOID that both pass contrast checks, a small VOID avatar, copy and regenerate buttons on each reply, rendered Markdown with code blocks and a copy button, and timestamps on hover.
4. **Streaming replies with a visible "typing" cursor**, plus a Stop button.
5. **A friendly empty state:** big VOID logo and four tappable starter prompts (instead of the small "Get conversation starters" button), so a new visitor can start with one tap.
6. **Simplify the header:** move Personalization, Summary, Theme and Profile into one menu. Keep only what a new person needs.
7. **Make the Summary an optional panel** ("Chat summary" button) rather than a permanent sidebar that is empty most of the time.
8. **A stronger identity:** pick one accent color for VOID (the current dark navy is hard to read on black), a simple logo, and a short tagline ("Free, open source AI chat"). Show the open-source link (GitHub star button) in the footer or menu.
9. **A landing page** at `/` for visitors who are not signed in, with a "Try as guest" button, three feature lines and the GitHub link, before they hit the sign-in form.
10. **Polish:** loading skeletons instead of blank screens, nicer toasts for errors with a Retry action, and a small "Free forever" note instead of any plan labels.

## Secret and privacy scan (done before making the project open source)

- **Tool:** gitleaks 8.30.1 on the full git history (11 commits at that time) and on the current files: **no leaks found**.
- **Extra pattern search** (Google, OpenAI, Stripe, GitHub, Slack keys, private keys, database URLs with passwords, bearer tokens, emails, phone numbers, names) across the whole history: **nothing sensitive found**. Only placeholder values (`postgresql://USER:PASSWORD@HOST/...`), the author's GitHub noreply address, and one old placeholder "contact" address (`contact@void-chat.com`) that appeared in the removed paid-plans page.
- One old README line mentioned "the paid Wyvew team" (a business name, not a secret). It was removed from the current README but still exists in older history. It is harmless, so history was **not rewritten**.
- No `.env` file has ever been committed. `.gitignore` now also blocks `.env.*`, `*.pem`, `*.key`, logs and editor folders.
- The Gemini key, `SESSION_SECRET` and `ADMIN_CODE` live only in Vercel environment variables.
- Reminder: if a key was ever pasted into a chat or screenshot, rotate it in Google AI Studio.

## How this was tested

Playwright with Chrome on an iPhone 13 profile and a 1366x850 desktop window: guest login, register, login, wrong password, logout, profile, chat, refresh, clear chat, share (clipboard), upload, summary (drawer and sidebar), personalization, 404, and admin sign-up (wrong code and right code, via API). Live checks against https://voidai-swart.vercel.app were limited by the in-memory problem above, so UI flows that do not need the AI were also run against a local copy.
